import { serve, type Context } from '../lib/rpc';
import initHash, { Hasher } from '../wasm/hash/hash.js';
import wasmUrl from '../wasm/hash/hash_bg.wasm?url';

let ready: Promise<unknown> | undefined;

const handlers = serve({
  async hash(context: Context, blob: Blob, algorithms: string[]): Promise<Record<string, string>> {
    await (ready ??= initHash({ module_or_path: wasmUrl }));
    const hashers = algorithms.map((name) => ({ name, hasher: new Hasher(name) }));
    let read = 0;
    for await (const chunk of blob.stream()) {
      for (const { hasher } of hashers) hasher.update(chunk);
      read += chunk.length;
      context.progress(read / blob.size);
    }
    return Object.fromEntries(hashers.map(({ name, hasher }) => [name, hasher.finish()]));
  },
});

export type HashWorker = typeof handlers;
