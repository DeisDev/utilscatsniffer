// The package picks a threaded build when it can, but every picture already has
// a worker of its own, so this always loads the single-threaded encoder.
import factory, { type EncodeOptions } from '@jsquash/avif/codec/enc/avif_enc.js';
import { defaultOptions } from '@jsquash/avif/meta.js';
import { CodedError } from '../lib/rpc';

let ready: ReturnType<typeof factory> | undefined;

export default async function (image: ImageData, options: Partial<EncodeOptions>): Promise<Uint8Array> {
  const encoder = await (ready ??= factory({ noInitialRun: true }));
  const { width, height, data } = image;
  const result = encoder.encode(new Uint8Array(data.buffer as ArrayBuffer), width, height, { ...defaultOptions, ...options });
  if (!result) throw new CodedError('encode');
  return result;
}
