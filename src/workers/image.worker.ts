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
import { animate, animationFrom, blobsAsFrames, rawFrames, type Frames } from './animate';
import { bytesOf, decodeStill, loadRust, pixels, type Pixels } from './decode';
import { encodeStill, optimizePng } from './encode';
import { measure, reserveAnimation, reserveStill, showsJxl } from './measure';

/** The last source stays decoded, because changing settings re-encodes it. */
let cache: { key: string; image: Pixels } | undefined;
let animationCache: { key: string; frames: Frames; format: string } | undefined;

const toBlob = (bytes: Uint8Array, format: string) =>
  new Blob([bytes as Uint8Array<ArrayBuffer>], { type: imageMime(format) });

async function convert(context: Context, blob: Blob, name: string, key: string, options: ImageOptions): Promise<ImageResult> {
  const measured = await measure(blob, name);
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

  await reserveStill(context, blob, measured, format, options);
  if (cache?.key !== key) {
    // Lets go of the last picture before the next one is decoded.
    cache = undefined;
    cache = { key, image: await decodeStill(blob, name) };
  }
  const source = cache.image;
  context.progress(0.3);
  const turned = turn(source, options.rotate, options.flip);
  const [width, height] = outputSize(turned.width, turned.height, options.resize);
  const same = format === sourceFormat && frames === 1;
  let exif: Uint8Array | undefined;
  if (exifFormats.includes(sourceFormat) && (same || (options.keepExif && exifFormats.includes(format)))) {
    exif = (await loadRust()).exif(new Uint8Array(await blob.arrayBuffer()));
  }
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

  let bytes: Uint8Array;
  let quality: number | undefined;
  let final = { width, height };
  if (sizeMode) {
    let tries = 0;
    const encode = async (q: number, scale: number) => {
      const image = await at(scale);
      // PNG has no quality, so the scale becomes a number of colors.
      const settings = format === 'png' ? { ...options, colors: Math.max(2, Math.round(256 * (q / 100) ** 2)) } : { ...options, quality: q };
      const value = await encodeStill(image, format, settings);
      context.progress(0.3 + 0.7 * (1 - 0.75 ** ++tries));
      return { size: value.length, value: { bytes: value, width: image.width, height: image.height } };
    };
    const lossless = format === 'png' ? await encodeStill(await at(1), format, { ...options, lossless: true }) : undefined;
    if (lossless && lossless.length <= targetBytes) {
      bytes = lossless;
    } else {
      const high = format === 'png' ? 100 : 95;
      const best = await fitSize(encode, targetBytes, { low: format === 'png' ? 35 : 40, high, mayShrink: options.mayShrink });
      ({ bytes, ...final } = best.value);
      quality = format === 'png' ? undefined : best.quality;
    }
  } else if (format === 'png' && sourceFormat === 'png' && options.lossless && turned === source && width === source.width && height === source.height && frames === 1) {
    // Optimizing the file itself keeps 16-bit color and profiles.
    bytes = await optimizePng(new Uint8Array(await blob.arrayBuffer()), options.effort);
  } else {
    bytes = await encodeStill(await at(1), format, options);
  }

  if (kept) bytes = (await loadRust()).with_exif(bytes, format, kept);

  // The original is better than a larger copy, unless it has details that should go.
  const untouched = same && turned === source && width === source.width && height === source.height && (options.keepExif || !exif);
  if (untouched && bytes.length >= blob.size && (!sizeMode || blob.size <= options.target * 1e6)) {
    bytes = new Uint8Array(await blob.arrayBuffer());
    final = { width, height };
    quality = undefined;
  }
  const fits = !sizeMode || bytes.length <= options.target * 1e6;

  const result: ImageResult = {
    blob: toBlob(bytes, format),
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
  for (let y = 0, i = 0; y < out.height; y++) {
    for (let x = 0; x < out.width; x++, i++) {
      const u = flip ? out.width - 1 - x : x;
      const [sx, sy] =
        rotate === 90 ? [y, height - 1 - u] : rotate === 180 ? [width - 1 - u, height - 1 - y] : rotate === 270 ? [width - 1 - y, u] : [u, y];
      to[i] = from[sy * width + sx]!;
    }
  }
  return out;
}

const handlers = serve({
  convert,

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
