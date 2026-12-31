import type { OfficeOutput, OfficeWorker } from '../workers/office.worker';
import type { SheetPreview, SheetsWorker } from '../workers/sheets.worker';
import { createArchive, zip } from './archive';
import { readHtml, readsAsHtml, writeForOffice, writeHtml } from './documents';
import { writeEpub } from './epub';
import { extension, type NamedBlob } from './files';
import { fetchGoogle, readShortcut } from './google';
import { toMarkdown, toText } from './html-text';
import { imageDefaults } from './image-options';
import { convertImage } from './images';
import type { JobCall } from './jobs.svelte';
import { mobile } from './memory';
import type { OfficeKind, OfficeOptions, OfficeResult } from './office-options';
import { canvasBlob, drawPage, openPdf } from './pdf';
import { CodedError, Pool } from './rpc';
import { slidesText } from './slides-text';
import { Unzip } from './unzip';

const officePool = new Pool<OfficeWorker>(() => new Worker(new URL('../workers/office.worker.ts', import.meta.url), { type: 'module' }));
const sheetsPool = new Pool<SheetsWorker>(() => new Worker(new URL('../workers/sheets.worker.ts', import.meta.url), { type: 'module' }));

type Call = Partial<JobCall>;

/** Saves a document in another format with LibreOffice, which is downloaded for the first one. */
async function withOffice(file: Blob, from: string, output: OfficeOutput, { signal, onProgress, onLoading }: Call): Promise<Blob> {
  if (!crossOriginIsolated) throw new CodedError('notIsolated');
  onLoading?.(true);
  try {
    await officePool.call('load', [], { signal, onProgress });
  } finally {
    onLoading?.(false);
  }
  onProgress?.(0);
  const [made] = await officePool.call('convert', [file, from, '', [output]], { signal, onProgress });
  return made!;
}

const downloaded = new WeakMap<File, Promise<File>>();

/** The file itself, or the one that a Google shortcut leads to. */
export async function localCopy(file: File, signal?: AbortSignal): Promise<File> {
  const link = await readShortcut(file);
  if (!link) return file;
  let copy = downloaded.get(file);
  if (!copy) {
    copy = fetchGoogle(link, signal);
    downloaded.set(file, copy);
    copy.catch(() => downloaded.delete(file));
  }
  return copy;
}

const isZip = async (file: Blob) => new Uint8Array(await file.slice(0, 2).arrayBuffer()).join() === '80,75';

/** The file without its password. Locked Office files are wrapped into the container of older ones. */
async function unlocked(file: File, password: string, call: Call): Promise<File> {
  if (!/^(do[ct]|pp[ts]|pot|xl[st])[xmb]$/.test(extension(file.name)) || (await isZip(file))) return file;
  const text = new TextDecoder('latin1').decode(await file.arrayBuffer());
  if (!text.includes([...'EncryptedPackage'].join('\0'))) return file;
  if (!password) throw new CodedError('password');
  const plain = await sheetsPool.call('unlock', [file, password], call);
  return new File([plain], file.name, { lastModified: file.lastModified });
}

const flag = (value: boolean) => ({ type: 'boolean', value: String(value) });
const number = (value: number) => ({ type: 'long', value: String(value) });

function pdfFilter(options: OfficeOptions): string {
  return JSON.stringify({
    Quality: number(options.quality),
    ReduceImageResolution: flag(true),
    MaxImageResolution: number(300),
    ...(options.archive && { SelectPdfVersion: number(2) }),
    ...(options.notes && { ExportNotesPages: flag(true) }),
    ...(options.onePage && { SinglePageSheets: flag(true) }),
  });
}

