/** Reads text out of pictures and scanned PDFs. */
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { ScanWorker } from '../workers/scan.worker';
import { extension } from './files';
import type { JobCall } from './jobs.svelte';
import { budget, mobile } from './memory';
import { canvasBlob, drawPage, openPdf, pdfPool } from './pdf';
import { CodedError, Pool } from './rpc';
import type { Language, ScanOptions, ScanResult } from './scan-options';

/** Each reader keeps its own copy of the language, so there are fewer than cores. */
const readers = typeof navigator === 'undefined' ? 1 : mobile ? (budget.total > 1.1e9 ? 2 : 1) : Math.max(1, Math.min(8, Math.floor((navigator.hardwareConcurrency || 4) / 2)));
const pool = new Pool<ScanWorker>(() => new Worker(new URL('../workers/scan.worker.ts', import.meta.url), { type: 'module' }), readers);

interface PageText {
  text: string;
  confidence?: number;
  layer?: Uint8Array;
}

/** The text a PDF page already has. Scans have none, or only a stamp or a page number. */
async function existingText(document: PDFDocumentProxy, index: number): Promise<string | undefined> {
  const page = await document.getPage(index + 1);
  const { items } = await page.getTextContent();
  const text = items.map((item) => ('str' in item ? item.str + (item.hasEOL ? '\n' : '') : '')).join('');
  return text.replace(/\s/g, '').length > 60 ? text : undefined;
}

/** Paragraphs are separated by empty lines. Words split at the end of a line belong together. */
const join = (text: string) => text.replace(/(\p{Ll})-\n(?=\p{Ll})/gu, '$1').replace(/([^\n])\n(?=[^\n])/g, '$1 ');

export async function scan(file: File, options: ScanOptions, { signal, onProgress, onLoading }: JobCall): Promise<ScanResult> {
  const languages = [options.language || 'eng', options.second].filter((language, i, all): language is Language => !!language && all.indexOf(language) === i);
  const layered = options.format === 'pdf';
  onProgress(0);
  onLoading(true);
  try {
    await pool.call('load', [languages], { signal });
  } finally {
    onLoading(false);
  }

  const isPdf = extension(file.name) === 'pdf' || file.type === 'application/pdf';
  const pages: PageText[] = [];
  if (isPdf) {
    const document = await openPdf(file, options.password || undefined);
    try {
      const { numPages } = document;
      const done = new Float64Array(numPages);
      const show = (index: number, value: number) => {
        done[index] = value;
        onProgress(done.reduce((sum, part) => sum + part, 0) / numPages);
      };
      let next = 0;
      // Pages are only drawn when a reader is free, so a long PDF does not fill the memory.
      const lane = async () => {
        for (let index = next++; index < numPages; index = next++) {
          signal.throwIfAborted();
          const text = await existingText(document, index);
          if (text !== undefined) pages[index] = { text };
          else {
            const dpi = 300;
            const { width, height } = (await document.getPage(index + 1)).getViewport({ scale: 1 });
            // Posters would take too much memory at full detail.
            const longest = Math.min(4500, (Math.max(width, height) / 72) * dpi);
            const canvas = await drawPage(document, index, { longest });
            const picture = await canvasBlob(canvas, 'image/jpeg', 0.95);
            pages[index] = await pool.call('read', [picture, 'page.jpg', languages, (longest / Math.max(width, height)) * 72, layered], {
              signal,
              onProgress: (value) => show(index, value),
            });
          }
          show(index, 1);
        }
      };
      await Promise.all(Array.from({ length: Math.min(readers, numPages) }, lane));
    } finally {
      void document.loadingTask.destroy();
    }
  } else {
    pages.push(await pool.call('read', [file, file.name, languages, 300, layered], { signal, onProgress }));
  }

  const text = pages.map((page) => (options.joinLines ? join(page.text) : page.text).trim()).join('\n\n');
  const sure = pages.flatMap(({ confidence }) => (confidence === undefined ? [] : [confidence]));
  const result = { text, count: pages.length, confidence: sure.length ? sure.reduce((sum, value) => sum + value, 0) / sure.length : undefined };
  if (!text.trim()) throw new CodedError('noText');
  if (!layered) return { ...result, blob: new Blob([text, '\n'], { type: 'text/plain' }), extension: 'txt' };
  const blob = await pdfPool.call('addText', [file, isPdf, options.password || undefined, pages.map(({ layer }) => layer)], { signal });
  return { ...result, blob, extension: 'pdf' };
}
