import initImage, * as rust from '../wasm/image/image.js';
import wasmUrl from '../wasm/image/image_bg.wasm?url';
import { extension } from '../lib/files';
import { CodedError } from '../lib/rpc';

let ready: Promise<unknown> | undefined;
export const loadRust = async () => {
  await (ready ??= initImage({ module_or_path: wasmUrl }));
  return rust;
};

const common = ['png', 'jpeg', 'gif', 'webp', 'bmp', 'ico'];
let rareReady: Promise<unknown> | undefined;

/** The module that reads and writes a format. The one for rare formats is only downloaded for them. */
export async function loadFor(format: string) {
  if (common.includes(format)) return loadRust();
  const rare = await import('../wasm/rare/rare.js');
  await (rareReady ??= import('../wasm/rare/rare_bg.wasm?url').then(({ default: url }) => rare.default({ module_or_path: url })));
  return rare;
}

export type Pixels = ImageData;

export const pixels = (data: Uint8Array, width: number, height: number): Pixels =>
  new ImageData(new Uint8ClampedArray(data.buffer as ArrayBuffer, data.byteOffset, data.length), width, height);

export const bytesOf = (image: Pixels) =>
  new Uint8Array(image.data.buffer, image.data.byteOffset, image.data.length);

/** Recognizes a file by its first bytes, since names are often wrong. */
export function sniff(bytes: Uint8Array, name: string): string {
  const text = String.fromCharCode(...bytes.subarray(0, 32));
  if (text.startsWith('\x89PNG')) return 'png';
  if (text.startsWith('\xFF\xD8\xFF')) return 'jpeg';
  if (text.startsWith('GIF8')) return 'gif';
  if (text.startsWith('RIFF') && text.slice(8, 12) === 'WEBP') return 'webp';
  if (text.startsWith('BM')) return 'bmp';
  if (text.startsWith('\x00\x00\x01\x00')) return 'ico';
  if (text.startsWith('II*\0') || text.startsWith('MM\0*')) return 'tiff';
  if (text.startsWith('qoif')) return 'qoi';
  if (text.startsWith('DDS ')) return 'dds';
  if (text.startsWith('v/1\x01')) return 'exr';
  if (text.startsWith('#?RADIANCE') || text.startsWith('#?RGBE')) return 'hdr';
  if (text.startsWith('farbfeld')) return 'ff';
  if (/^P[1-7]\s/.test(text)) return 'pnm';
  if (text.startsWith('\xFF\x0A') || text.slice(4, 8) === 'JXL ') return 'jxl';
  if (text.slice(4, 8) === 'ftyp') return /avi[fs]/.test(text) ? 'avif' : 'heic';
  const ext = extension(name);
  return ext === 'jpg' ? 'jpeg' : ext === 'heif' ? 'heic' : ext === 'tif' ? 'tiff' : ext;
}

function includes(bytes: Uint8Array, text: string, limit = bytes.length): boolean {
  const codes = [...text].map((c) => c.charCodeAt(0));
  const end = Math.min(limit, bytes.length) - codes.length;
  for (let i = bytes.indexOf(codes[0]!); i >= 0 && i <= end; i = bytes.indexOf(codes[0]!, i + 1)) {
    if (codes.every((code, j) => bytes[i + j] === code)) return true;
  }
  return false;
}

/** Decodes with the browser, which also converts color profiles to sRGB. */
async function native(blob: Blob): Promise<Pixels> {
  const bitmap = await createImageBitmap(blob);
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  try {
    const context = canvas.getContext('2d', { willReadFrequently: true });
    // Safari silently draws nothing on canvases over its size limit.
    context?.fillRect(0, 0, 1, 1);
    if (!context?.getImageData(0, 0, 1, 1).data[3]) throw new CodedError('memory');
    context.clearRect(0, 0, 1, 1);
    context.drawImage(bitmap, 0, 0);
    return context.getImageData(0, 0, canvas.width, canvas.height);
  } finally {
    bitmap.close();
    // Safari keeps the pixels of unused canvases for a while, unless they are empty.
    canvas.width = canvas.height = 0;
  }
}

async function heic(bytes: Uint8Array): Promise<Pixels> {
  // Every worker has its own script, so the module is kept out of them to be downloaded once.
  const [{ default: libheif }, { default: url }] = await Promise.all([
    import('libheif-js/libheif-wasm/libheif.js'),
    import('libheif-js/libheif-wasm/libheif.wasm?url'),
  ]);
  const wasmBinary = await (await fetch(url)).arrayBuffer();
  const [image] = new (await libheif({ wasmBinary })).HeifDecoder().decode(bytes);
  if (!image) throw new CodedError('decode');
  const [width, height] = [image.get_width(), image.get_height()];
  // iPhone photos use the wider Display P3 colors, named in their embedded profile.
  const wide = includes(bytes, 'D\0i\0s\0p\0l\0a\0y\0 \0P\x003', 100_000) || includes(bytes, 'Display P3', 100_000);
  const target = new ImageData(width, height, { colorSpace: wide ? 'display-p3' : 'srgb' });
  await new Promise<void>((resolve, reject) =>
    image.display(target, (result: unknown) => (result ? resolve() : reject(new CodedError('decode')))),
  );
  if (!wide) return target;
  const context = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true })!;
  context.putImageData(target, 0, 0);
  return context.getImageData(0, 0, width, height);
}

/** `known` are the bytes of the blob, when they were already read. */
export async function decodeStill(blob: Blob, name: string, known?: Uint8Array): Promise<Pixels> {
  const bytes = known ?? new Uint8Array(await blob.arrayBuffer());
  const format = sniff(bytes, name);
  try {
    if (format === 'heic') return await native(blob).catch(() => heic(bytes));
    if (format === 'jxl') {
      const { decodeJxl } = await import('./jxl');
      return await decodeJxl(bytes);
    }
    if (format === 'avif') {
      return await native(blob).catch(async () => {
        const { default: decode } = await import('@jsquash/avif/decode.js');
        return (await decode(bytes.buffer as ArrayBuffer)) as Pixels;
      });
    }
    // A canvas rounds half-transparent colors, so files that may have them go
    // through Rust. Color profiles still need the browser.
    const profile = includes(bytes, 'iCCP', 4096) || includes(bytes, 'ICCP', 64);
    const mayBeTransparent =
      format === 'png' || (format === 'webp' && (includes(bytes, 'VP8L', 64) || includes(bytes, 'ALPH', 65536)));
    if (['jpeg', 'webp', 'bmp', 'gif'].includes(format) || profile) {
      if (profile || !mayBeTransparent) {
        const result = await native(blob).catch(() => undefined);
        if (result) return result;
      }
    }
    const rust = await loadFor(format);
    let raster;
    try {
      raster = rust.decode(bytes, format);
    } catch (error) {
      // Icons may hold PNGs without transparency, which only browsers accept.
      if (format === 'ico') return await native(blob);
      throw error;
    }
    const { width, height } = raster;
    return pixels(raster.into_data(), width, height);
  } catch (error) {
    throw new CodedError('decode', String(error));
  }
}