/** Text files and the like as something LibreOffice opens well. */
async function officeInput(file: File, kind: OfficeKind, options: OfficeOptions, call: Call): Promise<{ file: Blob; from: string }> {
  const from = extension(file.name);
  if (kind === 'documents' && readsAsHtml(from) && !/^do[ct][xm]$/.test(from)) {
    return { file: await writeForOffice(await readHtml(file, from, options.password), title(file)), from: 'html' };
  }
  if (kind === 'sheets' && /^(csv|tsv|tab|txt|json)$/.test(from)) {
    const [made] = await sheetsPool.call('convert', [file, from, 'xlsx', ','], call);
    return { file: made!.blob, from: 'xlsx' };
  }
  return { file, from };
}

const title = (file: File) => file.name.replace(/\.[^.]+$/, '');

async function toPdf(file: File, kind: OfficeKind, options: OfficeOptions, call: Call): Promise<File> {
  if (extension(file.name) === 'pdf') return file;
  const input = await officeInput(file, kind, options, call);
  const made = await withOffice(input.file, input.from, { extension: 'pdf', filter: pdfFilter(options) }, call);
  return new File([made], `${title(file)}.pdf`, { type: 'application/pdf' });
}

/** A PDF of the document for looking at it. */
export const previewPdf = async (file: File, kind: OfficeKind, options: OfficeOptions, call: Call) => toPdf(await unlocked(file, options.password, call), kind, options, call);

export async function previewSheet(file: File, password: string, sheet: number, call: Call): Promise<SheetPreview> {
  const plain = await unlocked(file, password, call);
  return sheetsPool.call('preview', [plain, extension(file.name), sheet], call);
}

async function bundle(files: NamedBlob[], single: string): Promise<{ blob: Blob; extension: string }> {
  if (files.length === 1) return { blob: files[0]!.blob, extension: single };
  return { blob: await zip(files), extension: 'zip' };
}

/** Pictures inside a modern office file or e-book. */
const pictures = (names: string[]) => names.filter((name) => /\.(jpe?g|jfif|png|gif|webp|bmp|tiff?|svg|emf|wmf)$/i.test(name) && !/thumbnail/i.test(name));

async function modern(file: File, kind: OfficeKind, call: Call): Promise<Unzip> {
  const from = extension(file.name);
  if (await isZip(file)) return Unzip.open(file);
  const to = { documents: 'docx', slides: 'pptx', sheets: 'xlsx' }[kind];
  return Unzip.open(await withOffice(file, from, { extension: to }, call));
}

/** Compresses the pictures inside a file and packs it again. Nothing else in it changes. */
async function shrink(file: File, options: OfficeOptions, call: Call): Promise<Blob> {
  if (!(await isZip(file))) throw new CodedError('sameOld');
  const source = await Unzip.open(file);
  const { names } = source;
  const candidates = new Set(pictures(names).filter((name) => /\.(jpe?g|png)$/i.test(name)));
  let done = 0;
  const settings = {
    ...imageDefaults,
    format: 'same' as const,
    quality: options.quality,
    resize: { ...imageDefaults.resize, mode: 'fit' as const, width: options.longest, height: options.longest },
  };
  const files = await Promise.all(
    names.map(async (path) => {
      const original = await source.blob(path);
      let blob = original;
      if (candidates.has(path) && original.size > 10_000) {
        // A picture that cannot be read stays as it is.
        const made = await convertImage(new File([original], path.split('/').pop()!), '', settings, { signal: call.signal }).catch(() => call.signal?.throwIfAborted());
        if (made && made.blob.size < original.size) blob = made.blob;
        call.onProgress?.((++done / candidates.size) * 0.9);
      }
      return { path, file: new File([blob], path, { lastModified: file.lastModified }) };
    }),
  );
  const made = await createArchive(files, { format: 'zip', level: 9, password: '' }, { signal: call.signal });
  return made.size < file.size ? made.slice(0, undefined, file.type) : file;
}

