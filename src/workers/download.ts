import { CodedError } from '../lib/rpc';
import { dismiss, runWhile } from './crew';

/** Sizes of each part, as `scripts/pack.mjs` writes them. */
export type Sizes = Record<string, { size: number; packed: number }>;

interface DownloadOptions {
  lanes: number;
  onProgress?: (value: number) => void;
}

/** Downloads parts side by side and unpacks them in order. Each is ready on its own. */
export function streamParts(names: string[], urlOf: (name: string) => string, sizes: Sizes, { lanes, onProgress }: DownloadOptions): Map<string, Promise<Uint8Array<ArrayBuffer>>> {
  const total = names.reduce((sum, name) => sum + sizes[name]!.packed, 0);
  let received = 0;
  const packed: (Promise<Uint8Array> | undefined)[] = names.map(async (name) => {
    try {
      const response = await fetch(urlOf(name));
      if (!response.ok) throw new CodedError('download', `${response.status} ${name}`);
      const bytes = new Uint8Array(sizes[name]!.packed);
      let at = 0;
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        bytes.set(chunk, at);
        at += chunk.length;
        onProgress?.((received += chunk.length) / total);
      }
      return bytes;
    } catch (error) {
      throw error instanceof CodedError ? error : new CodedError('download', String(error));
    }
  });
  const parts = names.map(() => Promise.withResolvers<Uint8Array<ArrayBuffer>>());
  // Whoever waits for a part hears about errors.
  for (const { promise } of [...parts, ...packed.map((promise) => ({ promise: promise! }))]) promise.catch(() => {});
  let next = 0;
  runWhile(
    'unpack',
    async () => {
      if (next === names.length) return undefined;
      const bytes = await packed[next]!;
      packed[next] = undefined;
      return [bytes, sizes[names[next++]!]!.size];
    },
    { lanes: Math.min(names.length, lanes), apart: true, give: true, discard: true, onDone: (_, bytes, index) => parts[index]!.resolve(bytes) },
  )
    .catch((error) => parts.forEach(({ reject }) => reject(error)))
    .finally(dismiss);
  return new Map(names.map((name, i) => [name, parts[i]!.promise]));
}

/** Downloads and unpacks parts that are needed all at once. */
export async function downloadParts(...args: Parameters<typeof streamParts>): Promise<Map<string, Uint8Array<ArrayBuffer>>> {
  return new Map(await Promise.all([...streamParts(...args)].map(async ([name, bytes]) => [name, await bytes] as const)));
}
