export interface Attempt<T> {
  quality: number;
  size: number;
  value: T;
}

/**
 * Finds the highest quality from `low` to `high` whose result fits in `target`
 * bytes. Sizes grow roughly exponentially with quality, so each guess
 * interpolates between the logarithms of the sizes already seen.
 */
export async function searchQuality<T>(
  encode: (quality: number) => Promise<{ size: number; value: T }>,
  target: number,
  low: number,
  high: number,
): Promise<{ fits?: Attempt<T>; smallest: Attempt<T> }> {
  const attempt = async (quality: number): Promise<Attempt<T>> => ({ quality, ...(await encode(quality)) });
  const top = await attempt(high);
  if (top.size <= target) return { fits: top, smallest: top };

  let above = top;
  let below: Attempt<T> | undefined;
  let guess = Math.round(low + (high - low) * Math.min(0.8, Math.max(0.15, target / top.size)));
  for (let i = 0; i < 9; i++) {
    const floor = below?.quality ?? low - 1;
    if (above.quality - floor <= 1) break;
    const result = await attempt(Math.min(above.quality - 1, Math.max(floor + 1, guess)));
    if (result.size <= target) {
      below = result;
      if (result.size >= target * 0.96) break;
    } else {
      above = result;
    }
    if (below) {
      const share = Math.log(target / below.size) / Math.log(above.size / below.size);
      guess = Math.floor(below.quality + (above.quality - below.quality) * Math.min(0.9, share));
    } else {
      guess = i === 0 ? Math.round((low + above.quality) / 2) : low;
    }
  }
  return { fits: below, smallest: below ?? above };
}

/** Repeats the search at smaller sizes until something fits. */
export async function fitSize<T>(
  encode: (quality: number, scale: number) => Promise<{ size: number; value: T }>,
  target: number,
  { low, high, mayShrink }: { low: number; high: number; mayShrink: boolean },
): Promise<Attempt<T> & { scale: number; fits: boolean }> {
  let scale = 1;
  for (let round = 0; ; round++) {
    const floor = mayShrink ? low : 1;
    const { fits, smallest } = await searchQuality((q) => encode(q, scale), target, floor, high);
    if (fits) return { ...fits, scale, fits: true };
    if (!mayShrink || round >= 6 || scale < 0.02) return { ...smallest, scale, fits: false };
    scale *= Math.min(0.85, Math.sqrt(target / smallest.size) * 1.05);
  }
}
