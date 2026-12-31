import { buffersOf, free } from './free';
import { tasks, type TaskArgs, type TaskName, type TaskResult } from './tasks';

/** Helpers keep their memory, so they go away when nothing needed them for a while. */
const patience = 8000;

interface Helper {
  worker: Worker;
  /** The first argument it was given last, which is not sent again. */
  kept?: unknown;
}

let helpers: Helper[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;

export function dismiss() {
  for (const { worker } of helpers) worker.terminate();
  helpers = [];
}

function ask<K extends TaskName>(helper: Helper, task: K, args: TaskArgs<K>, keep: boolean, give: boolean): Promise<TaskResult<K>> {
  return new Promise((resolve, reject) => {
    helper.worker.onmessage = ({ data }) => ('error' in data ? reject(new Error(data.error)) : resolve(data.result));
    helper.worker.onerror = (event) => reject(new Error(event.message || 'worker failed'));
    const [first, ...rest] = args;
    helper.worker.postMessage({ task, args: [keep && helper.kept === first ? undefined : first, ...rest], keep }, { transfer: give ? buffersOf(args) : [] });
    if (keep) helper.kept = first;
  });
}

interface CrewOptions<Result> {
  /** How many run at the same time. With one lane everything runs right here. */
  lanes: number;
  /** Set when the first argument is big and the same for many calls. */
  keep?: boolean;
  /** Set when nothing else needs the arguments, so their arrays are handed over instead of copied. */
  give?: boolean;
  /** Set to give one lane a helper too, so its memory can go away. */
  apart?: boolean;
  /** Set when only `onDone` needs the results, so they are not held here. */
  discard?: boolean;
  onDone?: (done: number, result: Result, index: number) => void;
}

/**
 * Runs a task for as long as `next` gives arguments, spread over helpers, and
 * returns the results in order. `next` is called just before each run, so the
 * arguments need not be in memory all at once.
 */
export async function runWhile<K extends TaskName>(
  task: K,
  next: () => Promise<TaskArgs<K> | undefined>,
  { lanes, keep = false, give = false, apart = false, discard = false, onDone }: CrewOptions<TaskResult<K>>,
): Promise<TaskResult<K>[]> {
  const results: TaskResult<K>[] = [];
  let count = 0;
  let done = 0;
  if (lanes <= 1 && !apart) {
    const run = tasks[task] as (...args: TaskArgs<K>) => Promise<TaskResult<K>>;
    for (let args = await next(); args; args = await next()) {
      const result = await run(...args);
      if (give) free(...args);
      if (!discard) results.push(result);
      onDone?.(++done, result, done - 1);
    }
    return results;
  }
  clearTimeout(timer);
  while (helpers.length < lanes) {
    helpers.push({ worker: new Worker(new URL('./crew.worker.ts', import.meta.url), { type: 'module' }) });
  }
  // Arguments are made one after the other, because they may build on each other.
  let turn: Promise<unknown> = Promise.resolve();
  const take = () => {
    const mine = turn.then(async () => {
      const args = await next();
      return args && { args, index: count++ };
    });
    turn = mine;
    return mine;
  };
  try {
    await Promise.all(
      helpers.slice(0, lanes).map(async (helper) => {
        for (let job = await take(); job; job = await take()) {
          const result = await ask(helper, task, job.args, keep, give);
          if (!discard) results[job.index] = result;
          onDone?.(++done, result, job.index);
        }
      }),
    );
  } catch (error) {
    dismiss();
    throw error;
  }
  timer = setTimeout(dismiss, patience);
  return results;
}

/** Runs a task `count` times. */
export function runAll<K extends TaskName>(
  task: K,
  count: number,
  argsFor: (index: number) => TaskArgs<K>,
  options: CrewOptions<TaskResult<K>>,
): Promise<TaskResult<K>[]> {
  let index = 0;
  return runWhile(task, async () => (index < count ? argsFor(index++) : undefined), { ...options, lanes: Math.min(options.lanes, count) });
}
