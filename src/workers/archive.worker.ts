import { CodedError, serve, type Context } from '../lib/rpc';
import initArchive, { ArchiveWriter, RarReader, SevenZipReader } from '../wasm/archive/archive.js';
import wasmUrl from '../wasm/archive/archive_bg.wasm?url';

export interface ArchiveOptions {
  format: 'zip' | '7z' | 'tar.gz' | 'tar.xz' | 'tar';
  level: number;
  password: string;
}

let ready: Promise<unknown> | undefined;
const load = () => (ready ??= initArchive({ module_or_path: wasmUrl }));
const reader = new FileReaderSync();

let opened: { file: File; password: string; archive: SevenZipReader | RarReader } | undefined;

/** Keeps the archive open, because files are usually taken from it one by one. */
async function unlock(file: File, password: string): Promise<SevenZipReader | RarReader> {
  await load();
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

const handlers = serve({
  async create(context: Context, files: { path: string; file: File }[], options: ArchiveOptions): Promise<Blob> {
    await load();
    const parts: BlobPart[] = [];
    const total = files.reduce((sum, { file }) => sum + file.size, 0) || 1;
    let before = 0;
    const writer = new ArchiveWriter(options.format, options.level, options.password, (bytes: Uint8Array<ArrayBuffer>) => parts.push(bytes));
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
    return new Blob(parts, { type: 'application/octet-stream' });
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
    let parts: BlobPart[] = [];
    try {
      const archive = await unlock(file, password);
      const total = archive.sizes().reduce((sum, size) => sum + size, 0) || 1;
      let done = 0;
      archive.extract(path, (name: string, bytes?: Uint8Array<ArrayBuffer>) => {
        if (bytes) {
          parts.push(bytes);
          context.progress((done += bytes.length) / total);
        } else {
          files.push({ path: name, blob: new Blob(parts) });
          parts = [];
        }
      });
    } catch (error) {
      throw coded(error);
    }
    return files;
  },
});

export type ArchiveWorker = typeof handlers;
