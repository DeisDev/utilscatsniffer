/** Files too big for memory, kept in the browser's private storage until the page is closed. */
const folder = 'scratch';
const session = Math.random().toString(36).slice(2);

let ready: Promise<FileSystemDirectoryHandle | undefined> | undefined;

/** Pages hold a lock with the name of their folder, so folders without one are left over. */
async function open(): Promise<FileSystemDirectoryHandle | undefined> {
  if (typeof FileSystemFileHandle === 'undefined' || !('createWritable' in FileSystemFileHandle.prototype) || !navigator.locks) return undefined;
  try {
    const root = await (await navigator.storage.getDirectory()).getDirectoryHandle(folder, { create: true });
    await new Promise<void>((resolve) => {
      void navigator.locks.request(`${folder}-${session}`, () => {
        resolve();
        return new Promise(() => {});
      });
    });
    for await (const name of (root as unknown as { keys(): AsyncIterable<string> }).keys()) {
      if (name === session) continue;
      void navigator.locks.request(`${folder}-${name}`, { ifAvailable: true }, async (lock) => {
        if (lock) await root.removeEntry(name, { recursive: true });
      });
    }
    return await root.getDirectoryHandle(session, { create: true });
  } catch {
    // Private windows can refuse storage. Results then stay in memory.
    return undefined;
  }
}

export interface Scratch {
  writable: FileSystemWritableFileStream;
  file(): Promise<File>;
  remove(): Promise<void>;
}

/** A file on disk, or nothing when the browser has no room for `bytes`. */
export async function scratch(bytes: number): Promise<Scratch | undefined> {
  const { quota = 0, usage = 0 } = (await navigator.storage?.estimate?.().catch(() => undefined)) ?? {};
  if (quota - usage < bytes * 2) return undefined;
  const directory = await (ready ??= open());
  if (!directory) return undefined;
  const name = Math.random().toString(36).slice(2);
  const handle = await directory.getFileHandle(name, { create: true });
  return {
    writable: await handle.createWritable(),
    file: () => handle.getFile(),
    remove: () => directory.removeEntry(name),
  };
}
