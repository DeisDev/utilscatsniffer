import {
  exifFormats,
  imageMime,
  lossyFormats,
  outputSize,
  viewable,
  type AnimationOptions,
  type ImageOptions,
  type ImageResult,
} from '../lib/image-options';
import { CodedError, serve, type Context } from '../lib/rpc';
import { fitSize } from '../lib/target';
import { runAll } from './crew';
import { animate, animationFrom, blobsAsFrames, rawFrames, type Frames } from './animate';
import { bytesOf, decodeStill, loadRust, pixels, type Pixels } from './decode';
import { encodeStill, optimizePng } from './encode';
import { measure, reserveAnimation, reserveStill, showsJxl, type Measured } from './measure';

/** The last source stays decoded, because changing settings re-encodes it. */
let cache: { key: string; measured: Measured; image: Pixels } | undefined;
let animationCache: { key: string; frames: Frames; format: string } | undefined;

const toBlob = (bytes: Uint8Array, format: string) =>
  new Blob([bytes as Uint8Array<ArrayBuffer>], { type: imageMime(format) });

async function convert(context: Context, blob: Blob, name: string, key: string, options: ImageOptions): Promise<ImageResult> {
  // Kept only while they are needed, because the pixels stay in memory as well.
  let bytes: Uint8Array | undefined;
  const read = async () => (bytes ??= new Uint8Array(await blob.arrayBuffer()));
  const { measured } = cache?.key === key ? cache : { measured: await measure(await read(), name) };
  const sourceFormat = measured.format;
  // Formats that cannot be written come back as PNG.
  const writable = ['heic', 'svg', 'pnm', 'hdr', 'exr', 'dds', 'ff'].includes(sourceFormat) ? 'png' : sourceFormat;
  const format = options.format === 'same' ? (/^(webp|jpeg|png|avif|jxl|gif|ico|bmp|tiff|tga|qoi)$/.test(writable) ? writable : 'png') : options.format;

  const { frames } = measured;
  if (frames > 1 && (format === 'gif' || format === 'webp')) {
    const { animationDefaults } = await import('../lib/image-options');
    const { mode, quality, target, mayShrink, resize } = options;
    cache = undefined;
    await reserveAnimation(context, measured, 4, { format, resize }, blob.size * 2);
    const animation = await animationFrom(blob, sourceFormat).catch((error) => {
      throw new CodedError('decode', String(error));
    });
    return animate(context, animation, { ...animationDefaults, format, mode, quality, target, mayShrink, resize });
  }

  const lanes = await reserveStill(context, blob, measured, format, options);
  // Lets go of the last picture before the next one is decoded.
  if (cache?.key !== key) cache = undefined;
  cache ??= { key, measured, image: await decodeStill(blob, name, await read()) };
  const source = cache.image;
  context.progress(0.3);
  const turned = turn(source, options.rotate, options.flip);
  const [width, height] = outputSize(turned.width, turned.height, options.resize);
  const same = format === sourceFormat && frames === 1;
  let exif: Uint8Array | undefined;
  if (exifFormats.includes(sourceFormat) && (same || (options.keepExif && exifFormats.includes(format)))) {
    exif = (await loadRust()).exif(await read());
  }
  bytes = undefined;
  const kept = options.keepExif ? exif : undefined;
  // Encoding a file again never improves it, so its own size is a limit too.
  const targetBytes = Math.min(options.target * 1e6, same ? blob.size : Infinity) - (kept ? kept.length + 64 : 0);
  const sizeMode = options.mode === 'size' && lossyFormats.includes(format) && !options.lossless;

  const scaled = new Map<string, Pixels>();
  const at = async (scale: number): Promise<Pixels> => {
    const size: [number, number] = [Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale))];
    const id = size.join('x');
    let image = scaled.get(id);
    if (!image) {
      image = turned;
      if (size[0] !== turned.width || size[1] !== turned.height) {
        const rust = await loadRust();
        image = pixels(rust.resize(bytesOf(turned), turned.width, turned.height, ...size, options.resize.filter), ...size);
      }
      scaled.clear();
      scaled.set(id, image);
    }
    return image;
  };

  if (format === 'svg') {
    const { traceSvg } = await import('./drawing');
    return {
      blob: toBlob(await traceSvg(await at(Math.min(1, Math.sqrt(2e6 / (width * height)))), width, height, options), format),
      format, width, height, sourceWidth: source.width, sourceHeight: source.height, frames: 1, fits: true, flattened: frames > 1,
      sourcePreview: viewable.includes(sourceFormat) || (sourceFormat === 'jxl' && (await showsJxl())) ? undefined : await preview(source),
    };
  }

  let made: Uint8Array;
  let quality: number | undefined;
  let final = { width, height };
  if (sizeMode) {
    let tries = 0;
    const step = () => context.progress(0.3 + 0.7 * (1 - 0.75 ** (++tries / lanes)));
    // PNG has no quality, so the scale becomes a number of colors.
    const settings = (q: number) => (format === 'png' ? { ...options, colors: Math.max(2, Math.round(256 * (q / 100) ** 2)) } : { ...options, quality: q });
    const encode = async (qualities: number[], scale: number) => {
      const image = await at(scale);
      const results =
        lanes > 1
          ? await runAll('encode', qualities.length, (i) => [image, format, settings(qualities[i]!)], { lanes, keep: true, onDone: step })
          : [await encodeStill(image, format, settings(qualities[0]!), context.threads)];
      if (lanes === 1) step();
      return results.map((value) => ({ size: value.length, value: { bytes: value, width: image.width, height: image.height } }));
    };
    // Big pictures are tried out on a sample first, which takes a fraction of the time.
    let sampled: { image: Pixels; from: Pixels; share: number } | undefined;
    const rehearse = async (qualities: number[], scale: number) => {
      const from = await at(scale);
      if (sampled?.from !== from) sampled = { from, ...sample(from) };
      const { image, share } = sampled;
      const results = await runAll('encode', qualities.length, (i) => [image, format, settings(qualities[i]!)], { lanes: Math.min(6, context.threads), keep: true });
      return results.map((value) => value.length / share);
    };
    const big = width * height > 2e6;
    const whole = await at(1);
    let lossless: Uint8Array | undefined;
    if (format === 'png') {
      const { image, share } = big ? sample(whole) : { image: whole, share: 1 };
      const trial = await encodeStill(image, format, { ...options, lossless: true }, context.threads);
      if (!big) lossless = trial;
      else if (trial.length / share < targetBytes * 1.2) lossless = await encodeStill(whole, format, { ...options, lossless: true }, context.threads);
    }
    if (lossless && lossless.length <= targetBytes) {
      made = lossless;
    } else {
      const high = format === 'png' ? 100 : 95;
      const best = await fitSize(encode, targetBytes, { low: format === 'png' ? 35 : 40, high, mayShrink: options.mayShrink, lanes, rehearse: big ? rehearse : undefined });
      ({ bytes: made, ...final } = best.value);
      quality = format === 'png' ? undefined : best.quality;
    }
  } else if (format === 'png' && sourceFormat === 'png' && options.lossless && turned === source && width === source.width && height === source.height && frames === 1) {
    // Optimizing the file itself keeps 16-bit color and profiles.
    made = await optimizePng(new Uint8Array(await blob.arrayBuffer()), options.effort, context.threads);
  } else {
    made = await encodeStill(await at(1), format, options, context.threads);
  }

  if (kept) made = (await loadRust()).with_exif(made, format, kept);

  // The original is better than a larger copy, unless it has details that should go.
  const untouched = same && turned === source && width === source.width && height === source.height && (options.keepExif || !exif);
  if (untouched && made.length >= blob.size && (!sizeMode || blob.size <= options.target * 1e6)) {
    made = new Uint8Array(await blob.arrayBuffer());
    final = { width, height };
    quality = undefined;
  }
  const fits = !sizeMode || made.length <= options.target * 1e6;

  const result: ImageResult = {
    blob: toBlob(made, format),
    format,
    ...final,
    sourceWidth: source.width,
    sourceHeight: source.height,
    frames: 1,
    quality,
    fits,
    flattened: frames > 1,
  };
  const jxl = await showsJxl();
  const shown = (name: string) => viewable.includes(name) || (name === 'jxl' && jxl);
  if (!shown(sourceFormat)) result.sourcePreview = await preview(source);
  if (!shown(format)) {
    result.resultPreview = await preview(format === 'jxl' ? await decodeStill(result.blob, 'a.jxl') : await at(1));
  }
  return result;
}

