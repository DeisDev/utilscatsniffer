import { imageMime, outputSize, type AnimationOptions, type ImageResult } from '../lib/image-options';
import { CodedError, type Context } from '../lib/rpc';
import { fitSize } from '../lib/target';
import { bytesOf, decodeStill, loadRust, pixels } from './decode';
import { encodeStill } from './encode';
import { measure, reserveAnimation } from './measure';

/** A sequence of pictures of one size. Delays are in milliseconds. */
export interface Frames {
  width: number;
  height: number;
  length: number;
  delays: number[];
  frame(index: number, width: number, height: number): Promise<Uint8Array>;
  free(): void;
}

export async function animationFrom(blob: Blob, format: string): Promise<Frames> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  // Still PNG and WebP files are common, so check before decoding everything.
  if (format !== 'gif') {
    const head = new TextDecoder('latin1').decode(bytes.subarray(0, 100_000));
    if (!head.includes(format === 'png' ? 'acTL' : 'ANIM')) throw new CodedError('decode', 'not animated');
  }
  const rust = await loadRust();
  const animation = new rust.Animation(bytes);
  return {
    width: animation.width,
    height: animation.height,
    length: animation.length,
    delays: [...animation.delays],
    frame: async (index, width, height) => animation.frame(index, width, height),
    free: () => animation.free(),
  };
}

async function scale(data: Uint8Array, from: [number, number], to: [number, number]) {
  if (from[0] === to[0] && from[1] === to[1]) return data;
  return (await loadRust()).resize(data, ...from, ...to, 'lanczos');
}

/**
 * Pictures on a canvas as large as the biggest one, centered. They are decoded
 * again for every use, because a few photos would already fill a phone's memory.
 */
export async function blobsAsFrames(
  context: Context,
  blobs: { blob: Blob; name: string }[],
  delay: number,
  options: AnimationOptions,
): Promise<Frames> {
  const sizes: { width: number; height: number }[] = [];
  for (const { blob, name } of blobs) sizes.push(await measure(blob, name));
  // Photos may be stored sideways, so either side can become the width.
  const side = Math.max(...sizes.map((size) => Math.max(size.width, size.height)));
  const largest = Math.max(...sizes.map((size) => size.width * size.height));
  await reserveAnimation(context, { width: side, height: side, frames: blobs.length }, 0, options, largest * 28);
  let width = 0;
  let height = 0;
  for (const { blob, name } of blobs) {
    const image = await decodeStill(blob, name);
    [width, height] = [Math.max(width, image.width), Math.max(height, image.height)];
  }
  return {
    width,
    height,
    length: blobs.length,
    delays: blobs.map(() => delay),
    async frame(index, toWidth, toHeight) {
      const { blob, name } = blobs[index]!;
      const image = await decodeStill(blob, name);
      const ratio = Math.min(toWidth / image.width, toHeight / image.height);
      const [w, h] = [Math.max(1, Math.round(image.width * ratio)), Math.max(1, Math.round(image.height * ratio))];
      const scaled = await scale(bytesOf(image), [image.width, image.height], [w, h]);
      if (w === toWidth && h === toHeight) return scaled;
      const out = new Uint8Array(toWidth * toHeight * 4);
      const [left, top] = [(toWidth - w) >> 1, (toHeight - h) >> 1];
      for (let y = 0; y < h; y++) out.set(scaled.subarray(y * w * 4, (y + 1) * w * 4), ((y + top) * toWidth + left) * 4);
      return out;
    },
    free() {},
  };
}

/** Uncompressed RGBA frames as written by ffmpeg. */
export function rawFrames(raw: Blob, width: number, height: number, fps: number): Frames {
  const size = width * height * 4;
  const length = Math.floor(raw.size / size);
  if (!length) throw new CodedError('decode', 'no frames');
  return {
    width,
    height,
    length,
    delays: Array.from({ length }, () => 1000 / fps),
    async frame(index, toWidth, toHeight) {
      const data = new Uint8Array(await raw.slice(index * size, (index + 1) * size).arrayBuffer());
      return scale(data, [width, height], [toWidth, toHeight]);
    },
    free() {},
  };
}

