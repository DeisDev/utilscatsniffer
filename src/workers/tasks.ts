/** Steps of a job that can run on any worker. */
import type { encodeAacPiece } from './aac';
import type { packBlock } from './archive-wasm';
import { bytesOf, decodeStill, loadRust, type Pixels } from './decode';
import { encodeStill, type Settings } from './encode';
import type { encodeMp3 } from './mp3';
import type { encodeOgg } from './ogg';
import type { shrinkPicture } from './picture';
import type { compressStrip } from './strips';

async function loadAudio() {
  const [audio, { default: url }] = await Promise.all([import('../wasm/audio/audio.js'), import('../wasm/audio/audio_bg.wasm?url')]);
  await audio.default({ module_or_path: url });
  return audio;
}

export const tasks = {
  packBlock: async (...args: Parameters<typeof packBlock>) => (await import('./archive-wasm')).packBlock(...args),

  shrinkPicture: async (...args: Parameters<typeof shrinkPicture>) => (await import('./picture')).shrinkPicture(...args),

  async unpack(packed: Uint8Array, size: number): Promise<Uint8Array<ArrayBuffer>> {
    const { default: init, unpack } = await import('../wasm/unpack/unpack.js');
    await init({ module_or_path: (await import('../wasm/unpack/unpack_bg.wasm?url')).default });
    return unpack(packed, size) as Uint8Array<ArrayBuffer>;
  },

  /** Encodes samples of a split FLAC job. Blobs keep long recordings out of memory. */
  async flac(samples: Uint8Array, channels: number, rate: number, bits: number, first: number) {
    const { flac_chunk } = await loadAudio();
    const chunk = flac_chunk(samples, channels, rate, bits, first);
    const { smallest, largest } = chunk;
    return { smallest, largest, blob: new Blob([chunk.into_bytes() as Uint8Array<ArrayBuffer>]) };
  },

  /** Encodes samples of a split Opus job. */
  async opus(samples: Uint8Array, channels: number, bitrate: number, lead: boolean): Promise<Uint8Array> {
    return (await loadAudio()).opus_chunk(samples, channels, bitrate, lead);
  },

  encodeAacPiece: async (...args: Parameters<typeof encodeAacPiece>) => (await import('./aac')).encodeAacPiece(...args),

  encodeMp3: async (...args: Parameters<typeof encodeMp3>) => (await import('./mp3')).encodeMp3(...args),

  encodeOgg: async (...args: Parameters<typeof encodeOgg>) => (await import('./ogg')).encodeOgg(...args),

  compressStrip: async (...args: Parameters<typeof compressStrip>) => (await import('./strips')).compressStrip(...args),

  encode: (image: Pixels, format: string, settings: Settings) => encodeStill(image, format, settings),

  /** A PNG copy of a picture that the browser cannot show. */
  async preview(picture: Blob, name: string): Promise<Blob> {
    const image = await decodeStill(picture, name);
    return new Blob([(await loadRust()).encode(bytesOf(image), image.width, image.height, 'png') as Uint8Array<ArrayBuffer>], { type: 'image/png' });
  },

  /** Draws a frame with a palette, or with one of its own when that is empty. */
  async remap(frame: Uint8Array, width: number, height: number, palette: Uint8Array, colors: number, dither: number) {
    const made = (await loadRust()).gif_remap(frame, width, height, palette, colors, dither);
    return { palette: made.palette, indices: made.into_indices() };
  },

  /** Draws a strip of a picture with a palette. */
  async remapStrip(strip: Uint8Array, width: number, height: number, lead: number, palette: Uint8Array, dither: number): Promise<Uint8Array> {
    return (await loadRust()).png_remap(strip, width, height, lead, palette, dither);
  },

  async pack(pixels: Uint8Array, palette: Uint8Array, lossy: number): Promise<Uint8Array> {
    return (await loadRust()).gif_pack(pixels, palette, lossy);
  },
};

export type Tasks = typeof tasks;
export type TaskName = keyof Tasks;
export type TaskArgs<K extends TaskName> = Parameters<Tasks[K]>;
export type TaskResult<K extends TaskName> = Awaited<ReturnType<Tasks[K]>>;
