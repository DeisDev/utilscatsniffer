/** Packs ffmpeg, which saves a third of its download. */
import { readFile } from 'node:fs/promises';
import { at, cut, pack } from './pack.mjs';

const cores = { single: 'core', threaded: 'core-mt' };
const file = (core, path) => at(`node_modules/@ffmpeg/${core}/${path}`);
const { version } = JSON.parse(await readFile(file('core', 'package.json'), 'utf8'));
const threaded = JSON.parse(await readFile(file('core-mt', 'package.json'), 'utf8')).version;

await pack('ffmpeg', 'ffmpeg', import.meta.url, `${version} ${threaded}`, async () => {
  const parts = [];
  for (const [name, core] of Object.entries(cores)) parts.push(...cut(name, await readFile(file(core, 'dist/esm/ffmpeg-core.wasm')), 12 * 2 ** 20));
  return parts;
});
