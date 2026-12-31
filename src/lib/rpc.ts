/** Calls between the page and its workers. */
import { budget, mobile, trackWork, type Holder } from './memory';

export interface Context {
  /** Reports progress from 0 to 1. */
  progress(value: number): void;
  /** Processor cores this job may keep busy with work that needs a lot of memory for each. */
  threads: number;
  /** The same for work that needs little, of which phones can do more too. */
  lanes: number;
  /** Bytes all jobs together may use. */
  memory: number;
  /**
   * Waits until the job may use this many bytes, or throws `tooLarge`. Call it
   * once, before the first big allocation. Jobs of one `kind` reuse memory.
   */
  reserve(bytes: number, kind: string): Promise<void>;
}

type Handlers = Record<string, (context: Context, ...args: any[]) => Promise<unknown>>;

export type Method<H> = H extends (context: Context, ...args: infer A) => Promise<infer R>
  ? { args: A; result: R }
  : never;

/** An error whose code picks a translated message. */
export class CodedError extends Error {
  constructor(
    readonly code: string,
    detail = code,
  ) {
    super(detail);
  }
}

/** Runs inside a worker. */
export function serve<H extends Handlers>(handlers: H): H {
  let answer: ((granted: boolean) => void) | undefined;
  self.onmessage = async ({ data }: MessageEvent) => {
    if ('granted' in data) return answer?.(data.granted);
    const { method, args, threads, lanes, memory } = data as { method: string; args: unknown[] } & Pick<Context, 'threads' | 'lanes' | 'memory'>;
    let last = 0;
    const context: Context = {
      threads,
      lanes,
      memory,
      progress(value) {
        const now = performance.now();
        if (now - last < 50) return;
        last = now;
        self.postMessage({ progress: value });
      },
      async reserve(bytes, kind) {
        const granted = await new Promise<boolean>((resolve) => {
          answer = resolve;
          self.postMessage({ reserve: bytes, kind });
        });
        if (!granted) throw new CodedError('tooLarge');
      },
    };
    try {
      self.postMessage({ result: await handlers[method]!(context, ...args) });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      self.postMessage({ error: message, code: error instanceof CodedError ? error.code : undefined });
    }
  };
  return handlers;
}

export interface CallOptions {
  onProgress?: (value: number) => void;
  signal?: AbortSignal;
  /** Calls sharing a key prefer the same worker, which may have cached work. */
  key?: string;
  /** Set when the call only ever uses one core, so the others get all the rest. */
  single?: boolean;
}

interface Slot extends Holder {
  worker: Worker;
  key?: string;
}

interface Waiting {
  key?: string;
  signal?: AbortSignal;
  start: (slot: Slot) => void;
}

/** Runs calls on a limited number of workers. Aborting stops the worker at once. */
export class Pool<H extends Handlers> {
  #idle: Slot[] = [];
  #size = 0;
  /** Calls that share the cores. */
  #sharing = 0;
  #queue: Waiting[] = [];

  constructor(
    private readonly create: () => Worker,
    private readonly limit = 1,
  ) {}

  async call<M extends keyof H & string>(
    method: M,
    args: Method<H[M]>['args'],
    { onProgress, signal, key, single }: CallOptions = {},
  ): Promise<Method<H[M]>['result']> {
    const slot = await this.#acquire(key, signal);
    slot.key = key;
    let broken = false;
    const finished = trackWork();
    if (!single) this.#sharing++;
    try {
      return await new Promise((resolve, reject) => {
        const abort = () => {
          broken = true;
          reject(signal!.reason);
        };
        signal?.addEventListener('abort', abort, { once: true });
        const done = () => signal?.removeEventListener('abort', abort);
        const receive = async ({ data }: MessageEvent) => {
          if ('progress' in data) return onProgress?.(data.progress);
          if ('reserve' in data) {
            const { worker } = slot;
            const grant = await budget.take(slot, data.reserve, data.kind);
            if (broken) return;
            if (grant !== 'restart') return worker.postMessage({ granted: grant === 'granted' });
            worker.terminate();
            slot.worker = this.create();
            budget.drop(slot);
            return start();
          }
          done();
          if ('error' in data) {
            // After a WASM trap the module's memory cannot be trusted.
            broken = /unreachable|out of bounds|memory|aborted/i.test(data.error);
            reject(data.code ? new CodedError(data.code, data.error) : new Error(data.error));
          } else {
            resolve(data.result);
          }
        };
        const fail = (event: ErrorEvent) => {
          done();
          broken = true;
          reject(new Error(event.message || 'worker failed'));
        };
        const start = () => {
          slot.worker.onmessage = receive;
          slot.worker.onerror = fail;
          slot.worker.postMessage({ method, args, ...this.#share() });
        };
        start();
      });
    } finally {
      finished();
      if (!single) this.#sharing--;
      if (broken) {
        slot.worker.terminate();
        this.#size--;
        budget.drop(slot);
        this.#next();
      } else {
        this.#release(slot);
      }
    }
  }

  /** Cores are shared evenly, so a lone file gets all of them. Phones lack the memory for that, and half of their cores are slow. */
  #share(): Pick<Context, 'threads' | 'lanes' | 'memory'> {
    const cores = navigator.hardwareConcurrency || 4;
    const lanes = Math.max(1, Math.floor((mobile ? Math.min(4, cores / 2) : cores) / Math.max(1, this.#sharing)));
    return { threads: mobile ? 1 : lanes, lanes, memory: budget.total };
  }

  #acquire(key?: string, signal?: AbortSignal): Promise<Slot> {
    signal?.throwIfAborted();
    const cached = this.#idle.findIndex((slot) => key !== undefined && slot.key === key);
    const slot = cached >= 0 ? this.#idle.splice(cached, 1)[0] : undefined;
    if (!slot && this.#size < this.limit) return Promise.resolve(this.#open());
    const idle = slot ?? this.#idle.shift();
    if (idle) {
      idle.busy = true;
      return Promise.resolve(idle);
    }
    return new Promise((resolve, reject) => {
      const waiting: Waiting = { key, signal, start: resolve };
      this.#queue.push(waiting);
      signal?.addEventListener(
        'abort',
        () => {
          const index = this.#queue.indexOf(waiting);
          if (index >= 0) {
            this.#queue.splice(index, 1);
            reject(signal.reason);
          }
        },
        { once: true },
      );
    });
  }

  #release(slot: Slot) {
    const waiting = this.#queue.shift();
    if (waiting) waiting.start(slot);
    else {
      slot.busy = false;
      this.#idle.push(slot);
      budget.settle();
    }
  }

  #next() {
    const waiting = this.#queue.shift();
    if (waiting) waiting.start(this.#open());
  }

  #open(): Slot {
    this.#size++;
    const slot: Slot = {
      worker: this.create(),
      held: 0,
      busy: true,
      evict: () => {
        slot.worker.terminate();
        this.#size--;
        this.#idle = this.#idle.filter((other) => other !== slot);
      },
    };
    return slot;
  }
}

/** How many files to work on at once. */
export const cores = () => (mobile ? 2 : Math.max(1, Math.min(8, (navigator.hardwareConcurrency || 4) - 1)));
