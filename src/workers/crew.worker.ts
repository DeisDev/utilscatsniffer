/** Takes tasks off another worker. */
import { tasks } from './tasks';

/** Arguments that were marked as kept, so they are only sent once. */
let kept: unknown;

self.onmessage = async ({ data }: MessageEvent<{ task: keyof typeof tasks; args: unknown[]; keep: boolean }>) => {
  const { task, args, keep } = data;
  if (keep) {
    kept = args[0] ?? kept;
    args[0] = kept;
  }
  try {
    const result = await (tasks[task] as (...args: unknown[]) => Promise<unknown>)(...args);
    // A result with a buffer of its own is handed over instead of copied.
    const own = result instanceof Uint8Array && result.buffer instanceof ArrayBuffer && result.length === result.buffer.byteLength;
    self.postMessage({ result }, { transfer: own ? [result.buffer as ArrayBuffer] : [] });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
