import init, * as rust from '../wasm/strips/strips.js';
import wasmUrl from '../wasm/strips/strips_bg.wasm?url';

let ready: Promise<unknown> | undefined;
export async function loadStrips() {
  await (ready ??= init({ module_or_path: wasmUrl }));
  return rust;
}

/** Matches reach back this far. */
export const window = 32768;
const stripSize = 2 ** 20;

export async function compressStrip(data: Uint8Array, history: number, last: boolean, level: number): Promise<Uint8Array> {
  const { compress } = await loadStrips();
  return compress(data, history, last, level);
}

type Run = (count: number, argsFor: (index: number) => Parameters<typeof compressStrip>) => Promise<Uint8Array[]>;

/** Compresses the pixels of a PNG again. Returns the same file when that does not help. */
export async function repackPng(png: Uint8Array, level: number, run: Run): Promise<Uint8Array> {
  const view = new DataView(png.buffer, png.byteOffset, png.length);
  const pieces: Uint8Array<ArrayBuffer>[] = [];
  let [start, end] = [0, 0];
  for (let at = 8; at < png.length; at += view.getUint32(at) + 12) {
    if (view.getUint32(at + 4) !== 0x49444154) continue; // IDAT
    start ||= at;
    end = at + view.getUint32(at) + 12;
    pieces.push(png.slice(at + 8, end - 4));
  }
  const old = new Blob(pieces);
  const pixels = new Uint8Array(await new Response(old.stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer());
  const count = Math.ceil(pixels.length / stripSize);
  const strips = await run(count, (i) => {
    const from = i * stripSize;
    const history = Math.min(from, window);
    return [pixels.slice(from - history, from + stripSize), history, i === count - 1, level];
  });
  const size = strips.reduce((sum, strip) => sum + strip.length, 0) + 6;
  if (size >= old.size) return png;

  const { checksum } = await loadStrips();
  const made = new Uint8Array(png.length - (end - start) + size + 12);
  made.set(png.subarray(0, start));
  const out = new DataView(made.buffer);
  out.setUint32(start, size);
  out.setUint32(start + 4, 0x49444154);
  out.setUint16(start + 8, 0x78da);
  let at = start + 10;
  for (const strip of strips) {
    made.set(strip, at);
    at += strip.length;
  }
  // The pixels are the same, and so is their checksum.
  made.set(new Uint8Array(await old.slice(-4).arrayBuffer()), at);
  out.setUint32(at + 4, checksum(made.subarray(start + 4, at + 4)));
  made.set(png.subarray(end), at + 8);
  return made;
}
