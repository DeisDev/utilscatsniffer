import en from '../locales/en.json';

/** To add a language, translate locales/en.json and add it here. */
const catalogs = { en } as const;
export const locale: keyof typeof catalogs = 'en';

type Plural = { one?: string; other: string };
type Keys<T, Prefix extends string = ''> = {
  [K in keyof T & string]: T[K] extends string | Plural ? `${Prefix}${K}` : Keys<T[K], `${Prefix}${K}.`>;
}[keyof T & string];
export type Key = Keys<typeof en>;

const plurals = new Intl.PluralRules(locale);
const numbers = new Intl.NumberFormat(locale);

/** Looks up a message and fills its {placeholders}. `count` picks the plural form. */
export function t(key: Key, values: Record<string, string | number> = {}): string {
  let node: unknown = catalogs[locale];
  for (const part of key.split('.')) node = (node as Record<string, unknown>)[part];
  if (typeof node === 'object') {
    const forms = node as Record<string, string>;
    node = forms[plurals.select(Number(values.count))] ?? forms.other;
  }
  return (node as string).replace(/\{(\w+)\}/g, (_, name: string) => {
    const value = values[name];
    return typeof value === 'number' ? numbers.format(value) : (value ?? '');
  });
}

export function has(key: string): key is Key {
  let node: unknown = catalogs[locale];
  for (const part of key.split('.')) node = (node as Record<string, unknown> | undefined)?.[part];
  return node !== undefined;
}

const units = ['byte', 'kilobyte', 'megabyte', 'gigabyte'];

export function formatBytes(bytes: number): string {
  const power = bytes < 1000 ? 0 : Math.min(3, Math.floor(Math.log10(bytes) / 3));
  const value = bytes / 1000 ** power;
  return new Intl.NumberFormat(locale, {
    style: 'unit',
    unit: units[power],
    unitDisplay: power === 0 ? 'long' : 'short',
    maximumFractionDigits: power === 0 || value >= 100 ? 0 : value >= 10 ? 1 : 2,
  }).format(value);
}

/** Change in size such as −62%. */
export function formatChange(before: number, after: number): string {
  const change = before ? after / before - 1 : 0;
  return new Intl.NumberFormat(locale, {
    style: 'percent',
    signDisplay: 'exceptZero',
    // Rounding must not claim −100%.
    maximumFractionDigits: change < -0.99 ? 1 : 0,
  }).format(change);
}

/** Joins names as alternatives: A, B, or C. */
export const formatOptions = (names: string[]) => new Intl.ListFormat(locale, { type: 'disjunction' }).format(names);

export function formatNumber(value: number, digits = 0): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: digits }).format(value);
}

/** 1:02:03 or 2:03.4 with `digits` decimals. */
export function formatTime(seconds: number, digits = 0): string {
  const scale = 10 ** digits;
  const total = Math.round(seconds * scale) / scale;
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = (total % 60).toFixed(digits).padStart(digits ? digits + 3 : 2, '0');
  return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${rest}` : `${minutes}:${rest}`;
}

/** Reads 1:02:03, 2:03.4 or plain seconds. */
export function parseTime(text: string): number | undefined {
  const parts = text.trim().replace(',', '.').split(':');
  if (!text.trim() || parts.length > 3 || parts.some((p) => !/^\d+(\.\d*)?$/.test(p))) return undefined;
  return parts.reduce((total, part) => total * 60 + Number(part), 0);
}
