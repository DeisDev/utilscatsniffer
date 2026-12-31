/** Packs big files into parts that are downloaded and unpacked side by side. */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import { isMainThread, parentPort, Worker } from 'node:worker_threads';

export const at = (path) => new URL(`../${path}`, import.meta.url);

if (!isMainThread) {
  const { initSync, xz_block } = await import(at('src/wasm/archive/archive.js'));
  initSync({ module: await readFile(at('src/wasm/archive/archive_bg.wasm')) });
  parentPort.on('message', (part) => parentPort.postMessage(xz_block(part, 9)));
}

/** Cuts a file into pieces called `name-0`, `name-1` and so on. */
export const cut = (name, bytes, size) =>
  Array.from({ length: Math.ceil(bytes.length / size) }, (_, i) => [`${name}-${i}`, bytes.subarray(i * size, (i + 1) * size)]);

/**
 * Writes the parts to `src/<folder>`, unless they are there already. `inputs`
 * decides that, along with the scripts, and `make` returns names with bytes.
 */
export async function pack(title, folder, script, inputs, make) {
  const out = at(`src/${folder}/`);
  const hash = createHash('sha256').update(inputs);
  for (const file of [script, import.meta.url]) hash.update(await readFile(fileURLToPath(file)));
  const stamp = hash.digest('hex');
  const stampFile = new URL('stamp', out);
  if (existsSync(stampFile) && (await readFile(stampFile, 'utf8')) === stamp) return console.log(`${title} is up to date.`);
  await mkdir(out, { recursive: true });
  if ((await readdir(out)).some((name) => name.endsWith('.bin'))) throw new Error(`src/${folder} holds an older build. Move that folder away first.`);
  const sizes = {};
  const queue = (await make()).sort((a, b) => b[1].length - a[1].length);
  await Promise.all(
    Array.from({ length: Math.min(4, availableParallelism()) }, async () => {
      const worker = new Worker(new URL(import.meta.url));
      for (let job = queue.shift(); job; job = queue.shift()) {
        const [name, bytes] = job;
        const packed = await new Promise((resolve, reject) => {
          worker.once('message', resolve);
          worker.once('error', reject);
          worker.postMessage(Uint8Array.from(bytes));
        });
        worker.removeAllListeners('error');
        sizes[name] = { size: bytes.length, packed: packed.length };
        await writeFile(new URL(`${name}.bin`, out), packed);
      }
      await worker.terminate();
    }),
  );
  await writeFile(new URL('sizes.json', out), JSON.stringify(sizes));
  await writeFile(stampFile, stamp);
  console.log(`${title} packed into ${(Object.values(sizes).reduce((sum, { packed }) => sum + packed, 0) / 1e6).toFixed(1)} MB.`);
}
