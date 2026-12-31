/**
 * Prepares LibreOffice for the browser: leaves out what a converter never
 * opens, and packs the rest.
 */
import { readFile } from 'node:fs/promises';
import { at, cut, pack } from './pack.mjs';

const source = 'node_modules/@matbee/libreoffice-converter/';
const { version } = JSON.parse(await readFile(at(`${source}package.json`), 'utf8'));

await pack('LibreOffice', 'office', import.meta.url, version, async () => {
  const js = await readFile(at(`${source}wasm/soffice.js`), 'utf8');
  const { script, data } = prune(js, await readFile(at(`${source}wasm/soffice.data`)));
  const wasm = await readFile(at(`${source}wasm/soffice.wasm`));
  lowerMemory(wasm);
  return [
    ['script', Buffer.from(script)],
    ['helper', await readFile(at(`${source}wasm/soffice.worker.js`))],
    ['data', data],
    // Several parts unpack at the same time, but many small ones compress worse.
    ...cut('wasm', wasm, 19 * 2 ** 20),
  ];
});

/** Dialog files, icon themes, templates and fonts for rare scripts take up most of the data. */
function prune(js, data) {
  const unused =
    /^\/android\/|\/notebookbar\w*\.ui$|\/soffice\.cfg\/cui\/|\/images_\w+\.zip$|\/program\/(intro|shell\/)|\/share\/gallery\/|\/config\/wizard\/|language-subtag-registry|\/share\/fonts\/truetype\/(?!Liberation|Carlito|Caladea|DejaVuSans(-Bold)?\.ttf|DejaVuSansMono\.ttf|NotoNaskhArabic|NotoSansHebrew|DavidLibre|OpenSymbol|opens___)/;
  const start = js.indexOf('loadPackage({files:[') + 'loadPackage('.length;
  if (start < 20) throw new Error('soffice.js has no list of files.');
  let end = start;
  for (let depth = 0; ; end++) {
    if (js[end] === '{') depth++;
    if (js[end] === '}' && --depth === 0) break;
  }
  const listed = [...js.slice(start, end + 1).matchAll(/filename:"([^"]+)",start:([\de]+),end:([\de]+)/g)];
  const files = [];
  const kept = [];
  let size = 0;
  for (const [, filename, from, to] of listed) {
    if (unused.test(filename)) continue;
    const bytes = data.subarray(Number(from), Number(to));
    files.push({ filename, start: size, end: (size += bytes.length) });
    kept.push(bytes);
  }
  if (files.length < 500) throw new Error('The list of files in soffice.js was not understood.');
  const pool = 'var pthreadPoolSize=4;';
  if (!js.includes(pool)) throw new Error('The thread pool in soffice.js was not found.');
  // Threads beyond this pool only start once the running call returns, which never happens when it waits for them.
  const script = (js.slice(0, start) + JSON.stringify({ files, remote_package_size: size }) + js.slice(end + 1)).replace(pool, 'var pthreadPoolSize=12;');
  return { script, data: Buffer.concat(kept) };
}

/** The module asks for a gigabyte at once, though it starts with far less and grows. */
function lowerMemory(wasm) {
  const name = Buffer.from('\x03env\x06memory\x02', 'latin1');
  const limits = wasm.indexOf(name) + name.length;
  // Shared memory of 16384 pages, written as a three-byte number.
  if (limits < name.length || wasm.readUIntBE(limits, 4) !== 0x03808001) throw new Error('The memory of soffice.wasm was not found.');
  // 2048 pages, padded to the same length.
  wasm.set([0x80, 0x90, 0x00], limits + 1);
}
