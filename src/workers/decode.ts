import initImage, * as rust from '../wasm/image/image.js';
import wasmUrl from '../wasm/image/image_bg.wasm?url';
import { extension } from '../lib/files';
import { CodedError } from '../lib/rpc';

let ready: Promise<unknown> | undefined;
export const loadRust = async () => {
  await (ready ??= initImage({ module_or_path: wasmUrl }));
  return rust;
};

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
  const context = canvas.getContext('2d', { willReadFrequently: true })!;
  context.drawImage(bitmap, 0, 0);
  bitmap.close();
  return context.getImageData(0, 0, canvas.width, canvas.height);
}

async function heic(bytes: Uint8Array): Promise<Pixels> {
  const { default: libheif } = await import('libheif-js/libheif-wasm/libheif-bundle.mjs');
  const [image] = new (await libheif()).HeifDecoder().decode(bytes);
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

export async function decodeStill(blob: Blob, name: string): Promise<Pixels> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const format = sniff(bytes, name);
  try {
    if (format === 'heic') return await native(blob).catch(() => heic(bytes));
    if (format === 'jxl') {
      const { default: decode } = await import('@jsquash/jxl/decode.js');
      return await decode(bytes.buffer);
    }
    if (format === 'avif') {
      return await native(blob).catch(async () => {
        const { default: decode } = await import('@jsquash/avif/decode.js');
        return (await decode(bytes.buffer)) as Pixels;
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
    const rust = await loadRust();
    const raster = rust.decode(bytes, format);
    const { width, height } = raster;
    return pixels(raster.into_data(), width, height);
  } catch (error) {
    throw new CodedError('decode', String(error));
  }
}
