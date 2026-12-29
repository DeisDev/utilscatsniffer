/**
 * Phones close or reload a tab that uses too much memory, without an error that
 * could be caught. So big jobs say what they need before they start. They wait
 * for others to finish, and are refused when they could never fit.
 */

/** iPads say they are Macs, but no Mac has a touch screen. */
function isMobile(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /iPhone|iPad|iPod|Android/i.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
}

export const mobile = isMobile();

/** Something that keeps memory for as long as it lives, such as a worker. */
export interface Holder {
  held: number;
  busy: boolean;
  /** Jobs of one kind reuse memory. WebAssembly never gives any back. */
  kind?: string;
  /** Frees an idle holder. */
  evict(): void;
}

/** `restart` asks for a fresh holder, because what this one kept is in the way. */
export type Grant = 'granted' | 'restart' | 'denied';

interface Waiting {
  holder: Holder;
  want: number;
  kind: string;
  resolve(grant: Grant): void;
}

export class Budget {
  #holders = new Set<Holder>();
  #waiting: Waiting[] = [];

  /** Without `strict`, a job over the total runs alone instead of being refused. */
  constructor(
    readonly total: number,
    readonly strict: boolean,
  ) {}

  allows(bytes: number): boolean {
    return !this.strict || bytes <= this.total;
  }

  /** Waiting holders keep nothing, so jobs never wait for each other in a circle. */
  take(holder: Holder, bytes: number, kind: string): Promise<Grant> {
    if (!this.allows(bytes)) return Promise.resolve('denied');
    const want = Math.min(bytes, this.total);
    if (!this.#waiting.length && this.#fit(holder, want, kind)) return Promise.resolve('granted');
    if (holder.held) return Promise.resolve('restart');
    return new Promise((resolve) => this.#waiting.push({ holder, want, kind, resolve }));
  }

  /** Call when a holder became idle. */
  settle() {
    for (let first = this.#waiting[0]; first && this.#fit(first.holder, first.want, first.kind); first = this.#waiting[0]) {
      this.#waiting.shift();
      first.resolve('granted');
    }
  }

  /** Call when a holder is gone or starts over. */
  drop(holder: Holder) {
    holder.held = 0;
    holder.kind = undefined;
    this.#holders.delete(holder);
    this.#waiting = this.#waiting.filter((waiting) => waiting.holder !== holder);
    this.settle();
  }

  #fit(holder: Holder, want: number, kind: string): boolean {
    const held = holder.kind === kind ? Math.max(holder.held, want) : holder.held + want;
    const others = [...this.#holders].filter((other) => other !== holder);
    const busy = others.reduce((sum, other) => sum + (other.busy ? other.held : 0), 0);
    if (busy + held > this.total) return false;
    let free = this.total - held - others.reduce((sum, other) => sum + other.held, 0);
    for (const other of others) {
      if (free >= 0) break;
      if (other.busy) continue;
      free += other.held;
      other.held = 0;
      this.#holders.delete(other);
      other.evict();
    }
    holder.held = held;
    holder.kind = kind;
    this.#holders.add(holder);
    return true;
  }
}

const flag = 'working';
const share = 'memoryShare';
const store = typeof sessionStorage === 'undefined' ? undefined : sessionStorage;

/** Whether the page died during a job. Leaving it normally removes the flag. */
export const crashed = store?.getItem(flag) === '1';
if (crashed) {
  store!.removeItem(flag);
  store!.setItem(share, String(Math.max(0.2, Number(store!.getItem(share) ?? 1) * 0.6)));
}

function deviceBudget(): number {
  // Gigabytes. Safari does not tell.
  const device = typeof navigator === 'undefined' ? undefined : (navigator as { deviceMemory?: number }).deviceMemory;
  // Tabs on recent iPhones are closed somewhere between 1.5 and 2 GB, and the page needs some too.
  const base = mobile ? Math.min(1.3e9, (device ?? 8) * 0.2e9) : (device ?? 8) * 0.5e9;
  return base * Number(store?.getItem(share) ?? 1);
}

export const budget = new Budget(deviceBudget(), mobile);

let working = 0;
/** Notes that a job runs, so the next page load can tell whether it killed the tab. */
export function trackWork(): () => void {
  working++;
  mark();
  return () => {
    working--;
    mark();
  };
}

/** Tabs in the background may be closed at any time, which says nothing about the job. */
function mark() {
  if (working && document.visibilityState === 'visible') store?.setItem(flag, '1');
  else store?.removeItem(flag);
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', mark);
  addEventListener('pagehide', () => store?.removeItem(flag));
}
