import { CodedError } from '../lib/rpc';
import { runWhile } from './crew';

/** Sizes of each part, as `scripts/pack.mjs` writes them. */
export type Sizes = Record<string, { size: number; packed: number }>;

/** Downloads parts side by side and unpacks them the same way. */
export async function downloadParts(
  names: string[],
  urlOf: (name: string) => string,
  sizes: Sizes,
  { lanes, onProgress }: { lanes: number; onProgress?: (value: number) => void },
): Promise<Map<string, Uint8Array<ArrayBuffer>>> {
  const total = names.reduce((sum, name) => sum + sizes[name]!.packed, 0);
  let received = 0;
  const packed = await Promise.all(
    names.map(async (name) => {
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
    }),
  ).catch((error) => {
    throw error instanceof CodedError ? error : new CodedError('download', String(error));
  });
  let next = 0;
  const unpacked = await runWhile('unpack', async () => (next < names.length ? [packed[next]!, sizes[names[next++]!]!.size] : undefined), {
    lanes: Math.min(names.length, lanes),
  });
  return new Map(names.map((name, i) => [name, unpacked[i]!]));
}
