import { mobile } from '../lib/memory';
import { serve, type Context } from '../lib/rpc';
import initHash, { Hasher } from '../wasm/hash/hash.js';
import wasmUrl from '../wasm/hash/hash_bg.wasm?url';

let ready: Promise<unknown> | undefined;

/** The browser uses the processor's own instructions for these, but only takes files as a whole. */
const native: Record<string, string> = { sha1: 'SHA-1', sha256: 'SHA-256', sha384: 'SHA-384', sha512: 'SHA-512' };
const wholeLimit = mobile ? 64e6 : 512e6;

const hex = (digest: ArrayBuffer) => Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');

const handlers = serve({
  async hash(context: Context, blob: Blob, algorithms: string[]): Promise<Record<string, string>> {
    const found: Record<string, string> = {};
    const whole = blob.size <= wholeLimit ? algorithms.filter((name) => name in native) : [];
    if (whole.length) {
      await context.reserve(blob.size * 1.2, 'hash');
      const bytes = await blob.arrayBuffer();
      await Promise.all(whole.map(async (name) => (found[name] = hex(await crypto.subtle.digest(native[name]!, bytes)))));
    }
    const rest = algorithms.filter((name) => !(name in found));
    if (!rest.length) return found;
    await (ready ??= initHash({ module_or_path: wasmUrl }));
    const hashers = rest.map((name) => ({ name, hasher: new Hasher(name) }));
    let read = 0;
    for await (const chunk of blob.stream()) {
      for (const { hasher } of hashers) hasher.update(chunk);
      read += chunk.length;
      context.progress(read / blob.size);
    }
    for (const { name, hasher } of hashers) found[name] = hasher.finish();
    return found;
  },
});

export type HashWorker = typeof handlers;
