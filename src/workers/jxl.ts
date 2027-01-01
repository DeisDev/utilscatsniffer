import type { JXLModule } from '@jsquash/jxl/codec/enc/jxl_enc.js';
import { defaultOptions } from '@jsquash/jxl/meta.js';
// The package only offers all its formats at once, so its JPEG XL files are used directly.
import createSmall from '../../node_modules/icodec/dist/jxl-enc.js';
import smallUrl from '../../node_modules/icodec/dist/jxl-enc.wasm?url';
import type { ImageOptions } from '../lib/image-options';
import { CodedError } from '../lib/rpc';
import { startThreaded } from './codec';

/** Works in pieces on one core and needs a third of the memory of the threaded one. */
let small: ReturnType<typeof createSmall> | undefined;
let threaded: Promise<JXLModule> | undefined;

/** Everything but these is left to the small encoder. */
const smallDefaults = {
  alphaQuality: 100,
  brotliEffort: -1,
  epf: -1,
  gaborish: -1,
  responsive: -1,
  progressiveDC: -1,
  progressiveAC: -1,
  qProgressiveAC: -1,
  decodingSpeed: 0,
  photonNoiseIso: 0,
  modular: false,
  lossyPalette: false,
  paletteColors: -1,
  iterations: -1,
  modularColorspace: -1,
  modularPredictor: -1,
  bitDepth: 8,
};

const thread = () => new Worker(new URL('../../node_modules/@jsquash/jxl/codec/enc/jxl_enc_mt_simd.js', import.meta.url), { type: 'module', name: 'em-pthread' });

/** The threaded encoder can crash the page in Safari. Chromium also claims to be AppleWebKit, but always 537.36. */
const safari = /AppleWebKit\/(?!537\.36)/.test(navigator.userAgent);

type Choice = Pick<ImageOptions, 'lossless' | 'effort'>;
const efforts = { fast: 3, balanced: 5, small: 7 };

/** Bytes per pixel that the threaded encoder takes. Nothing when the small one is better or the only one that fits. */
export function threadedCost(pixels: number, { lossless, effort }: Choice, threads: number): number | undefined {
  // Threads hardly speed up lossless files. They save 3% there for three times the memory, and 5 to 16% at the highest effort.
  if (threads < 2 || !crossOriginIsolated || safari || (lossless && effort === 'balanced')) return undefined;
  const cost = lossless && effort === 'small' ? 120 : lossless || effort === 'small' ? 107 : 72;
  // The module cannot have more than 2 GB.
  return pixels * cost < 1.9e9 ? cost : undefined;
}

export async function encodeJxl({ data, width, height }: ImageData, options: Choice & { quality: number }, threads: number): Promise<Uint8Array> {
  const { lossless, effort } = options;
  const settings = { lossless, effort: efforts[effort], quality: lossless ? 100 : options.quality };
  if (threadedCost(width * height, options, threads)) {
    threaded ??= import('@jsquash/jxl/codec/enc/jxl_enc_mt_simd.js').then(({ default: factory }) => startThreaded(factory, Math.min(threads, 8), thread));
    const result = (await threaded).encode(data as Uint8ClampedArray<ArrayBuffer>, width, height, { ...defaultOptions, ...settings });
    if (!result) throw new CodedError('encode');
    return result;
  }
  const { encode } = await (small ??= createSmall({ locateFile: () => smallUrl }));
  const result = encode(data, width, height, { ...smallDefaults, ...settings });
  if (typeof result === 'string') throw new CodedError('encode', result);
  return result;
}

export async function decodeJxl(bytes: Uint8Array): Promise<ImageData> {
  const { default: decode } = await import('@jsquash/jxl/decode.js');
  return decode((bytes.byteLength === bytes.buffer.byteLength ? bytes.buffer : bytes.slice().buffer) as ArrayBuffer);
}
