import type { ImageOptions } from '../lib/image-options';
import { bytesOf, loadRust, type Pixels } from './decode';

type Settings = Pick<ImageOptions, 'quality' | 'lossless' | 'effort' | 'colors' | 'dither' | 'background'>;

/** Encodes pixels that are already at their final size. */
export async function encodeStill(image: Pixels, format: string, options: Settings): Promise<Uint8Array> {
  const { quality, lossless, effort } = options;
  const pick = <T>(fast: T, balanced: T, small: T) => ({ fast, balanced, small })[effort];
  switch (format) {
    case 'webp': {
      const { default: encode } = await import('@jsquash/webp/encode.js');
      const settings = lossless
        ? // Quality means effort for lossless WebP.
          { lossless: 1, quality: pick(30, 75, 100), method: pick(2, 4, 6), exact: 0 }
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
        speed: pick(10, 8, 5),
        subsample: lossless || quality >= 90 ? 3 : 1,
        enableSharpYUV: effort === 'small',
      });
    }
    case 'jxl': {
      const { default: encode } = await import('@jsquash/jxl/encode.js');
      return new Uint8Array(await encode(image, { quality, lossless, effort: pick(3, 5, 7) }));
    }
    case 'png': {
      const rust = await loadRust();
      const { width, height } = image;
      const png = lossless
        ? rust.encode(bytesOf(image), width, height, 'png')
        : rust.quantize_png(bytesOf(image), width, height, options.colors, options.dither);
      return optimizePng(png, effort);
    }
    case 'gif': {
      const rust = await loadRust();
      const builder = new rust.GifBuilder(image.width, image.height, 0);
      try {
        builder.add(bytesOf(image), 100);
        return builder.encode(options.colors, options.dither, 0, false, () => {});
      } finally {
        builder.free();
      }
    }
    default: {
      const rust = await loadRust();
      return rust.encode(bytesOf(image), image.width, image.height, format);
    }
  }
}

export async function optimizePng(png: Uint8Array, effort: ImageOptions['effort']): Promise<Uint8Array> {
  const { default: optimise } = await import('./oxipng');
  return optimise(png, { fast: 1, balanced: 2, small: 4 }[effort]);
}

async function flattened(image: Pixels, background: string): Promise<Pixels> {
  let opaque = true;
  for (let i = 3; i < image.data.length && opaque; i += 4) opaque = image.data[i] === 255;
  if (opaque) return image;
  const rust = await loadRust();
  const copy = new ImageData(new Uint8ClampedArray(image.data), image.width, image.height);
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(background.slice(at, at + 2), 16));
  rust.flatten(bytesOf(copy), r!, g!, b!);
  return copy;
}
