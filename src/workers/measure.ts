import type { Context } from '../lib/rpc';
import { outputSize, viewable, type ImageOptions, type ResizeOptions } from '../lib/image-options';
import { loadFor, sniff } from './decode';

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

export async function measure(source: Blob | Uint8Array, name: string): Promise<Measured> {
  const bytes = source instanceof Uint8Array ? source : new Uint8Array(await source.arrayBuffer());
  const format = sniff(bytes, name);
  const [width, height] =
    format === 'jxl' ? jxlSize(bytes) : format === 'avif' || format === 'heic' ? heifSize(bytes) : (commonSize(bytes, format) ?? (await rustSize(bytes, format)));
  return { format, width, height, frames: countFrames(bytes, format) };
}

/** Sizes of the usual formats, so most pictures never need the big Rust module. */
function commonSize(bytes: Uint8Array, format: string): [number, number] | undefined {
  const view = viewOf(bytes);
  if (bytes.length < 32) return undefined;
  if (format === 'png') return [view.getUint32(16), view.getUint32(20)];
  if (format === 'gif') return [view.getUint16(6, true), view.getUint16(8, true)];
  if (format === 'webp') {
    const kind = String.fromCharCode(...bytes.subarray(12, 16));
    if (kind === 'VP8 ') return [view.getUint16(26, true) & 0x3fff, view.getUint16(28, true) & 0x3fff];
    if (kind === 'VP8L') {
      const packed = view.getUint32(21, true);
      return [(packed & 0x3fff) + 1, ((packed >> 14) & 0x3fff) + 1];
    }
    if (kind === 'VP8X') return [(view.getUint32(24, true) & 0xffffff) + 1, (view.getUint32(26, true) >>> 8) + 1];
  }
  if (format === 'jpeg') {
    for (let i = 2; i + 9 < bytes.length && bytes[i] === 0xff; i += 2 + view.getUint16(i + 2)) {
      // Markers may be padded.
      while (bytes[i + 1] === 0xff) i++;
      const marker = bytes[i + 1]!;
      const isFrame = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
      if (isFrame && i + 9 < bytes.length) return [view.getUint16(i + 7), view.getUint16(i + 5)];
    }
  }
  return undefined;
}

/** Damaged files count as empty. Decoding them reports the error. */
const rustSize = async (bytes: Uint8Array, format: string): Promise<[number, number]> => {
  const rust = await loadFor(format);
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

/**
 * Whether each step gets a helper that goes away afterwards. JPEG XL needs a lot of memory for writing and as
 * much for reading, and WebAssembly never gives any back.
 */
export const inHelpers = (format: string, threads: number) => format === 'jxl' && threads === 1;

/** Asks for the memory to turn one picture into another. Returns how many versions may be encoded at once. */
export async function reserveStill(
  context: Context,
  blob: Blob,
  source: Measured,
  format: string,
  options: Pick<ImageOptions, 'mode' | 'lossless' | 'effort' | 'resize' | 'rotate' | 'flip'>,
): Promise<number> {
  const from = pixels(source.width, source.height);
  const to = pixels(...outputSize(source.width, source.height, options.resize));
  const bySafari = await showsJxl();
  const shown = (name: string) => viewable.includes(name) || (name === 'jxl' && bySafari);
  let bytes = base + blob.size * 2 + from * 8;
  // The other formats are decoded in the module that also encodes some of them.
  if (source.format === 'jxl') bytes += from * 12;
  else if (!native.includes(source.format) && format !== 'png') bytes += from * 8;
  if (to !== from || options.rotate || options.flip) bytes += to * 8;
  const threaded = format === 'jxl' ? (await import('./jxl')).threadedCost(to, options, context.threads) : undefined;
  const once = to * (threaded ?? ((options.lossless && encodingLossless[format]) || encoding[format] || 19));
  const room = context.memory * 0.4;
  // A size search tries several qualities at the same time. Encoders with threads spread each one over the cores instead.
  const lanes = options.mode === 'size' && format !== 'avif' && !threaded ? Math.max(1, Math.min(6, context.threads, Math.floor(room / once))) : 1;
  // Previews are PNG copies, and a JPEG XL result is decoded for its own.
  if (!shown(source.format)) bytes += from * 10;
  if (inHelpers(format, context.threads)) bytes += Math.max(once + to * 4, shown(format) ? 0 : to * 36);
  else bytes += once * lanes + (shown(format) ? 0 : to * (format === 'jxl' ? 26 : 10));
  await context.reserve(bytes, `${source.format}-${format}`);
  return lanes;
}

/** Pictures that a shared palette is made from. */
export const paletteSamples = 24;
/** Frames worked on at once when a GIF is made in batches. */
export const batchSize = (lanes: number) => lanes * 8;

/** Whether all frames of a video would take too much memory at once. A size search needs them again and again. */
export const inBatches = (context: Context, { width, height, length }: { width: number; height: number; length: number }, options: { format: string; mode: string; reverse: boolean }) =>
  options.format === 'gif' && options.mode !== 'size' && !options.reverse && pixels(width, height) * length * 6 > context.memory * 0.5;

/** Asks for the memory to encode an animation whose frames take `perPixel` bytes until then. */
export async function reserveAnimation(
  context: Context,
  source: { width: number; height: number; frames: number },
  perPixel: number,
  options: { format: string; mode: string; reverse: boolean; resize: ResizeOptions },
  { extra = 0, video = false } = {},
) {
  const from = pixels(source.width, source.height);
  const to = pixels(...outputSize(source.width, source.height, options.resize));
  if (video && inBatches(context, { width: source.width, height: source.height, length: source.frames }, options)) {
    await context.reserve(base + extra + to * (source.frames * 0.7 + paletteSamples * 4 + batchSize(context.lanes) * 6 + context.lanes * 30), 'animation-long');
    return;
  }
  const frames = from * perPixel + to * (options.format === 'gif' ? 6 : 1);
  await context.reserve(base + extra + frames * source.frames + to * 30, `animation-${options.format}`);
}
