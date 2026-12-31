import { readdir, readFile, stat, writeFile } from 'node:fs/promises';
import svelte from '@astrojs/svelte';
import { defineConfig } from 'astro/config';

/** Writes the service worker with the files of this build. */
const serviceWorker = {
  name: 'service-worker',
  hooks: {
    'astro:build:done': async ({ dir }) => {
      const assets = [];
      const precache = ['/'];
      for (const name of (await readdir(dir, { recursive: true })).map((path) => path.replaceAll('\\', '/'))) {
        const { size } = await stat(new URL(name, dir));
        if (name.startsWith('_astro/')) assets.push(`/${name}`);
        if (/^(?!404|index)\w+\.html$/.test(name)) precache.push(`/${name.slice(0, -5)}`);
        // Big converters are stored when a tool first uses them.
        else if (/\.(js|css|png|svg|woff2|webp)$/.test(name) && size < 60_000) precache.push(`/${name}`);
      }
      const code = await readFile(new URL('src/service-worker.js', import.meta.url), 'utf8');
      const lists = `self.PRECACHE = ${JSON.stringify(precache)};\nself.ASSETS = ${JSON.stringify(assets)};\n`;
      await writeFile(new URL('sw.js', dir), lists + code);
    },
  },
};

export default defineConfig({
  site: 'https://utils.catsniffer.com',
  output: 'static',
  build: { format: 'file' },
  trailingSlash: 'never',
  devToolbar: { enabled: false },
  prefetch: { prefetchAll: true, defaultStrategy: 'hover' },
  integrations: [svelte(), serviceWorker],
  // Threaded ffmpeg needs these. In production the service worker adds them,
  // because GitHub Pages cannot send custom headers.
  server: {
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    },
  },
  vite: {
    build: { target: 'es2023', chunkSizeWarningLimit: 4000, assetsInlineLimit: 0 },
    // The same names as in pages, so a file both use is stored and downloaded once.
    worker: { format: 'es', rolldownOptions: { output: { assetFileNames: '_astro/[name].[hash][extname]' } } },
    optimizeDeps: {
      // These packages find their WASM next to their own files.
      exclude: ['@ffmpeg/ffmpeg', '@jsquash/webp', '@jsquash/jpeg', '@jsquash/avif', '@jsquash/jxl', '@jsquash/oxipng', 'wasm-media-encoders'],
    },
  },
});
