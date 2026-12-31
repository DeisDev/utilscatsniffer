import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const wasmPack = fileURLToPath(new URL('../node_modules/wasm-pack/run.js', import.meta.url));

for (const crate of ['hash', 'image', 'rare', 'audio', 'archive', 'sheets', 'unpack', 'strips', 'trace']) {
  execFileSync(
    process.execPath,
    [wasmPack, 'build', `crates/${crate}`, '--release', '--target', 'web', '--no-pack', '--out-dir', `../../src/wasm/${crate}`, '--out-name', crate],
    { cwd: root, stdio: 'inherit' },
  );
}
