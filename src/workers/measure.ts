import type { Context } from '../lib/rpc';
import { outputSize, viewable, type ResizeOptions } from '../lib/image-options';
import { loadRust, sniff } from './decode';

/** What a file's header says, read without decoding any pixels. */
export interface Measured {
  format: string;
  width: number;
  height: number;
  frames: number;
}

/** Room for the page, the code and whatever does not grow with the picture. */
const base = 100e6;

/** Formats the browser decodes, which leaves nothing behind in WebAssembly. */
const native = ['jpeg', 'webp', 'bmp', 'gif', 'avif', 'heic'];

/** Bytes per pixel that encoding takes, measured with an 18-megapixel photo. */
const encoding: Record<string, number> = { jpeg: 21, webp: 12, avif: 36, jxl: 25, png: 40, gif: 37 };
const encodingLossless: Record<string, number> = { webp: 38, avif: 49 };

let shown: Promise<boolean> | undefined;
/** Safari shows JPEG XL by itself, so it needs no copies for previews. */
export const showsJxl = () =>
  (shown ??= fetch('data:image/jxl;base64,/woAELASCBAQADAASxiLFcJJQR5ApH9/')
    .then((response) => response.blob())
    .then(createImageBitmap)
    .then(() => true, () => false));

export async function measure(blob: Blob, name: string): Promise<Measured> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const format = sniff(bytes, name);
  const [width, height] =
    format === 'jxl' ? jxlSize(bytes) : format === 'avif' || format === 'heic' ? heifSize(bytes) : await rustSize(bytes, format);
  return { format, width, height, frames: countFrames(bytes, format) };
}

/** Damaged files count as empty. Decoding them reports the error. */
const rustSize = async (bytes: Uint8Array, format: string): Promise<[number, number]> => {
  const rust = await loadRust();
  try {
    const [width, height] = rust.dimensions(bytes, format);
    return [width!, height!];
  } catch {
    return [0, 0];
  }
};

function find(bytes: Uint8Array, text: string, from = 0): number {
  const codes = [...text].map((c) => c.charCodeAt(0));
  for (let i = bytes.indexOf(codes[0]!, from); i >= 0; i = bytes.indexOf(codes[0]!, i + 1)) {
    if (codes.every((code, j) => bytes[i + j] === code)) return i;
  }
  return -1;
}

const viewOf = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.length);

/** The largest picture in the file. The others are thumbnails, masks and tiles. */
function heifSize(bytes: Uint8Array): [number, number] {
  // Sizes are listed ahead of the pictures.
  const head = bytes.subarray(0, 1 << 20);
  const view = viewOf(head);
  let best: [number, number] = [0, 0];
  for (let i = find(head, 'ispe'); i >= 0 && i + 16 <= head.length; i = find(head, 'ispe', i + 4)) {
    const [width, height] = [view.getUint32(i + 8), view.getUint32(i + 12)];
    if (width * height > best[0] * best[1]) best = [width, height];
  }
  return best;
}

function jxlSize(bytes: Uint8Array): [number, number] {
  let at = 0;
  if (bytes[0] !== 0xff) {
    const whole = find(bytes, 'jxlc');
    const part = find(bytes, 'jxlp');
    if (whole < 0 && part < 0) return [0, 0];
    at = whole >= 0 ? whole + 4 : part + 8;
  }
  let bit = (at + 2) * 8;
  const read = (count: number) => {
    let value = 0;
    for (let i = 0; i < count; i++, bit++) value += (((bytes[bit >> 3] ?? 0) >> (bit & 7)) & 1) * 2 ** i;
    return value;
  };
  const small = read(1);
  const side = () => (small ? (read(5) + 1) * 8 : read([9, 13, 18, 30][read(2)]!) + 1);
  const height = side();
  const ratio = [0, 1, 12 / 10, 4 / 3, 3 / 2, 16 / 9, 5 / 4, 2][read(3)]!;
  return [ratio ? Math.floor(height * ratio) : side(), height];
}

function countFrames(bytes: Uint8Array, format: string): number {
  const view = viewOf(bytes);
  let count = 0;
  if (format === 'png') {
    for (let i = 8; i + 12 <= bytes.length; i += view.getUint32(i) + 12) {
      const type = view.getUint32(i + 4);
      if (type === 0x6163544c) return view.getUint32(i + 8); // acTL
      if (type === 0x49444154) break; // IDAT
    }
  } else if (format === 'webp') {
    for (let i = 12; i + 8 <= bytes.length; i += 8 + view.getUint32(i + 4, true) + (view.getUint32(i + 4, true) & 1)) {
      if (view.getUint32(i) === 0x414e4d46) count++; // ANMF
    }
  } else if (format === 'gif') {
    const table = (flags: number) => (flags & 0x80 ? 3 * 2 ** ((flags & 7) + 1) : 0);
    let i = 13 + table(bytes[10] ?? 0);
    while (i < bytes.length && bytes[i] !== 0x3b) {
      if (bytes[i] === 0x2c) {
        count++;
        i += 11 + table(bytes[i + 9] ?? 0);
      } else {
        i += 2;
      }
      while (bytes[i]) i += bytes[i]! + 1;
      i++;
    }
  }
  return Math.max(1, count);
}

const pixels = (width: number, height: number) => width * height;

/** Asks for the memory to turn one picture into another. */
export async function reserveStill(
  context: Context,
  blob: Blob,
  source: Measured,
  format: string,
  options: { lossless: boolean; resize: ResizeOptions; rotate: number; flip: boolean },
) {
  const from = pixels(source.width, source.height);
  const to = pixels(...outputSize(source.width, source.height, options.resize));
  const bySafari = await showsJxl();
  const shown = (name: string) => viewable.includes(name) || (name === 'jxl' && bySafari);
  let bytes = base + blob.size * 2 + from * 8;
  // The other formats are decoded in the module that also encodes some of them.
  if (source.format === 'jxl') bytes += from * 12;
  else if (!native.includes(source.format) && format !== 'png') bytes += from * 8;
  if (to !== from || options.rotate || options.flip) bytes += to * 8;
  bytes += to * ((options.lossless && encodingLossless[format]) || encoding[format] || 19);
  // Previews are PNG copies, and a JPEG XL result is decoded for its own.
  if (!shown(source.format)) bytes += from * 10;
  if (!shown(format)) bytes += to * (format === 'jxl' ? 26 : 10);
  await context.reserve(bytes, `${source.format}-${format}`);
}

/** Asks for the memory to encode an animation whose frames take `perPixel` bytes until then. */
export async function reserveAnimation(
  context: Context,
  source: { width: number; height: number; frames: number },
  perPixel: number,
  options: { format: string; resize: ResizeOptions },
  extra = 0,
) {
  const from = pixels(source.width, source.height);
  const to = pixels(...outputSize(source.width, source.height, options.resize));
  const frames = from * perPixel + to * (options.format === 'gif' ? 6 : 1);
  await context.reserve(base + extra + frames * source.frames + to * 30, `animation-${options.format}`);
}
