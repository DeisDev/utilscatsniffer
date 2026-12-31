import { bytesOf, decodeStill, loadRust, pixels, type Pixels } from './decode';
import { encodeStill } from './encode';

/** A picture as it is stored in a PDF. */
export type PictureSource =
  | { jpeg: Uint8Array }
  | { deflated: Uint8Array; width: number; height: number; channels: number; filtered: boolean };

/** Undoes the row filters PDF borrows from PNG. */
function unfilter(data: Uint8Array, columns: number, pixel: number, rows: number): Uint8Array {
  const stride = columns * pixel;
  const out = new Uint8Array(stride * rows);
  for (let y = 0; y < rows; y++) {
    const type = data[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const raw = data[y * (stride + 1) + 1 + x]!;
      const left = x >= pixel ? out[y * stride + x - pixel]! : 0;
      const up = y ? out[(y - 1) * stride + x]! : 0;
      const corner = y && x >= pixel ? out[(y - 1) * stride + x - pixel]! : 0;
      let guess = 0;
      if (type === 1) guess = left;
      else if (type === 2) guess = up;
      else if (type === 3) guess = (left + up) >> 1;
      else if (type === 4) {
        const p = left + up - corner;
        const [a, b, c] = [Math.abs(p - left), Math.abs(p - up), Math.abs(p - corner)];
        guess = a <= b && a <= c ? left : b <= c ? up : corner;
      }
      out[y * stride + x] = raw + guess;
    }
  }
  return out;
}

/** Some programs write bytes after the end, so whatever came out until then counts. */
async function inflate(data: Uint8Array, size: number): Promise<Uint8Array | undefined> {
  const out = new Uint8Array(size);
  let at = 0;
  const reader = new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('deflate')).getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done || at >= size) break;
      out.set(value.subarray(0, size - at), at);
      at += value.length;
    }
  } catch (error) {
    if (at < size) throw error;
  }
  return at >= size ? out : undefined;
}

async function load(source: PictureSource): Promise<Pixels | undefined> {
  if ('jpeg' in source) return decodeStill(new Blob([source.jpeg as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' }), 'a.jpg');
  const { width, height, channels, filtered } = source;
  let data = await inflate(source.deflated, (width * channels + (filtered ? 1 : 0)) * height);
  if (!data) return undefined;
  if (filtered) data = unfilter(data, width, channels, height);
  const image = new ImageData(width, height);
  for (let i = 0; i < width * height; i++) {
    for (let c = 0; c < 3; c++) image.data[i * 4 + c] = data[i * channels + (channels === 3 ? c : 0)]!;
    image.data[i * 4 + 3] = 255;
  }
  return image;
}

/** Writes a picture as a JPEG with at most `limit` pixels on its longer side. Gives nothing when it cannot be read. */
export async function shrinkPicture(source: PictureSource, limit: number, quality: number) {
  let image = await load(source).catch(() => undefined);
  if (!image) return undefined;
  const shrink = Math.min(1, limit / Math.max(image.width, image.height));
  if (shrink < 1) {
    const [width, height] = [Math.max(1, Math.round(image.width * shrink)), Math.max(1, Math.round(image.height * shrink))];
    const rust = await loadRust();
    image = pixels(rust.resize(bytesOf(image), image.width, image.height, width, height, 'lanczos'), width, height);
  }
  const jpeg = await encodeStill(image, 'jpeg', { quality, lossless: false, effort: 'balanced', colors: 256, dither: 1, background: '#ffffff' });
  return { jpeg, width: image.width, height: image.height };
}
