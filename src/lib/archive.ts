import type { ArchiveOptions, ArchiveWorker } from '../workers/archive.worker';
import { extension } from './files';
import { CodedError, Pool, type CallOptions } from './rpc';

const pool = new Pool<ArchiveWorker>(
  () => new Worker(new URL('../workers/archive.worker.ts', import.meta.url), { type: 'module' }),
);

export const createArchive = (files: { path: string; file: File }[], options: ArchiveOptions, call: CallOptions) =>
  pool.call('create', [files, options], call);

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
  const is7z = String.fromCharCode(...head) === '7z\xbc\xaf';
  const archive = is7z ? await open7z(file, password) : await openOther(file, password);
  // Most formats list their contents even with a wrong password, so try the smallest file.
  const probe = password && archive.entries.filter((entry) => entry.size > 0).sort((a, b) => a.size - b.size)[0];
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

async function open7z(file: File, password: string): Promise<OpenArchive> {
  return {
    entries: await pool.call('list7z', [file, password]),
    async extract(path) {
      const [found] = await pool.call('extract7z', [file, password, path]);
      if (!found) throw new CodedError('archive');
      return found.blob;
    },
    extractAll: (onProgress) => pool.call('extract7z', [file, password], { onProgress }),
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
    else if (await archive.hasEncryptedData()) throw new CodedError(extension(file.name) === 'rar' ? 'lockedRar' : 'password');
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
        const all: Unpacked[] = [];
        for (const path of files.keys()) {
          all.push({ path, blob: await extract(path) });
          onProgress(all.length / files.size);
        }
        return all;
      },
      close: () => void archive.close(),
    };
  } catch (error) {
    void archive.close();
    throw error instanceof CodedError ? error : fail(error);
  }
}
