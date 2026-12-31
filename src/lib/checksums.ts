import type { HashWorker } from '../workers/hash.worker';
import { mobile } from './memory';
import { cores, Pool, type CallOptions } from './rpc';

export const algorithms = [
  { id: 'crc32', name: 'CRC32', digits: 8 },
  { id: 'md5', name: 'MD5', digits: 32 },
  { id: 'sha1', name: 'SHA-1', digits: 40 },
  { id: 'sha224', name: 'SHA-224', digits: 56 },
  { id: 'sha256', name: 'SHA-256', digits: 64 },
  { id: 'sha384', name: 'SHA-384', digits: 96 },
  { id: 'sha512', name: 'SHA-512', digits: 128 },
  { id: 'sha3-256', name: 'SHA3-256', digits: 64 },
  { id: 'sha3-512', name: 'SHA3-512', digits: 128 },
  { id: 'blake2b', name: 'BLAKE2b', digits: 128 },
  { id: 'blake3', name: 'BLAKE3', digits: 64 },
  { id: 'xxh64', name: 'XXH64', digits: 16 },
  { id: 'xxh3', name: 'XXH3', digits: 16 },
] as const;

export type Algorithm = (typeof algorithms)[number]['id'];

export const algorithmName = (id: string) => algorithms.find((a) => a.id === id)?.name ?? id;

const pool = new Pool<HashWorker>(
  () => new Worker(new URL('../workers/hash.worker.ts', import.meta.url), { type: 'module' }),
  typeof navigator === 'undefined' ? 1 : cores(),
);

/** Calculates checksums. Big files are read once per algorithm, so each gets its own core. Phones only use two. */
export async function hashFile(file: File, names: string[], { signal, onProgress }: CallOptions): Promise<Record<string, string>> {
  const native = names.filter((name) => /^sha(1|256|384|512)$/.test(name));
  const others = names.filter((name) => !native.includes(name));
  const spread = mobile ? [0, 1].map((half) => names.filter((_, i) => i % 2 === half)) : [native, ...others.map((name) => [name])];
  const groups = file.size > 16e6 ? spread.filter((group) => group.length) : [names];
  const progress = groups.map(() => 0);
  const results = await Promise.all(
    groups.map((group, i) =>
      pool.call('hash', [file, group], {
        signal,
        onProgress: (value) => {
          progress[i] = value;
          onProgress?.(progress.reduce((sum, part) => sum + part, 0) / groups.length);
        },
      }),
    ),
  );
  return Object.assign({}, ...results);
}

export interface Expected {
  value: string;
  /** Algorithms that produce a value of this length, or the one that was named. */
  algorithms: Algorithm[];
  /** File it belongs to, when the list says so. */
  file?: string;
}

function guess(value: string, named?: string): Algorithm[] {
  const wanted = named?.toLowerCase().replace(/[^a-z0-9]/g, '');
  const byName = algorithms.filter((a) => a.id.replace('-', '') === wanted && a.digits === value.length);
  return (byName.length ? byName : algorithms.filter((a) => a.digits === value.length)).map((a) => a.id);
}

/** Reads a pasted checksum or a checksum file in GNU, BSD, SFV or SRI form. */
export function parseChecksums(text: string): Expected[] {
  const found: Expected[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith(';')) continue;
    const add = (value: string, file?: string, named?: string) => {
      const clean = value.toLowerCase();
      const candidates = guess(clean, named);
      if (candidates.length) found.push({ value: clean, algorithms: candidates, file: file?.trim() || undefined });
      return candidates.length > 0;
    };
    // SHA256 (file.iso) = 0123…
    const bsd = /^([\w-]+)\s*\((.+)\)\s*=\s*([0-9a-f]+)$/i.exec(line);
    if (bsd && add(bsd[3]!, bsd[2], bsd[1])) continue;
    // sha256-BASE64=
    const sri = /^(sha(?:256|384|512))-([A-Za-z0-9+/]+=*)$/.exec(line);
    if (sri) {
      const bytes = Uint8Array.from(atob(sri[2]!), (c) => c.charCodeAt(0));
      if (add([...bytes].map((b) => b.toString(16).padStart(2, '0')).join(''), undefined, sri[1])) continue;
    }
    // 0123…  file.iso, with an optional * before the name
    const gnu = /^\\?([0-9a-f]{8,128})(?:\s+\*?(.+))?$/i.exec(line);
    if (gnu && add(gnu[1]!, gnu[2])) continue;
    // file.iso 0123ABCD
    const sfv = /^(.+?)\s+([0-9a-f]{8})$/i.exec(line);
    if (sfv && add(sfv[2]!, sfv[1])) continue;
    // SHA-256: 0123…
    const labeled = /^([\w -]*\w)\s*[:=]\s*([0-9a-f]{8,128})$/i.exec(line);
    if (labeled) add(labeled[2]!, undefined, labeled[1]);
  }
  return found;
}

export const baseName = (path: string) => path.split(/[/\\]/).at(-1)!;

/** Entries that apply to a file: those with its name, or a single unnamed one. */
export function expectedFor(list: Expected[], fileName: string): Expected[] {
  const named = list.filter((e) => e.file && baseName(e.file) === fileName);
  if (named.length) return named;
  const unnamed = list.filter((e) => !e.file);
  if (unnamed.length) return unnamed;
  // Downloads are often renamed, so a list with one entry still counts.
  return list.length === 1 ? list : [];
}