async function drawPages(pdf: File, options: OfficeOptions, call: Call): Promise<OfficeResult> {
  const document = await openPdf(pdf, options.password || undefined);
  try {
    const ending = options.picture === 'jpeg' ? 'jpg' : 'png';
    const digits = String(document.numPages).length;
    const files: NamedBlob[] = [];
    for (let i = 0; i < document.numPages; i++) {
      call.signal?.throwIfAborted();
      const canvas = await drawPage(document, i, { dpi: options.dpi });
      files.push({ name: `${title(pdf)} ${String(i + 1).padStart(digits, '0')}.${ending}`, blob: await canvasBlob(canvas, `image/${options.picture}`, options.quality / 100) });
      call.onProgress?.((i + 1) / document.numPages);
    }
    return { ...(await bundle(files, ending)), count: files.length };
  } finally {
    void document.loadingTask.destroy();
  }
}

/** Markdown keeps its pictures in a folder next to it. */
async function markdownWithPictures(source: Document, name: string): Promise<{ blob: Blob; extension: string }> {
  const files: NamedBlob[] = [];
  for (const image of source.querySelectorAll('img[src^="data:"]')) {
    const blob = await (await fetch(image.getAttribute('src')!)).blob();
    const path = `images/${files.length + 1}.${blob.type.replace(/^image\//, '').replace('jpeg', 'jpg').replace('svg+xml', 'svg')}`;
    files.push({ name: path, blob });
    image.setAttribute('src', path);
  }
  const text = new Blob([toMarkdown(source.body)], { type: 'text/markdown' });
  return bundle([{ name: `${name}.md`, blob: text }, ...files], 'md');
}

export async function convertOffice(original: File, kind: OfficeKind, options: OfficeOptions, call: Call): Promise<OfficeResult> {
  call.onProgress?.(0);
  const file = await unlocked(await localCopy(original, call.signal), options.password, call);
  const from = extension(file.name);
  const { format } = options;
  if (format === 'same') return { blob: await shrink(file, options, call), extension: from };
  if (format === 'media') {
    const source = await modern(file, kind, call);
    const names = pictures(source.names);
    if (!names.length) throw new CodedError('noPictures');
    const files = await Promise.all(names.map(async (name) => ({ name: name.split('/').pop()!, blob: await source.blob(name) })));
    return { ...(await bundle(files, extension(names[0]!))), count: files.length };
  }
  if (format === 'pictures') return drawPages(await toPdf(file, kind, options, call), options, call);
  if (format === 'pdf') return { blob: await toPdf(file, kind, options, call), extension: 'pdf' };

  if (kind === 'slides' && format === 'txt') {
    const { text, count } = await slidesText(await modern(file, kind, call));
    return { blob: new Blob([text], { type: 'text/plain' }), extension: 'txt', count };
  }
  if (kind === 'sheets') {
    // LibreOffice keeps colors and formulas, which files with only values do not have.
    const plain = /^(csv|tsv|tab|txt|json)$/.test(from) || !crossOriginIsolated || mobile;
    if (/^(csv|tsv|json|html|md)$/.test(format) || (format === 'xlsx' && plain)) {
      const made = await sheetsPool.call('convert', [file, from, format, options.separator], call);
      return { ...(await bundle(made.map(({ name, blob }) => ({ name: `${title(file)} ${name}.${format}`, blob })), format)), count: made.length > 1 ? made.length : undefined };
    }
  }
  if (kind === 'documents' && /^(txt|md|html|epub)$/.test(format)) {
    const readable = readsAsHtml(from) ? file : new File([await withOffice(file, from, { extension: 'docx' }, call)], `${title(file)}.docx`);
    const source = await readHtml(readable, extension(readable.name), options.password, call.onProgress);
    const name = title(file);
    if (format === 'epub') return { blob: await writeEpub(source, name, call.onProgress), extension: 'epub' };
    if (format === 'md') return markdownWithPictures(source, name);
    if (format === 'html') return { blob: new Blob([writeHtml(source, name)], { type: 'text/html' }), extension: 'html' };
    return { blob: new Blob([toText(source.body)], { type: 'text/plain' }), extension: 'txt' };
  }
  const input = await officeInput(file, kind, options, call);
  return { blob: await withOffice(input.file, input.from, { extension: format }, call), extension: format };
}
