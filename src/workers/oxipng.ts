// The package's own loader starts a thread pool, but each picture already has a
// worker of its own, so the single-threaded module is used directly.
import init, { optimise } from '@jsquash/oxipng/codec/pkg/squoosh_oxipng.js';
import wasmUrl from '@jsquash/oxipng/codec/pkg/squoosh_oxipng_bg.wasm?url';

let ready: Promise<unknown> | undefined;

export default async function (png: Uint8Array, level: number): Promise<Uint8Array> {
  await (ready ??= init(wasmUrl));
  return optimise(png, level, false, true);
}
