/** Drawings made of shapes, and icons for websites. */
import type { ImageOptions } from '../lib/image-options';
import { bytesOf, loadRust, pixels, type Pixels } from './decode';
import { encodeStill } from './encode';

export async function traceSvg(image: Pixels, width: number, height: number, { detail, inks, shapes }: ImageOptions): Promise<Uint8Array> {
  const { default: init, trace } = await import('../wasm/trace/trace.js');
  await init({ module_or_path: (await import('../wasm/trace/trace_bg.wasm?url')).default });
  const svg = trace(bytesOf(image), image.width, image.height, detail, inks, shapes);
  // Big pictures are traced at a smaller size, which must not show.
  return new TextEncoder().encode(svg.replace(/<svg[^>]*>/, `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${image.width} ${image.height}">`));
}

export async function shrinkSvg(svg: string): Promise<string> {
  const { optimize } = await import('svgo/browser');
  return optimize(svg, { multipass: true }).data;
}

/** Icons are square, so the rest of the square stays see-through. */
function square(image: Pixels): Pixels {
  const side = Math.max(image.width, image.height);
  if (image.width === image.height) return image;
  const out = new ImageData(side, side);
  const [from, to] = [new Uint32Array(image.data.buffer, image.data.byteOffset, image.width * image.height), new Uint32Array(out.data.buffer)];
  const [left, top] = [(side - image.width) >> 1, (side - image.height) >> 1];
  for (let y = 0; y < image.height; y++) to.set(from.subarray(y * image.width, (y + 1) * image.width), (top + y) * side + left);
  return out;
}

function onto(image: Pixels, background: string): Pixels {
  const paint = [1, 3, 5].map((at) => parseInt(background.slice(at, at + 2), 16));
  const out = new ImageData(new Uint8ClampedArray(image.data), image.width, image.height);
  for (let i = 0; i < out.data.length; i += 4) {
    const alpha = out.data[i + 3]! / 255;
    for (let j = 0; j < 3; j++) out.data[i + j] = out.data[i + j]! * alpha + paint[j]! * (1 - alpha);
    out.data[i + 3] = 255;
  }
  return out;
}

/** An ICO file that holds PNG pictures. */
function ico(pictures: { side: number; bytes: Uint8Array }[]): Blob {
  const head = new DataView(new ArrayBuffer(6 + pictures.length * 16));
  head.setUint16(2, 1, true);
  head.setUint16(4, pictures.length, true);
  let at = head.byteLength;
  for (const [i, { side, bytes }] of pictures.entries()) {
    const entry = 6 + i * 16;
    head.setUint8(entry, side);
    head.setUint8(entry + 1, side);
    head.setUint16(entry + 4, 1, true);
    head.setUint16(entry + 6, 32, true);
    head.setUint32(entry + 8, bytes.length, true);
    head.setUint32(entry + 12, at, true);
    at += bytes.length;
  }
  return new Blob([head, ...pictures.map(({ bytes }) => bytes as Uint8Array<ArrayBuffer>)], { type: 'image/x-icon' });
}

export async function makeIcons(source: Pixels, background: string): Promise<{ name: string; blob: Blob }[]> {
  const rust = await loadRust();
  const whole = square(source);
  const png = async (side: number, opaque = false) => {
    const image = whole.width === side ? whole : pixels(rust.resize(bytesOf(whole), whole.width, whole.height, side, side, 'lanczos'), side, side);
    const settings = { quality: 100, lossless: true, effort: 'balanced', colors: 256, dither: 0, background } as const;
    return { side, bytes: await encodeStill(opaque ? onto(image, background) : image, 'png', settings) };
  };
  const file = async (name: string, side: number, opaque = false) => ({ name, blob: new Blob([(await png(side, opaque)).bytes as Uint8Array<ArrayBuffer>], { type: 'image/png' }) });
  return [
    { name: 'favicon.ico', blob: ico([await png(16), await png(32), await png(48)]) },
    await file('apple-touch-icon.png', 180, true),
    await file('icon-192.png', 192),
    await file('icon-512.png', 512),
  ];
}
