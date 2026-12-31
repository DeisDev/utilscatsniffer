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
    self.postMessage({ result });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