interface Step {
  index: number;
  delay: number;
}

/** Applies speed, frame rate and direction. */
function timeline(delays: number[], { speed, fps, reverse }: AnimationOptions): Step[] {
  const factor = 100 / speed;
  let steps: Step[] = delays.map((delay, index) => ({ index, delay: delay * factor }));
  if (fps > 0) {
    const interval = 1000 / fps;
    const kept: Step[] = [];
    let time = 0;
    let next = 0;
    for (const step of steps) {
      if (time + 0.5 >= next) {
        kept.push({ ...step });
        next = Math.max(next + interval, time);
      } else {
        kept.at(-1)!.delay += step.delay;
      }
      time += step.delay;
    }
    steps = kept;
  }
  return reverse ? steps.reverse() : steps;
}

/** One quality number stands for both how lossy the packing is and the palette. */
function gifSettings(quality: number, colors: number) {
  return {
    lossy: Math.round(Math.max(0, 95 - quality) * 1.8),
    colors: colors || (quality >= 60 ? 256 : quality >= 40 ? 128 : quality >= 25 ? 64 : 32),
  };
}

export async function animate(
  context: Context,
  frames: Frames,
  options: AnimationOptions,
  dispose = true,
): Promise<ImageResult> {
  const steps = timeline(frames.delays, options);
  const [width, height] = outputSize(frames.width, frames.height, options.resize);
  const rust = await loadRust();
  let builder: { id: string; value: InstanceType<typeof rust.GifBuilder> } | undefined;
  let round = 0;
  const report = (value: number) => context.progress(options.mode === 'size' ? 1 - 0.8 ** (round + value) : value);

  const encode = async (quality: number, factor: number) => {
    const [w, h] = [Math.max(1, Math.round(width * factor)), Math.max(1, Math.round(height * factor))];
    let bytes: Uint8Array;
    if (options.format === 'gif') {
      const id = `${w}x${h}`;
      if (builder?.id !== id) {
        builder?.value.free();
        builder = { id, value: new rust.GifBuilder(w, h, options.loops) };
        // The encoder counts whole milliseconds, so carry the rest along.
        let time = 0;
        for (const { index, delay } of steps) {
          const start = Math.round(time);
          time += delay;
          builder.value.add(await frames.frame(index, w, h), Math.round(time) - start);
        }
      }
      const { lossy, colors } = gifSettings(quality, options.colors);
      bytes = builder.value.encode(colors, options.dither, lossy, options.framePalettes, report);
    } else {
      const muxer = new rust.WebpMuxer(w, h, options.loops < 0 ? 1 : options.loops);
      let time = 0;
      for (const [i, { index, delay }] of steps.entries()) {
        const image = pixels(await frames.frame(index, w, h), w, h);
        const start = Math.round(time);
        time += delay;
        const still = await encodeStill(image, 'webp', {
          quality,
          lossless: false,
          effort: 'balanced',
          colors: 256,
          dither: 1,
          background: '#ffffff',
        });
        muxer.add(still, Math.round(time) - start);
        report((i + 1) / steps.length);
      }
      bytes = muxer.finish();
    }
    round++;
    return { size: bytes.length, value: { bytes, width: w, height: h } };
  };

  try {
    let fits = true;
    let quality: number | undefined;
    let value;
    if (options.mode === 'size') {
      const best = await fitSize(encode, options.target * 1e6, { low: 30, high: 95, mayShrink: options.mayShrink });
      ({ fits, value, quality } = best);
    } else {
      ({ value } = await encode(options.quality, 1));
    }
    return {
      blob: new Blob([value.bytes as Uint8Array<ArrayBuffer>], { type: imageMime(options.format) }),
      format: options.format,
      width: value.width,
      height: value.height,
      sourceWidth: frames.width,
      sourceHeight: frames.height,
      frames: steps.length,
      quality,
      fits,
    };
  } finally {
    builder?.value.free();
    if (dispose) frames.free();
  }
}
