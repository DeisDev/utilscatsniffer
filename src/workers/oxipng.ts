import { setCreateWorker } from '@jsquash/oxipng/threads.js';
import type { Pixels } from './decode';

type Module = Pick<typeof import('@jsquash/oxipng/codec/pkg/squoosh_oxipng.js'), 'optimise' | 'optimise_raw'>;

setCreateWorker(() => new Worker(new URL('../../node_modules/@jsquash/oxipng/thread-worker.js', import.meta.url), { type: 'module' }));

let single: Promise<Module> | undefined;
let threaded: Promise<Module> | undefined;

/** The threaded module always uses as many threads as it was started with. */
function load(threads: number): Promise<Module> {
  if (threads > 1 && crossOriginIsolated) {
    return (threaded ??= import('@jsquash/oxipng/codec/pkg-parallel/squoosh_oxipng.js').then(async (module) => {
      await module.default();
      await module.initThreadPool(Math.min(threads, 8));
      return module;
    }));
  }
  return (single ??= import('@jsquash/oxipng/codec/pkg/squoosh_oxipng.js').then(async (module) => {
    await module.default();
    return module;
  }));
}

/** Makes a PNG from pixels, or a smaller one from a PNG. */
export default async function (source: Uint8Array | Pixels, level: number, threads: number): Promise<Uint8Array> {
  const { optimise, optimise_raw } = await load(threads);
  if (source instanceof Uint8Array) return optimise(source, level, false, true);
  return optimise_raw(source.data, source.width, source.height, level, false, true);
}
