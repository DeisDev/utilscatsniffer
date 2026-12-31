/** Starts the encoders that Emscripten made. */
type Factory<T> = (options: object) => Promise<T>;

/** Starts a threaded encoder. It would wait forever for a thread that cannot start, so that becomes an error. */
export async function startThreaded<T>(factory: Factory<T>, threads: number, open: () => Worker): Promise<T> {
  const workers: Worker[] = [];
  try {
    return await new Promise<T>((resolve, reject) => {
      const createWorker = () => {
        const worker = open();
        workers.push(worker);
        worker.addEventListener('error', (event) => reject(new Error(event.message || 'worker failed')));
        return worker;
      };
      factory({ noInitialRun: true, threads, createWorker }).then(resolve, reject);
    });
  } catch (error) {
    for (const worker of workers) worker.terminate();
    throw error;
  }
}
