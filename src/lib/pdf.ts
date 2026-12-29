import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { PdfWorker } from '../workers/pdf.worker';
import { budget } from './memory';
import { CodedError, Pool } from './rpc';

export const pdfPool = new Pool<PdfWorker>(
  () => new Worker(new URL('../workers/pdf.worker.ts', import.meta.url), { type: 'module' }),
  2,
);

/** Opens a PDF for drawing its pages. */
export async function openPdf(file: File, password?: string): Promise<PDFDocumentProxy> {
  const [pdfjs, { default: workerUrl }] = await Promise.all([
    import('pdfjs-dist'),
    import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
  ]);
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
  try {
    return await pdfjs.getDocument({ data: await file.arrayBuffer(), password }).promise;
  } catch (error) {
    if (error instanceof pdfjs.PasswordException) throw new CodedError(password ? 'wrongPassword' : 'password');
    throw new CodedError('decode', String(error));
  }
}

/** Draws a page (counted from 0) so its longer side has `longest` pixels, or at `dpi`. */
export async function drawPage(document: PDFDocumentProxy, index: number, size: { longest: number } | { dpi: number }): Promise<HTMLCanvasElement> {
  const page = await document.getPage(index + 1);
  const natural = page.getViewport({ scale: 1 });
  const scale = 'dpi' in size ? size.dpi / 72 : size.longest / Math.max(natural.width, natural.height);
  const viewport = page.getViewport({ scale });
  if (!budget.allows(200e6 + viewport.width * viewport.height * 12)) throw new CodedError('tooLarge');
  const canvas = window.document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(viewport.width));
  canvas.height = Math.max(1, Math.round(viewport.height));
  await page.render({ canvas, viewport }).promise;
  page.cleanup();
  return canvas;
}

/** Turns a canvas into a file and empties it, because Safari keeps the pixels of unused ones. */
export const canvasBlob = (canvas: HTMLCanvasElement, type: string, quality?: number) =>
  new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      (blob) => {
        canvas.width = canvas.height = 0;
        if (blob) resolve(blob);
        else reject(new CodedError('memory'));
      },
      type,
      quality,
    ),
  );
