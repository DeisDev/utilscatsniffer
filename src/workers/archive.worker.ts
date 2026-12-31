import { CodedError, serve, type Context } from '../lib/rpc';
import type { RarReader, SevenZipReader } from '../wasm/archive/archive.js';
import { loadArchive, type Packed } from './archive-wasm';
import { gzipFile, sevenZipFile, tarFile, zipFile, type Entry } from './containers';
import { runWhile } from './crew';
import { Parts } from './parts';
import { window } from './strips';

export interface ArchiveOptions {
  format: 'zip' | '7z' | 'tar.gz' | 'tar.xz' | 'tar';
  /** 0 stores ZIP entries without compressing them. */
  level: number;
  password: string;
}

const reader = new FileReaderSync();

let opened: { file: File; password: string; archive: SevenZipReader | RarReader } | undefined;

/** Keeps the archive open, because files are usually taken from it one by one. */
async function unlock(file: File, password: string): Promise<SevenZipReader | RarReader> {
  const { RarReader, SevenZipReader } = await loadArchive();
  if (opened?.file.name !== file.name || opened.file.size !== file.size || opened.file.lastModified !== file.lastModified || opened.password !== password) {
    opened?.archive.free();
    opened = undefined;
    const read = (from: number, to: number) => new Uint8Array(reader.readAsArrayBuffer(file.slice(from, to)));
    const Reader = String.fromCharCode(...read(0, 4)) === 'Rar!' ? RarReader : SevenZipReader;
    opened = { file, password, archive: new Reader(read, file.size, password) };
  }
  return opened.archive;
}

/** The Rust module reports error codes as messages. */
const coded = (error: unknown) => (error instanceof Error && /^(password|wrongPassword|volume|memory|archive)$/.test(error.message) ? new CodedError(error.message) : error);

type Method = 'deflate' | 'lzma2' | 'xz';

/** Dictionary sizes of the LZMA levels. */
const dictionaries: Record<number, number> = { 1: 1 << 20, 6: 8 << 20, 9: 64 << 20 };

/**
 * Asks for the memory to look back over the whole file, or as far as the level
 * goes. A smaller dictionary compresses a bit less, but still works on phones.
 */
async function reserveDictionary(context: Context, level: number, total: number, cost: (dictionary: number) => number, kind: string): Promise<number> {
  const most = dictionaries[level] ?? 64 << 20;
  let dictionary = 64 << 10;
  while (dictionary < Math.min(total, most)) dictionary *= 2;
  for (; ; dictionary /= 2) {
    try {
      await context.reserve(cost(dictionary), kind);
      return dictionary;
    } catch (error) {
      if (dictionary <= 1 << 20) throw error;
    }
  }
}

/** Splits files into blocks and compresses those side by side. */
async function pack(context: Context, files: Blob[], method: Method, level: number, mayStore = false) {
  const total = files.reduce((sum, file) => sum + file.size, 0) || 1;
  // LZMA matches never reach back over the start of a block, so bigger ones compress better.
  const share = Math.ceil(total / context.threads);
  const sizeFor = (dictionary: number) => (method === 'deflate' ? 2 << 20 : Math.min(64 << 20, Math.max(4 << 20, dictionary, Math.min(dictionary * 2, share))));
  // LZMA needs eleven times its dictionary.
  const each = (dictionary: number) => sizeFor(dictionary) * 2 + dictionary * 11;
  const room = ((navigator as { deviceMemory?: number }).deviceMemory ?? 4) * 0.25e9;
  const lanesFor = (dictionary: number) => Math.max(1, Math.min(context.threads, 12, Math.floor(room / each(dictionary)), Math.ceil(total / (1 << 20))));
  const cost = (dictionary: number) => 100e6 + each(dictionary) * lanesFor(dictionary);
  let dictionary = 0;
  if (method === 'deflate') await context.reserve(cost(0), method);
  else dictionary = await reserveDictionary(context, level, total, cost, method);
  const size = sizeFor(dictionary);

  const blocks: { file: number; size: number }[] = [];
  /** Files whose first block did not get smaller, such as videos. The rest of them is not tried. */
  const dense = new Set<number>();
  let file = 0;
  let from = 0;
  let packed = 0;
  const results = await runWhile(
    'packBlock',
    async () => {
      while (file < files.length && from >= files[file]!.size) {
        file++;
        from = 0;
      }
      if (file >= files.length) return undefined;
      const source = files[file]!;
      const history = method === 'deflate' ? Math.min(from, window) : 0;
      const block = source.slice(from - history, from + size);
      from += block.size - history;
      blocks.push({ file, size: block.size - history });
      return [block, method, dense.has(file) ? 0 : level, from >= source.size, history, dictionary];
    },
    {
      lanes: lanesFor(dictionary),
      onDone: (_, result: Packed, index) => {
        const block = blocks[index]!;
        if (mayStore && result.data && result.data.size > block.size * 0.98) dense.add(block.file);
        context.progress((packed += block.size) / total);
      },
    },
  );
  const { crc32_join } = await loadArchive();
  const made = files.map(() => ({ crc: 0, data: [] as Blob[], whole: true }));
  results.forEach(({ crc, data }, i) => {
    const { file, size } = blocks[i]!;
    const result = made[file]!;
    result.crc = crc32_join(result.crc, crc, size);
    if (data) result.data.push(data);
    else result.whole = false;
  });
  return made.map(({ crc, data, whole }, i) => ({ crc, data, dictionary, smaller: whole && data.reduce((sum, blob) => sum + blob.size, 0) < files[i]!.size }));
}

