import { expect, test } from '@playwright/test';
import { parseGoogle } from '../src/lib/google';
import { expectedFor, parseChecksums } from '../src/lib/checksums';
import { Budget, type Holder } from '../src/lib/memory';
import { parsePages } from '../src/lib/page-ranges';
import { parseSubtitles, writeSubtitles } from '../src/lib/subtitles';
import { searchQuality } from '../src/lib/target';

const md5 = 'd41d8cd98f00b204e9800998ecf8427e';
const sha256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

test('reads every checksum notation', () => {
  expect(parseChecksums(md5)).toEqual([{ value: md5, algorithms: ['md5'], file: undefined }]);
  expect(parseChecksums(`${sha256} *a b.iso`)[0]).toMatchObject({ value: sha256, file: 'a b.iso' });
  expect(parseChecksums(`SHA256 (a.iso) = ${sha256}`)).toEqual([{ value: sha256, algorithms: ['sha256'], file: 'a.iso' }]);
  expect(parseChecksums('sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=')).toEqual([{ value: sha256, algorithms: ['sha256'], file: undefined }]);
  expect(parseChecksums('; comment\na.zip 0123ABCD')).toEqual([{ value: '0123abcd', algorithms: ['crc32'], file: 'a.zip' }]);
  expect(parseChecksums('not a checksum')).toEqual([]);
});

test('matches list entries to files', () => {
  const list = parseChecksums(`${md5}  dir/a.zip\n${sha256}  b.zip`);
  expect(expectedFor(list, 'a.zip')).toEqual([list[0]]);
  expect(expectedFor(list, 'c.zip')).toEqual([]);
});

test('reads page ranges', () => {
  expect(parsePages('1-3, 5', 5)).toEqual([0, 1, 2, 4]);
  expect(parsePages('4-', 5)).toEqual([3, 4]);
  expect(parsePages('6', 5)).toBeUndefined();
  expect(parsePages('3-1', 5)).toBeUndefined();
});

test('keeps jobs within the memory of a phone', async () => {
  const evicted: Holder[] = [];
  const holder = (): Holder => {
    const made: Holder = { held: 0, busy: true, evict: () => evicted.push(made) };
    return made;
  };
  const budget = new Budget(100, true);
  const [first, second] = [holder(), holder()];
  expect(await budget.take(first, 101, 'a')).toBe('denied');
  expect(await budget.take(first, 70, 'a')).toBe('granted');

  // The second waits until the first is idle, whose memory is then freed.
  const waiting = budget.take(second, 60, 'a');
  budget.settle();
  expect(evicted).toEqual([]);
  first.busy = false;
  budget.settle();
  expect(await waiting).toBe('granted');
  expect(evicted).toEqual([first]);

  // Memory is reused for the same kind of job only.
  expect(await budget.take(second, 80, 'a')).toBe('granted');
  expect(await budget.take(second, 30, 'b')).toBe('restart');
  budget.drop(second);
  expect(await budget.take(second, 30, 'b')).toBe('granted');

  // Computers do not close tabs, so big jobs only have to run alone there.
  expect(await new Budget(100, false).take(holder(), 500, 'a')).toBe('granted');
});

test('finds the best quality that fits a size', async () => {
  const size = (quality: number) => Math.round(1000 * Math.exp(quality * (quality > 80 ? 0.05 : 0.03)));
  for (const lanes of [1, 4]) {
    for (const wanted of [40, 57, 81, 94, 95]) {
      let rounds = 0;
      const encode = async (qualities: number[]) => {
        rounds++;
        return qualities.map((quality) => ({ size: size(quality), value: quality }));
      };
      // Just under the next step, so only one quality is right.
      const { fits } = await searchQuality(encode, size(wanted + 1) - 1, 40, 95, lanes);
      expect(size(fits!.quality)).toBeGreaterThanOrEqual((size(wanted + 1) - 1) * 0.95);
      expect(size(fits!.quality)).toBeLessThan(size(wanted + 1));
      expect(rounds).toBeLessThan(9);
    }
    const { fits, smallest } = await searchQuality(async (q) => q.map((quality) => ({ size: size(quality), value: 0 })), 10, 40, 95, lanes);
    expect(fits).toBeUndefined();
    expect(smallest.quality).toBe(40);
  }
});

test('understands links to Google files', () => {
  const id = '1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms';
  expect(parseGoogle(`https://docs.google.com/spreadsheets/u/0/d/${id}/edit#gid=0`)).toMatchObject({ tool: 'sheets', extension: 'xlsx' });
  expect(parseGoogle(`https://docs.google.com/document/d/${id}`)?.url).toBe(`https://docs.google.com/document/d/${id}/export?format=docx`);
  expect(parseGoogle('https://example.com/document/d/123')).toBeUndefined();
});

test('keeps subtitles through every format with times', () => {
  const cues = [
    { start: 1.5, end: 3.25, text: 'Hello <i>there</i>' },
    { start: 3661, end: 3662.4, text: 'Two\nlines, with commas' },
  ];
  for (const format of ['srt', 'vtt', 'ass'] as const) expect(parseSubtitles(writeSubtitles(cues, format))).toEqual(cues);
  expect(parseSubtitles('[00:01.50]One\n[00:03.00]Two')).toEqual([
    { start: 1.5, end: 3, text: 'One' },
    { start: 3, end: 8, text: 'Two' },
  ]);
});