/** Squares from all over a picture, joined into one about a ninth of its size. */
function sample(image: Pixels): { image: Pixels; share: number } {
  const side = 256;
  const [columns, rows] = [Math.floor(image.width / side), Math.floor(image.height / side)];
  if (columns < 3 || rows < 3) return { image, share: 1 };
  const [across, down] = [Math.floor(columns / 3), Math.floor(rows / 3)];
  const out = new ImageData(across * side, down * side);
  const from = new Uint32Array(image.data.buffer, image.data.byteOffset, image.width * image.height);
  const to = new Uint32Array(out.data.buffer);
  for (let y = 0; y < out.height; y++) {
    const row = Math.floor(y / side);
    for (let column = 0; column < across; column++) {
      // The offsets move along, so columns and rows of the picture do not line up with the squares.
      const left = (column * 3 + ((row + column) % 3)) * side;
      const top = (row * 3 + (column % 3)) * side;
      const start = (top + (y % side)) * image.width + left;
      to.set(from.subarray(start, start + side), y * out.width + column * side);
    }
  }
  return { image: out, share: (out.width * out.height) / (image.width * image.height) };
}

async function preview(image: Pixels): Promise<Blob> {
  const rust = await loadRust();
  return toBlob(rust.encode(bytesOf(image), image.width, image.height, 'png'), 'png');
}

