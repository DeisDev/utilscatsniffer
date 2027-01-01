import { imageMime, outputSize, type AnimationOptions, type ImageResult } from '../lib/image-options';
import { CodedError, type Context } from '../lib/rpc';
import { fitSize, inTurn } from '../lib/target';
import { bytesOf, decodeStill, loadRust, pixels } from './decode';
import { runAll, runWhile } from './crew';
import { batchSize, inBatches, measure, paletteSamples, reserveAnimation } from './measure';

/** A sequence of pictures of one size. Delays are in milliseconds. */
export interface Frames {
  width: number;
  height: number;
  length: number;
  delays: number[];
  frame(index: number, width: number, height: number): Promise<Uint8Array>;
  /** Frames from all over a video, which never has clear pixels. */
  samples?(count: number): Promise<Uint8Array[]>;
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
  await reserveAnimation(context, { width: side, height: side, frames: blobs.length }, 0, options, { extra: largest * 28 });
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
  const read = async (index: number) => new Uint8Array(await raw.slice(index * size, (index + 1) * size).arrayBuffer());
  return {
    width,
    height,
    length,
    delays: Array.from({ length }, () => 1000 / fps),
    async frame(index, toWidth, toHeight) {
      return scale(await read(index), [width, height], [toWidth, toHeight]);
    },
    samples: (count) => Promise.all(Array.from({ length: Math.min(count, length) }, (_, i) => read(Math.floor((i * length) / Math.min(count, length))))),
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

/** The part of a frame that differs from the one before, or nothing. Starts at even pixels, as WebP needs. */
function changed(before: Uint8Array | undefined, now: Uint8Array, width: number, height: number) {
  if (!before) return { x: 0, y: 0, w: width, h: height };
  const [a, b] = [before, now].map((data) => new Uint32Array(data.buffer, data.byteOffset, width * height)) as [Uint32Array, Uint32Array];
  let top = 0;
  const same = (y: number) => {
    for (let i = y * width; i < (y + 1) * width; i++) if (a[i] !== b[i]) return false;
    return true;
  };
  while (top < height && same(top)) top++;
  if (top === height) return undefined;
  let bottom = height;
  while (same(bottom - 1)) bottom--;
  let [left, right] = [width, 0];
  for (let y = top; y < bottom; y++) {
    const row = y * width;
    for (let x = 0; x < left; x++) if (a[row + x] !== b[row + x]) left = x;
    for (let x = width - 1; x >= right; x--) if (a[row + x] !== b[row + x]) right = x + 1;
  }
  const [x, y] = [left & ~1, top & ~1];
  return { x, y, w: right - x, h: bottom - y };
}

function crop(data: Uint8Array, width: number, { x, y, w, h }: { x: number; y: number; w: number; h: number }): Uint8Array {
  if (w === width && !y && data.length === w * h * 4) return data;
  const out = new Uint8Array(w * h * 4);
  for (let row = 0; row < h; row++) out.set(data.subarray(((y + row) * width + x) * 4, ((y + row) * width + x + w) * 4), row * w * 4);
  return out;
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
  // Phones only have a little to spare for helpers.
  const lanes = Math.max(1, Math.min(8, context.threads > 1 ? context.lanes : Math.min(context.lanes, Math.floor(200e6 / (20e6 + width * height * 30)))));
  let builder: { id: string; colors?: string; value: InstanceType<typeof rust.GifBuilder> } | undefined;
  const long = !!frames.samples && inBatches(context, { width, height, length: frames.length }, options);
  let round = 0;
  const report = (value: number) => context.progress(options.mode === 'size' ? 1 - 0.8 ** (round + value) : value);

  async function gif(w: number, h: number, quality: number): Promise<Uint8Array> {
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
    const { value } = builder;
    const { lossy, colors } = gifSettings(quality, options.colors);
    // Size searches mostly change `lossy`, so the colors are kept.
    if (builder.colors !== String(colors)) {
      const palette = options.framePalettes ? new Uint8Array() : value.palette(colors);
      const made = await runAll('remap', value.length, (i) => [value.frame(i), w, h, palette.slice(), colors, options.dither], {
        lanes,
        give: true,
        onDone: (done) => report((done / value.length) * 0.5),
      });
      made.forEach(({ palette, indices }, i) => value.set_indices(i, palette, indices));
      builder.colors = String(colors);
    }
    const pieces = value.plan(lossy);
    const packed = await runAll('pack', pieces, (i) => [value.piece_pixels(i), value.piece_palette(i), lossy], {
      lanes,
      give: true,
      onDone: (done) => report(0.5 + (done / pieces) * 0.5),
    });
    return value.finish(packed);
  }

  /** Makes a GIF from a few frames at a time, and only keeps what they pack into. */
  async function longGif(): Promise<Uint8Array> {
    const { lossy, colors } = gifSettings(options.quality, options.colors);
    let palette = new Uint8Array();
    if (!options.framePalettes) {
      const sampler = new rust.GifBuilder(width, height, 0);
      for (const sample of await frames.samples!(paletteSamples)) sampler.add(sample, 1);
      palette = sampler.palette(colors) as Uint8Array<ArrayBuffer>;
      sampler.free();
    }
    const gif = new rust.GifBuilder(width, height, options.loops);
    try {
      const packed: Uint8Array[] = [];
      let time = 0;
      let done = 0;
      for (let next = 0; next < steps.length; ) {
        for (const { index, delay } of steps.slice(next, (next += batchSize(lanes)))) {
          const start = Math.round(time);
          time += delay;
          gif.add(await frames.frame(index, width, height), Math.round(time) - start);
        }
        const made = await runAll('remap', gif.length - done, (i) => [gif.frame(done + i), width, height, palette.slice(), colors, options.dither], { lanes, give: true });
        let pieces = packed.length;
        for (const { palette, indices } of made) pieces = gif.settle(done++, palette, indices, lossy);
        const first = packed.length;
        packed.push(...(await runAll('pack', pieces - first, (i) => [gif.piece_pixels(first + i), gif.piece_palette(first + i), lossy], { lanes, give: true })));
        report(Math.min(1, next / steps.length));
      }
      return gif.finish(packed);
    } finally {
      gif.free();
    }
  }

  async function webp(w: number, h: number, quality: number): Promise<Uint8Array> {
    const settings = { quality, lossless: false, effort: 'balanced', colors: 256, dither: 1, background: '#ffffff' } as const;
    const pieces: { at: { x: number; y: number; w: number; h: number }; delay: number }[] = [];
    let last: Uint8Array | undefined;
    let next = 0;
    let time = 0;
    // Only what changed is stored. Frames without a change make the one before last longer.
    const find = async (): Promise<Uint8Array | undefined> => {
      while (next < steps.length) {
        const { index, delay } = steps[next++]!;
        const frame = await frames.frame(index, w, h);
        const start = Math.round(time);
        time += delay;
        const at = changed(last, frame, w, h);
        last = frame;
        if (at) {
          pieces.push({ at, delay: Math.round(time) - start });
          return crop(frame, w, at);
        }
        pieces.at(-1)!.delay += Math.round(time) - start;
      }
      return undefined;
    };
    const stills = await runWhile('encode', async () => {
      const data = await find();
      if (!data) return undefined;
      const { at } = pieces.at(-1)!;
      return [pixels(data, at.w, at.h), 'webp', settings];
    }, { lanes, onDone: () => report(next / steps.length) });
    const muxer = new rust.WebpMuxer(w, h, options.loops < 0 ? 1 : options.loops);
    stills.forEach((still, i) => {
      const { at, delay } = pieces[i]!;
      muxer.add(still, delay, at.x, at.y, at.w, at.h);
    });
    return muxer.finish();
  }

  const encode = async (quality: number, factor: number) => {
    const [w, h] = [Math.max(1, Math.round(width * factor)), Math.max(1, Math.round(height * factor))];
    const bytes = await (long ? longGif() : options.format === 'gif' ? gif(w, h, quality) : webp(w, h, quality));
    round++;
    return { size: bytes.length, value: { bytes, width: w, height: h } };
  };

  try {
    let fits = true;
    let quality: number | undefined;
    let value;
    if (options.mode === 'size') {
      const best = await fitSize(inTurn(encode), options.target * 1e6, { low: 30, high: 95, mayShrink: options.mayShrink });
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
