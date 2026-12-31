import type { AVIFModule, EncodeOptions } from '@jsquash/avif/codec/enc/avif_enc.js';
import { defaultOptions } from '@jsquash/avif/meta.js';
import { CodedError } from '../lib/rpc';

let single: Promise<AVIFModule> | undefined;
let threaded: Promise<AVIFModule> | undefined;

function load(threads: number): Promise<AVIFModule> {
  if (threads > 1 && crossOriginIsolated) {
    return (threaded ??= import('@jsquash/avif/codec/enc/avif_enc_mt.js').then(({ default: factory }) => {
      // The encoder starts a thread for every core it is told about.
      Object.defineProperty(navigator, 'hardwareConcurrency', { value: Math.min(threads, 8), configurable: true });
      return factory({ noInitialRun: true });
    }));
  }
  return (single ??= import('@jsquash/avif/codec/enc/avif_enc.js').then(({ default: factory }) => factory({ noInitialRun: true })));
}

export default async function ({ width, height, data }: ImageData, options: Partial<EncodeOptions>, threads: number): Promise<Uint8Array> {
  const encoder = await load(threads);
  // Threads work on tiles, which should not get so small that they compress badly.
  const tiles = (side: number) => (threads > 1 ? Math.max(0, Math.min(2, Math.floor(Math.log2(side / 512)))) : 0);
  const result = encoder.encode(new Uint8Array(data.buffer as ArrayBuffer, data.byteOffset, data.length), width, height, {
    ...defaultOptions,
    tileColsLog2: tiles(width),
    tileRowsLog2: tiles(height),
    ...options,
  });
  if (!result) throw new CodedError('encode');
  return result;
}