function turn(image: Pixels, rotate: number, flip: boolean): Pixels {
  if (!rotate && !flip) return image;
  const { width, height } = image;
  const swap = rotate % 180 !== 0;
  const out = new ImageData(swap ? height : width, swap ? width : height);
  const from = new Uint32Array(image.data.buffer, image.data.byteOffset, width * height);
  const to = new Uint32Array(out.data.buffer);
  // Where the first pixel comes from, and how far apart its neighbors to the right and below are.
  let [first, right, below] = {
    0: [0, 1, width],
    90: [(height - 1) * width, -width, 1],
    180: [width * height - 1, -1, -width],
    270: [width - 1, width, -1],
  }[rotate] as [number, number, number];
  if (flip) [first, right] = [first + right * (out.width - 1), -right];
  // Going through small squares keeps both pictures in the processor's cache.
  const side = 64;
  for (let top = 0; top < out.height; top += side) {
    for (let left = 0; left < out.width; left += side) {
      const end = Math.min(left + side, out.width);
      for (let y = top; y < Math.min(top + side, out.height); y++) {
        let at = first + y * below + left * right;
        for (let x = left, i = y * out.width + left; x < end; x++, i++, at += right) to[i] = from[at]!;
      }
    }
  }
  return out;
}

const handlers = serve({
  convert,

  /** Everything a website needs to have an icon. */
  async icons(context: Context, blob: Blob, name: string, options: ImageOptions) {
    const measured = await measure(blob, name);
    await reserveStill(context, blob, measured, 'png', { ...options, resize: { ...options.resize, mode: 'none' } });
    cache = undefined;
    const source = await decodeStill(blob, name);
    context.progress(0.3);
    const { makeIcons } = await import('./drawing');
    const files = await makeIcons(turn(source, options.rotate, options.flip), options.background);
    return { files, sourceWidth: source.width, sourceHeight: source.height, sourcePreview: viewable.includes(measured.format) ? undefined : await preview(source) };
  },

  async shrinkSvg(_: Context, svg: string): Promise<Blob> {
    const { shrinkSvg } = await import('./drawing');
    return toBlob(new TextEncoder().encode(await shrinkSvg(svg)), 'svg');
  },

  async animation(context: Context, blob: Blob, name: string, key: string, options: AnimationOptions) {
    const measured = await measure(blob, name);
    await reserveAnimation(context, measured, 4, options, blob.size * 2);
    if (animationCache?.key !== key) {
      animationCache?.frames.free();
      animationCache = undefined;
      const { format } = measured;
      const frames = await animationFrom(blob, format).catch((error) => {
        throw new CodedError('decode', String(error));
      });
      animationCache = { key, frames, format };
    }
    const result = await animate(context, animationCache.frames, options, false);
    // The original is better than a larger copy with the same frames.
    const { frames, format } = animationCache;
    const untouched =
      format === options.format && result.sourceWidth === result.width && result.sourceHeight === result.height &&
      result.frames === frames.length && options.speed === 100 && !options.reverse && !options.loops;
    if (untouched && result.blob.size >= blob.size) return { ...result, blob: blob.slice(0, blob.size, result.blob.type), quality: undefined };
    return result;
  },

  async imagesToAnimation(context: Context, blobs: { blob: Blob; name: string }[], delay: number, options: AnimationOptions) {
    return animate(context, await blobsAsFrames(context, blobs, delay, options), options);
  },

  async rawToAnimation(context: Context, raw: Blob, width: number, height: number, fps: number, options: AnimationOptions) {
    const frames = rawFrames(raw, width, height, fps);
    await reserveAnimation(context, { width, height, frames: frames.length }, 0, options);
    return animate(context, frames, options);
  },

  async videoToAnimation(context: Context, blob: Blob, range: { start: number; end: number; fps: number }, options: AnimationOptions) {
    const { videoFrames } = await import('./video-frames');
    return animate(context, await videoFrames(context, blob, range, options), { ...options, resize: { ...options.resize, mode: 'none' } });
  },
});

export type ImageWorker = typeof handlers;
