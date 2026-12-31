export interface Attempt<T> {
  quality: number;
  size: number;
  value: T;
}

type Encode<T> = (qualities: number[]) => Promise<{ size: number; value: T }[]>;

/** Sizes expected at some qualities, ordered by quality. */
type Forecast = { quality: number; size: number }[];

/** The logarithm of the size expected at a quality. */
function expected(forecast: Forecast | undefined, quality: number): number {
  // Without a forecast this is the usual growth with each step of quality.
  if (!forecast || forecast.length < 2) return quality * 0.035;
  const next = Math.min(forecast.length - 1, Math.max(1, forecast.findIndex((point) => point.quality >= quality)));
  const [a, b] = [forecast[next - 1]!, forecast[next]!];
  const slope = Math.max(0.005, Math.log(b.size / a.size) / (b.quality - a.quality));
  return Math.log(a.size) + slope * (quality - a.quality);
}

/** Up to `count` different qualities from `from` to `to`, evenly spread. */
function spread(from: number, to: number, count: number): number[] {
  if (to - from < count) return Array.from({ length: to - from + 1 }, (_, i) => from + i);
  if (count === 1) return [Math.round((from + to) / 2)];
  return [...new Set(Array.from({ length: count }, (_, i) => Math.round(from + ((to - from) * i) / (count - 1))))];
}

/**
 * Finds the highest quality from `low` to `high` whose result fits in `target`
 * bytes. Sizes grow roughly exponentially with quality, so each guess
 * interpolates between the logarithms of the sizes already seen. `lanes` is how
 * many qualities are tried at the same time. A `forecast` in the same units
 * makes the first guess a good one.
 */
export async function searchQuality<T>(
  encode: Encode<T>,
  target: number,
  low: number,
  high: number,
  lanes = 1,
  forecast?: Forecast,
): Promise<{ fits?: Attempt<T>; smallest: Attempt<T>; seen: Forecast }> {
  const seen: Forecast = [];
  /** The highest quality expected to fit, judged by a result that is known. */
  const reach = (from: { quality: number; size: number }) => {
    const wanted = Math.log(target / from.size) + expected(forecast, from.quality);
    let quality = high;
    while (quality > low && expected(forecast, quality) > wanted) quality--;
    return quality;
  };
  let above: Attempt<T> | undefined;
  let below: Attempt<T> | undefined;
  let next: number[];
  if (forecast?.length) {
    const guess = reach(forecast[0]!);
    next = lanes === 1 ? [guess] : spread(Math.max(low, guess - 2), Math.min(high, guess + 2), Math.min(lanes, 5));
  } else {
    next = lanes === 1 ? [Math.round(low + (high - low) * 0.7)] : spread(low, high, lanes);
  }
  for (let round = 0; round < 9; round++) {
    const made = await encode(next);
    for (const [i, quality] of next.entries()) {
      const attempt = { quality, ...made[i]! };
      seen.push({ quality, size: attempt.size });
      if (attempt.size <= target) {
        if (!below || quality > below.quality) below = attempt;
      } else if (!above || quality < above.quality) {
        above = attempt;
      }
    }
    const floor = below ? below.quality + 1 : low;
    const ceiling = above ? above.quality - 1 : high;
    if (floor > ceiling || (below && below.size >= target * 0.96)) break;
    let guess: number;
    if (below && above && below.quality < above.quality) {
      // Sizes can jump, for example where color detail is added. Halving the range ends those searches.
      const share = round > 2 ? 0.5 : Math.log(target / below.size) / Math.log(above.size / below.size);
      guess = below.quality + (above.quality - below.quality) * Math.min(0.9, share);
    } else {
      guess = reach((below ?? above)!);
    }
    const middle = Math.min(ceiling, Math.max(floor, Math.floor(guess)));
    if (ceiling - floor < lanes) {
      next = spread(floor, ceiling, lanes);
    } else {
      // Without a limit on one side the guess is rough, so the other lanes look further away.
      const around = (below && above) || forecast ? Math.ceil(lanes / 2) : lanes * 3;
      next = lanes === 1 ? [middle] : spread(Math.max(floor, middle - around), Math.min(ceiling, middle + around), lanes);
    }
  }
  seen.sort((a, b) => a.quality - b.quality);
  return { fits: below, smallest: (below ?? above)!, seen };
}

/**
 * Repeats the search at smaller sizes until something fits. `rehearse` is a
 * cheap stand-in for `encode` that returns the sizes to expect, for `trials`
 * qualities at a time.
 */
export async function fitSize<T>(
  encode: (qualities: number[], scale: number) => Promise<{ size: number; value: T }[]>,
  target: number,
  { low, high, mayShrink, lanes, trials = lanes, rehearse }: { low: number; high: number; mayShrink: boolean; lanes?: number; trials?: number; rehearse?: (qualities: number[], scale: number) => Promise<number[]> },
): Promise<Attempt<T> & { scale: number; fits: boolean }> {
  let scale = 1;
  for (let round = 0; ; round++) {
    const floor = mayShrink ? low : 1;
    let forecast: Forecast | undefined;
    if (rehearse) {
      const trial = await searchQuality(async (q) => (await rehearse(q, scale)).map((size) => ({ size, value: undefined })), target, floor, high, trials);
      // A size that is far out of reach needs no full attempt.
      if (!trial.fits && mayShrink && round < 6 && trial.smallest.size > target * 1.3) {
        scale *= Math.min(0.85, Math.sqrt(target / trial.smallest.size) * 1.05);
        continue;
      }
      forecast = trial.seen;
    }
    const { fits, smallest } = await searchQuality((q) => encode(q, scale), target, floor, high, lanes, forecast);
    if (fits) return { ...fits, scale, fits: true };
    if (!mayShrink || round >= 6 || scale < 0.02) return { ...smallest, scale, fits: false };
    scale *= Math.min(0.85, Math.sqrt(target / smallest.size) * 1.05);
  }
}

/** Tries qualities one after the other, for encoders that cannot share the work. */
export const inTurn =
  <T>(encode: (quality: number, scale: number) => Promise<T>) =>
  async (qualities: number[], scale: number): Promise<T[]> => {
    const made: T[] = [];
    for (const quality of qualities) made.push(await encode(quality, scale));
    return made;
  };
