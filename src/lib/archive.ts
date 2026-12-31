import type { ArchiveOptions, ArchiveWorker } from '../workers/archive.worker';
import { unique, type NamedBlob } from './files';
import { CodedError, Pool, type CallOptions } from './rpc';

const pool = new Pool<ArchiveWorker>(
  () => new Worker(new URL('../workers/archive.worker.ts', import.meta.url), { type: 'module' }),
);

export const createArchive = (files: { path: string; file: File }[], options: ArchiveOptions, call: CallOptions) =>
  pool.call('create', [files, options], call);

/** Joins finished files into a ZIP without compressing them again. */
export function zip(files: NamedBlob[]): Promise<Blob> {
  const used = new Set<string>();
  const entries = files.map(({ name, blob }) => ({ path: unique(name, used), file: new File([blob], name) }));
  return createArchive(entries, { format: 'zip', level: 0, password: '' }, {});
}

export interface Unpacked {
  path: string;
  blob: Blob;
}

export interface OpenArchive {
  entries: { path: string; size: number }[];
  extract(path: string): Promise<Blob>;
  extractAll(onProgress: (value: number) => void): Promise<Unpacked[]>;
  close(): void;
}

/** Lists an archive. Throws `password` or `wrongPassword` when it is locked. */
export async function openArchive(file: File, password: string): Promise<OpenArchive> {
  const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  const signature = String.fromCharCode(...head);
  const open = signature === '7z\xbc\xaf' || signature === 'Rar!' ? openOurs : openOther;
  const archive = await open(file, password);
  // Most formats list their contents even with a wrong password, so try the smallest file.
  const probe = password && (archive.entries.filter((entry) => entry.size > 0).sort((a, b) => a.size - b.size)[0] ?? archive.entries[0]);
  if (probe) {
    try {
      await archive.extract(probe.path);
    } catch (error) {
      archive.close();
      throw error;
    }
  }
  return archive;
}

/** libarchive cannot decrypt 7z and RAR, so our own module reads those. */
async function openOurs(file: File, password: string): Promise<OpenArchive> {
  return {
    entries: await pool.call('list', [file, password]),
    async extract(path) {
      const [found] = await pool.call('extract', [file, password, path]);
      if (!found) throw new CodedError('archive');
      return found.blob;
    },
    extractAll: (onProgress) => pool.call('extract', [file, password], { onProgress }),
    close() {},
  };
}

async function openOther(file: File, password: string): Promise<OpenArchive> {
  const [{ Archive }, { default: ArchiveReaderWorker }] = await Promise.all([
    import('libarchive.js'),
    import('libarchive.js/dist/worker-bundle.js?worker'),
  ]);
  Archive.init({ getWorker: () => new ArchiveReaderWorker() });
  const archive = await Archive.open(file);
  const fail = (error: unknown) => new CodedError(password ? 'wrongPassword' : 'archive', String(error));
  try {
    if (password) await archive.usePassword(password);
    else if (await archive.hasEncryptedData()) throw new CodedError('password');
    const list: { file: { name: string; size: number; extract(): Promise<File> }; path: string }[] = await archive.getFilesArray();
    if (!list.length) throw new CodedError('archive');
    const files = new Map(list.map(({ file: entry, path }) => [path + entry.name, entry]));
    const extract = (path: string) =>
      files.get(path)!.extract().catch((error: unknown) => {
        throw fail(error);
      });
    return {
      entries: [...files].map(([path, { size }]) => ({ path, size })),
      extract,
      async extractAll(onProgress) {
        // One pass through the archive, because taking files one by one starts over for each.
        // It ends the worker, so the open archive cannot be used for it.
        onProgress(0);
        const whole = await Archive.open(file);
        try {
          if (password) await whole.usePassword(password);
          await whole.extractFiles();
          const all: { file: File; path: string }[] = await whole.getFilesArray();
          return all.map(({ file: blob, path }) => ({ path: path + blob.name, blob }));
        } catch (error) {
          throw fail(error);
        } finally {
          void whole.close();
        }
      },
      close: () => void archive.close(),
    };
  } catch (error) {
    void archive.close();
    throw error instanceof CodedError ? error : fail(error);
  }
}
