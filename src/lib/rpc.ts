/** Calls between the page and its workers. */

export interface Context {
  /** Reports progress from 0 to 1. */
  progress(value: number): void;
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
  self.onmessage = async ({ data }: MessageEvent) => {
    const { method, args } = data as { method: string; args: unknown[] };
    let last = 0;
    const context: Context = {
      progress(value) {
        const now = performance.now();
        if (now - last < 50) return;
        last = now;
        self.postMessage({ progress: value });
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
  transfer?: Transferable[];
  /** Calls sharing a key prefer the same worker, which may have cached work. */
  key?: string;
}

interface Slot {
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
  #queue: Waiting[] = [];

  constructor(
    private readonly create: () => Worker,
    private readonly limit = 1,
  ) {}

  async call<M extends keyof H & string>(
    method: M,
    args: Method<H[M]>['args'],
    { onProgress, signal, transfer = [], key }: CallOptions = {},
  ): Promise<Method<H[M]>['result']> {
    const slot = await this.#acquire(key, signal);
    slot.key = key;
    let broken = false;
    try {
      return await new Promise((resolve, reject) => {
        const { worker } = slot;
        const abort = () => {
          broken = true;
          reject(signal!.reason);
        };
        signal?.addEventListener('abort', abort, { once: true });
        const done = () => signal?.removeEventListener('abort', abort);
        worker.onmessage = ({ data }) => {
          if ('progress' in data) return onProgress?.(data.progress);
          done();
          if ('error' in data) {
            // After a WASM trap the module's memory cannot be trusted.
            broken = /unreachable|out of bounds|memory|aborted/i.test(data.error);
            reject(data.code ? new CodedError(data.code, data.error) : new Error(data.error));
          } else {
            resolve(data.result);
          }
        };
        worker.onerror = (event) => {
          done();
          broken = true;
          reject(new Error(event.message || 'worker failed'));
        };
        worker.postMessage({ method, args }, transfer);
      });
    } finally {
      if (broken) {
        slot.worker.terminate();
        this.#size--;
        this.#next();
      } else {
        this.#release(slot);
      }
    }
  }

  #acquire(key?: string, signal?: AbortSignal): Promise<Slot> {
    signal?.throwIfAborted();
    const cached = this.#idle.findIndex((slot) => key !== undefined && slot.key === key);
    const slot = cached >= 0 ? this.#idle.splice(cached, 1)[0] : undefined;
    if (slot) return Promise.resolve(slot);
    if (this.#size < this.limit) {
      this.#size++;
      return Promise.resolve({ worker: this.create() });
    }
    const idle = this.#idle.shift();
    if (idle) return Promise.resolve(idle);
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
    else this.#idle.push(slot);
  }

  #next() {
    const waiting = this.#queue.shift();
    if (waiting) {
      this.#size++;
      waiting.start({ worker: this.create() });
    }
  }
}

export const cores = () => Math.max(1, Math.min(8, (navigator.hardwareConcurrency || 4) - 1));
