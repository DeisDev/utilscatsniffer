// The package only offers all its formats at once, so its JPEG XL files are used
// directly. This libjxl works in pieces and needs a third of the memory of older ones.
import createDecoder from '../../node_modules/icodec/dist/jxl-dec.js';
import decoderUrl from '../../node_modules/icodec/dist/jxl-dec.wasm?url';
import createEncoder from '../../node_modules/icodec/dist/jxl-enc.js';
import encoderUrl from '../../node_modules/icodec/dist/jxl-enc.wasm?url';
import { CodedError } from '../lib/rpc';

// The decoder calls this by name to hand over its pixels.
Object.assign(globalThis, {
  _icodec_ImageData: (data: Uint8ClampedArray<ArrayBuffer>, width: number, height: number) => new ImageData(data, width, height),
});

let encoder: ReturnType<typeof createEncoder> | undefined;
let decoder: ReturnType<typeof createDecoder> | undefined;

/** Everything but these is left to the encoder. */
const defaults = {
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

export async function encodeJxl({ data, width, height }: ImageData, options: { quality: number; lossless: boolean; effort: number }): Promise<Uint8Array> {
  const { encode } = await (encoder ??= createEncoder({ locateFile: () => encoderUrl }));
  const result = encode(data, width, height, { ...defaults, ...options });
  if (typeof result === 'string') throw new CodedError('encode', result);
  return result;
}

export async function decodeJxl(bytes: Uint8Array): Promise<ImageData> {
  const { decode } = await (decoder ??= createDecoder({ locateFile: () => decoderUrl }));
  const result = decode(bytes);
  if (typeof result === 'string') throw new CodedError('decode', result);
  return result;
}
