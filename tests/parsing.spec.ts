import { expect, test } from '@playwright/test';
import { expectedFor, parseChecksums } from '../src/lib/checksums';
import { parsePages } from '../src/lib/page-ranges';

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
