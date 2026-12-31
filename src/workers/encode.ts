import type { ImageOptions } from '../lib/image-options';
import { bytesOf, loadFor, loadRust, type Pixels } from './decode';

export type Settings = Pick<ImageOptions, 'quality' | 'lossless' | 'effort' | 'colors' | 'dither' | 'background'>;

/** Encodes pixels that are already at their final size. Phones have more `lanes` than `threads`, as `Context` explains. */
export async function encodeStill(image: Pixels, format: string, options: Settings, threads = 1, lanes = threads): Promise<Uint8Array> {
  const { quality, lossless, effort } = options;
  const pick = <T>(fast: T, balanced: T, small: T) => ({ fast, balanced, small })[effort];
  switch (format) {
    case 'webp': {
      const { default: encode } = await import('@jsquash/webp/encode.js');
      const settings = lossless
        ? // Quality means effort for lossless WebP. At 100 it takes many times longer to save a percent or two.
          { lossless: 1, quality: pick(20, 30, 90), method: pick(1, 4, 6), exact: 0 }
        : { quality, method: pick(2, 4, 6), use_sharp_yuv: pick(0, 0, 1), alpha_quality: Math.max(quality, 80) };
      return new Uint8Array(await encode(image, settings));
    }
    case 'jpeg': {
      const { default: encode } = await import('@jsquash/jpeg/encode.js');
      return new Uint8Array(await encode(await flattened(image, options.background), {
        quality,
        trellis_multipass: effort === 'small',
        trellis_opt_zero: effort === 'small',
        // Quarter-resolution color shows on sharp edges at high quality.
        auto_subsample: false,
        chroma_subsample: quality >= 90 ? 1 : 2,
      }));
    }
    case 'avif': {
      const { default: encode } = await import('./avif');
      return encode(image, {
        quality: lossless ? 100 : quality,
        // 8 is hardly faster than 7 and makes files that are half as large again.
        speed: pick(9, 7, 5),
        subsample: lossless || quality >= 90 ? 3 : 1,
        enableSharpYUV: effort === 'small',
      }, threads);
    }
    case 'jxl': {
      const { encodeJxl } = await import('./jxl');
      return encodeJxl(image, options, threads);
    }
    case 'png': {
      if (lossless) return optimizePng(image, effort, threads, lanes);
      const rust = await loadRust();
      const { width, height } = image;
      const speed = pick(8, 5, 3);
      if (lanes > 1 && width * height > 2e6) {
        const reduced = await reduceColors(image, options, speed, lanes);
        return effort === 'small' ? optimizePng(reduced, effort, threads, lanes) : repack(reduced, pick(6, 10, 10), lanes);
      }
      const reduced = rust.quantize_png(bytesOf(image), width, height, options.colors, options.dither, speed);
      return optimizePng(reduced, effort, threads, lanes);
    }
    case 'gif': {
      const rust = await loadRust();
      const { width, height } = image;
      const builder = new rust.GifBuilder(width, height, 0);
      try {
        builder.add(bytesOf(image), 100);
        const made = rust.gif_remap(builder.frame(0), width, height, builder.palette(options.colors), options.colors, options.dither);
        builder.set_indices(0, made.palette, made.into_indices());
        builder.plan(0);
        return builder.finish([rust.gif_pack(builder.piece_pixels(0), builder.piece_palette(0), 0)]);
      } finally {
        builder.free();
      }
    }
    default: {
      const rust = await loadFor(format);
      return rust.encode(bytesOf(image), image.width, image.height, format);
    }
  }
}

/** Finds the colors once and then draws strips of the picture side by side. */
async function reduceColors(image: Pixels, { colors, dither }: Settings, speed: number, lanes: number): Promise<Uint8Array> {
  const [rust, { runAll }] = await Promise.all([loadRust(), import('./crew')]);
  const { width, height } = image;
  const data = bytesOf(image);
  const palette = rust.png_palette(data, width, height, colors, speed);
  // Each pixel takes a lot more memory while it is drawn, so strips are never big.
  const rows = Math.ceil(Math.min(height / Math.min(8, lanes), 1e6 / width));
  const strips = await runAll('remapStrip', Math.ceil(height / rows), (i) => {
    const lead = Math.min(8, i * rows);
    const from = i * rows - lead;
    const to = Math.min(height, (i + 1) * rows);
    return [data.slice(from * width * 4, to * width * 4), width, to - from, lead, palette.slice(), dither];
  }, { lanes, give: true });
  const indices = new Uint8Array(width * height);
  strips.forEach((strip, i) => indices.set(strip, i * rows * width));
  return rust.png_join(indices, width, height, palette);
}

async function repack(png: Uint8Array, level: number, lanes: number): Promise<Uint8Array> {
  const [{ repackPng }, { runAll }] = await Promise.all([import('./strips'), import('./crew')]);
  return repackPng(png, level, (count, argsFor) => runAll('compressStrip', count, argsFor, { lanes: Math.min(8, lanes), give: true }));
}

export async function optimizePng(source: Uint8Array | Pixels, effort: ImageOptions['effort'], threads = 1, lanes = threads): Promise<Uint8Array> {
  const { default: optimise } = await import('./oxipng');
  // Higher levels take several times longer on big pictures and save only a few percent.
  const big = (source instanceof Uint8Array ? source.length * 2 : source.width * source.height) > 2e6;
  // The last step of a higher level runs on one core, so it is done here on all of them.
  if (big && lanes > 1 && effort === 'balanced') return repack(await optimise(source, 0, threads), 10, lanes);
  return optimise(source, { fast: big ? 0 : 1, balanced: big ? 1 : 2, small: big ? 3 : 4 }[effort], threads);
}

async function flattened(image: Pixels, background: string): Promise<Pixels> {
  const { data } = image;
  let at = 3;
  while (at < data.length && data[at] === 255) at += 4;
  if (at >= data.length) return image;
  const rust = await loadRust();
  const copy = new ImageData(new Uint8ClampedArray(data), image.width, image.height);
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(background.slice(at, at + 2), 16));
  rust.flatten(bytesOf(copy), r!, g!, b!);
  return copy;
}