/** Encrypted archives are written in one go. */
async function lock(context: Context, files: Entry[], options: ArchiveOptions): Promise<Blob> {
  const { ArchiveWriter } = await loadArchive();
  const parts = new Parts();
  const total = files.reduce((sum, { file }) => sum + file.size, 0) || 1;
  let dictionary = 0;
  // A 7z file is written in memory.
  if (options.format === '7z') dictionary = await reserveDictionary(context, options.level, total, (size) => 100e6 + size * 11 + total * 1.5, 'lock');
  else await context.reserve(100e6, 'lock');
  let before = 0;
  const writer = new ArchiveWriter(options.format, options.level, dictionary, options.password, (bytes: Uint8Array) => parts.push(bytes));
  for (const { path, file } of files) {
    const d = new Date(file.lastModified);
    const date = [d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds()];
    writer.add(path, file.size, file.lastModified, new Uint16Array(date), (from: number, to: number) => {
      context.progress((before + from) / total);
      return new Uint8Array(reader.readAsArrayBuffer(file.slice(from, to)));
    });
    before += file.size;
  }
  writer.finish();
  return parts.finish('application/octet-stream');
}

const handlers = serve({
  async create(context: Context, files: Entry[], options: ArchiveOptions): Promise<Blob> {
    const { format, level } = options;
    if (options.password) return lock(context, files, options);
    if (format === 'zip') {
      const packed = await pack(context, files.map(({ file }) => file), 'deflate', level, true);
      return zipFile(files.map((entry, i) => ({ ...entry, crc: packed[i]!.crc, packed: packed[i]!.smaller ? new Blob(packed[i]!.data) : undefined })));
    }
    if (format === '7z') {
      const filled = files.filter(({ file }) => file.size).map(({ file }) => file);
      const whole = new Blob(filled);
      const [[stream], crcs] = [await pack(context, [whole], 'lzma2', level), await pack(context, filled, 'deflate', 0)];
      const { crc32 } = await loadArchive();
      return sevenZipFile(files, stream?.data ?? [], crcs.map(({ crc }) => crc), stream?.dictionary ?? 0, crc32);
    }
    const tar = tarFile(files);
    if (format === 'tar') return tar;
    const [made] = await pack(context, [tar], format === 'tar.gz' ? 'deflate' : 'xz', level);
    return format === 'tar.gz' ? gzipFile(made!.data, made!.crc, tar.size) : new Blob(made!.data, { type: 'application/x-xz' });
  },

  async list(_: Context, file: File, password: string): Promise<{ path: string; size: number }[]> {
    try {
      const archive = await unlock(file, password);
      const sizes = archive.sizes();
      return archive.paths().map((path, i) => ({ path, size: sizes[i]! }));
    } catch (error) {
      throw coded(error);
    }
  },

  /** Unpacks one path, or everything when there is none. */
  async extract(context: Context, file: File, password: string, path?: string): Promise<{ path: string; blob: Blob }[]> {
    const files: { path: string; blob: Blob }[] = [];
    let parts = new Parts();
    try {
      const archive = await unlock(file, password);
      const total = archive.sizes().reduce((sum, size) => sum + size, 0) || 1;
      let done = 0;
      archive.extract(path, (name: string, bytes?: Uint8Array) => {
        if (bytes) {
          parts.push(bytes);
          context.progress((done += bytes.length) / total);
        } else {
          files.push({ path: name, blob: parts.finish() });
          parts = new Parts();
        }
      });
    } catch (error) {
      throw coded(error);
    }
    return files;
  },
});

export type ArchiveWorker = typeof handlers;
