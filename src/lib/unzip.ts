import { CodedError } from './rpc';

/** Reads single files out of a ZIP, which is what modern office files and e-books are. */
export class Unzip {
  #entries = new Map<string, { blob: Blob; method: number }>();

  static async open(file: Blob): Promise<Unzip> {
    const zip = new Unzip();
    const tail = new DataView(await file.slice(-65_557).arrayBuffer());
    let end = tail.byteLength - 22;
    while (end >= 0 && tail.getUint32(end, true) !== 0x06054b50) end--;
    if (end < 0) throw new CodedError('decode');
    const [count, size, start] = [tail.getUint16(end + 10, true), tail.getUint32(end + 12, true), tail.getUint32(end + 16, true)];
    const directory = new DataView(await file.slice(start, start + size).arrayBuffer());
    const text = new TextDecoder();
    let at = 0;
    const found: { name: string; method: number; packed: number; from: number }[] = [];
    try {
      for (let i = 0; i < count; i++) {
        if (directory.getUint32(at, true) !== 0x02014b50) throw new CodedError('decode');
        const [nameSize, extra, comment] = [28, 30, 32].map((offset) => directory.getUint16(at + offset, true)) as [number, number, number];
        const name = text.decode(new Uint8Array(directory.buffer, at + 46, nameSize)).replaceAll('\\', '/');
        found.push({ name, method: directory.getUint16(at + 10, true), packed: directory.getUint32(at + 20, true), from: directory.getUint32(at + 42, true) });
        at += 46 + nameSize + extra + comment;
      }
    } catch {
      throw new CodedError('decode');
    }
    const files = found.filter(({ name }) => !name.endsWith('/'));
    await Promise.all(
      files.map(async ({ name, method, packed, from }) => {
        const head = new DataView(await file.slice(from + 26, from + 30).arrayBuffer());
        const data = from + 30 + head.getUint16(0, true) + head.getUint16(2, true);
        zip.#entries.set(name, { method, blob: file.slice(data, data + packed) });
      }),
    );
    // Keeps the order of the archive, which some formats rely on.
    zip.#entries = new Map(files.map(({ name }) => [name, zip.#entries.get(name)!]));
    return zip;
  }

  get names(): string[] {
    return [...this.#entries.keys()];
  }

  has(name: string): boolean {
    return this.#entries.has(name);
  }

  async blob(name: string, type = ''): Promise<Blob> {
    const entry = this.#entries.get(name);
    if (!entry || (entry.method && entry.method !== 8)) throw new CodedError('decode', name);
    if (!entry.method) return entry.blob.slice(0, undefined, type);
    const whole = await new Response(entry.blob.stream().pipeThrough(new DecompressionStream('deflate-raw'))).blob();
    return whole.slice(0, undefined, type);
  }

  async text(name: string): Promise<string> {
    return (await this.blob(name)).text();
  }

  async xml(name: string): Promise<Document> {
    return new DOMParser().parseFromString(await this.text(name), 'application/xml');
  }
}

/** Resolves a path written relative to a file in the same archive. */
export function resolve(base: string, path: string): string {
  if (path.startsWith('/')) return path.slice(1);
  const parts = base.split('/').slice(0, -1);
  for (const part of path.split('/')) {
    if (part === '..') parts.pop();
    else if (part && part !== '.') parts.push(part);
  }
  return parts.join('/');
}
