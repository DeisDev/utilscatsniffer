import svelte from '@astrojs/svelte';
import { defineConfig } from 'astro/config';

export default defineConfig({
  site: 'https://utils.catsniffer.com',
  output: 'static',
  build: { format: 'file' },
  trailingSlash: 'never',
  devToolbar: { enabled: false },
  prefetch: { prefetchAll: true, defaultStrategy: 'hover' },
  integrations: [svelte()],
  // Threaded ffmpeg needs these. In production public/sw.js adds them,
  // because GitHub Pages cannot send custom headers.
  server: {
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    },
  },
  vite: {
    build: { target: 'es2023', chunkSizeWarningLimit: 4000, assetsInlineLimit: 0 },
    worker: { format: 'es' },
    optimizeDeps: {
      // These packages find their WASM next to their own files.
      exclude: ['@ffmpeg/ffmpeg', '@jsquash/webp', '@jsquash/jpeg', '@jsquash/avif', '@jsquash/jxl', '@jsquash/oxipng', 'wasm-media-encoders'],
    },
  },
});
