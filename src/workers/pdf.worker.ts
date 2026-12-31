import {
  decodePDFRawStream,
  degrees,
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFRef,
  type PDFObject,
} from '@cantoo/pdf-lib';
import { CodedError, serve, type Context } from '../lib/rpc';
import { fitSize, inTurn } from '../lib/target';
import { bytesOf, decodeStill, loadRust, sniff } from './decode';
import { encodeStill } from './encode';
import { measure } from './measure';

export interface PageSource {
  file: File;
  password?: string;
  /** Page of a PDF, or missing for a picture. */
  page?: number;
  rotate: number;
}

export interface BuildOptions {
  /** Page size for pictures. `fit` follows the picture. */
  paper: 'fit' | 'a4' | 'letter';
  /** Millimeters around pictures. */
  margin: number;
  password: string;
}

export interface CompressOptions {
  mode: 'quality' | 'size';
  quality: number;
  /** Megabytes. */
  target: number;
  dpi: number;
}

const papers = { a4: [595.28, 841.89], letter: [612, 792] } as const;

async function open(file: Blob, password?: string): Promise<PDFDocument> {
  try {
    return await PDFDocument.load(await file.arrayBuffer(), { password, updateMetadata: false });
  } catch (error) {
    const text = String(error);
    if (/password|encrypt/i.test(text)) throw new CodedError(password ? 'wrongPassword' : 'password', text);
    throw new CodedError('decode', text);
  }
}

const pdfBlob = (bytes: Uint8Array) => new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'application/pdf' });

async function embedPicture(target: PDFDocument, file: File) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 64));
  // PDF viewers ignore EXIF rotation, so only JPEGs without EXIF go in untouched.
  if (sniff(bytes, file.name) === 'jpeg' && !head.includes('Exif')) {
    try {
      return await target.embedJpg(bytes);
    } catch {
      // Unusual JPEGs are decoded and written again below.
    }
  }
  const image = await decodeStill(file, file.name);
  const settings = { quality: 92, lossless: false, effort: 'balanced', colors: 256, dither: 1, background: '#ffffff' } as const;
  const isPhoto = !['png', 'gif', 'bmp', 'svg'].includes(sniff(bytes, file.name));
  if (isPhoto) return target.embedJpg(await encodeStill(image, 'jpeg', settings));
  const rust = await loadRust();
  return target.embedPng(rust.encode(bytesOf(image), image.width, image.height, 'png'));
}

/** Undoes the row filters PDF borrows from PNG. */
function unfilter(data: Uint8Array, columns: number, pixel: number, rows: number): Uint8Array {
  const stride = columns * pixel;
  const out = new Uint8Array(stride * rows);
  for (let y = 0; y < rows; y++) {
    const type = data[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const raw = data[y * (stride + 1) + 1 + x]!;
      const left = x >= pixel ? out[y * stride + x - pixel]! : 0;
      const up = y ? out[(y - 1) * stride + x]! : 0;
      const corner = y && x >= pixel ? out[(y - 1) * stride + x - pixel]! : 0;
      let guess = 0;
      if (type === 1) guess = left;
      else if (type === 2) guess = up;
      else if (type === 3) guess = (left + up) >> 1;
      else if (type === 4) {
        const p = left + up - corner;
        const [a, b, c] = [Math.abs(p - left), Math.abs(p - up), Math.abs(p - corner)];
        guess = a <= b && a <= c ? left : b <= c ? up : corner;
      }
      out[y * stride + x] = raw + guess;
    }
  }
  return out;
}

interface Picture {
  ref: PDFRef;
  dict: PDFDict;
  size: number;
  pixels: number;
  load(): Promise<ImageData | undefined>;
}

/** Pictures that can be made smaller without changing how the page looks. */
function findPictures(doc: PDFDocument): Picture[] {
  const { context } = doc;
  const name = (object?: PDFObject) => (object instanceof PDFName ? object.decodeText() : undefined);
  const number = (dict: PDFDict, key: string) => dict.lookupMaybe(PDFName.of(key), PDFNumber)?.asNumber();
  const pictures: Picture[] = [];
  for (const [ref, object] of context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFRawStream) || name(object.dict.get(PDFName.of('Subtype'))) !== 'Image') continue;
    const { dict } = object;
    const [width, height, bits] = [number(dict, 'Width') ?? 0, number(dict, 'Height') ?? 0, number(dict, 'BitsPerComponent')];
    if (width * height < 4096 || bits !== 8) continue;
    // Masks and unusual color mappings depend on exact values.
    if (['ImageMask', 'Mask', 'Decode'].some((key) => dict.has(PDFName.of(key)))) continue;
    let filter = dict.lookup(PDFName.of('Filter'));
    if (filter instanceof PDFArray) filter = filter.size() === 1 ? filter.lookup(0) : undefined;
    const space = dict.lookup(PDFName.of('ColorSpace'));
    let channels = { DeviceRGB: 3, DeviceGray: 1 }[name(space) ?? ''];
    if (space instanceof PDFArray && name(space.lookup(0)) === 'ICCBased') {
      const profile = space.lookup(1);
      if (profile instanceof PDFRawStream) channels = number(profile.dict, 'N');
    }
    if (channels !== 1 && channels !== 3) continue;

    let load: Picture['load'] | undefined;
    if (name(filter) === 'DCTDecode') {
      load = () => decodeStill(new Blob([object.contents as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' }), 'a.jpg');
    } else if (name(filter) === 'FlateDecode') {
      let params = dict.lookup(PDFName.of('DecodeParms'));
      if (params instanceof PDFArray) params = params.size() ? params.lookup(0) : undefined;
      const predictor = params instanceof PDFDict ? (number(params, 'Predictor') ?? 1) : 1;
      if (predictor !== 1 && predictor < 10) continue;
      load = async () => {
        const plain = PDFRawStream.of(context.obj({ Filter: 'FlateDecode' }), object.contents);
        let data = decodePDFRawStream(plain).decode();
        if (predictor >= 10) data = unfilter(data, width, channels, height);
        if (data.length < width * height * channels) return undefined;
        const image = new ImageData(width, height);
        for (let i = 0; i < width * height; i++) {
          for (let c = 0; c < 3; c++) image.data[i * 4 + c] = data[i * channels + (channels === 3 ? c : 0)]!;
          image.data[i * 4 + 3] = 255;
        }
        return image;
      };
    }
    if (load) pictures.push({ ref, dict, size: object.contents.length, pixels: width * height, load });
  }
  return pictures;
}

const handlers = serve({
  async pageCount(_: Context, file: File, password?: string): Promise<number> {
    return (await open(file, password)).getPageCount();
  },

  /** Writes the given pages and pictures, in order, as one document. */
  async build(context: Context, pages: PageSource[], options: BuildOptions): Promise<Blob> {
    let largest = 0;
    for (const { page, file } of pages) {
      if (page !== undefined) continue;
      const { width, height } = await measure(file, file.name);
      largest = Math.max(largest, width * height);
    }
    const files = [...new Set(pages.map(({ file }) => file))].reduce((sum, file) => sum + file.size, 0);
    await context.reserve(100e6 + files * 3 + largest * 35, 'build');
    const target = await PDFDocument.create();
    // Copying all pages of a file in one call shares its fonts and pictures.
    const copied = new Map<PageSource, Awaited<ReturnType<PDFDocument['copyPages']>>[number]>();
    const byFile = Map.groupBy(pages.filter((p) => p.page !== undefined), (p) => p.file);
    let done = 0;
    for (const [file, sources] of byFile) {
      const document = await open(file, sources[0]!.password);
      const result = await target.copyPages(document, sources.map((p) => p.page!));
      sources.forEach((source, i) => copied.set(source, result[i]!));
      context.progress((done += sources.length) / pages.length / 2);
    }
    for (const [i, source] of pages.entries()) {
      const page = copied.get(source);
      if (page) {
        target.addPage(page);
        if (source.rotate) page.setRotation(degrees((page.getRotation().angle + source.rotate) % 360));
      } else {
        const picture = await embedPicture(target, source.file);
        const margin = (options.margin / 25.4) * 72;
        // Pictures count as 96 pixels per inch, like on screen.
        let [width, height] = [picture.width * 0.75 + margin * 2, picture.height * 0.75 + margin * 2];
        if (options.paper !== 'fit') {
          [width, height] = papers[options.paper];
          if (picture.width > picture.height) [width, height] = [height, width];
        }
        const box = [Math.max(1, width - margin * 2), Math.max(1, height - margin * 2)] as const;
        const scale = Math.min(box[0] / picture.width, box[1] / picture.height);
        const size = { width: picture.width * scale, height: picture.height * scale };
        const added = target.addPage([width, height]);
        added.drawImage(picture, { ...size, x: (width - size.width) / 2, y: (height - size.height) / 2 });
        if (source.rotate) added.setRotation(degrees(source.rotate));
      }
      context.progress(0.5 + (i + 1) / pages.length / 2);
    }
    if (options.password) target.encrypt({ userPassword: options.password, ownerPassword: options.password });
    return pdfBlob(await target.save({ useObjectStreams: true }));
  },

  async compress(context: Context, file: File, password: string | undefined, options: CompressOptions) {
    const doc = await open(file, password);
    const pictures = findPictures(doc);
    await context.reserve(100e6 + file.size * 4 + Math.max(0, ...pictures.map(({ pixels }) => pixels)) * 35, 'compress');
    const longest = Math.max(...doc.getPages().map((p) => Math.max(p.getWidth(), p.getHeight())));
    const rust = await loadRust();
    let last: ImageData | undefined;
    let round = 0;

    const attempt = async (quality: number, scale: number) => {
      // A picture never needs more pixels than a full page at the chosen density.
      const limit = Math.max(64, (longest / 72) * options.dpi * scale);
      const replaced: [PDFRef, PDFObject][] = [];
      for (const [i, picture] of pictures.entries()) {
        last = await picture.load().catch(() => undefined);
        if (!last) continue;
        const shrink = Math.min(1, limit / Math.max(last.width, last.height));
        const [width, height] = [Math.max(1, Math.round(last.width * shrink)), Math.max(1, Math.round(last.height * shrink))];
        if (shrink < 1) {
          const small = rust.resize(bytesOf(last), last.width, last.height, width, height, 'lanczos');
          last = new ImageData(new Uint8ClampedArray(small.buffer as ArrayBuffer), width, height);
        }
        const jpeg = await encodeStill(last, 'jpeg', { quality, lossless: false, effort: 'balanced', colors: 256, dither: 1, background: '#ffffff' });
        if (jpeg.length < picture.size) {
          const dict = picture.dict.clone(doc.context);
          dict.set(PDFName.of('Width'), PDFNumber.of(width));
          dict.set(PDFName.of('Height'), PDFNumber.of(height));
          dict.set(PDFName.of('Filter'), PDFName.of('DCTDecode'));
          dict.set(PDFName.of('ColorSpace'), PDFName.of('DeviceRGB'));
          dict.set(PDFName.of('Length'), PDFNumber.of(jpeg.length));
          dict.delete(PDFName.of('DecodeParms'));
          replaced.push([picture.ref, PDFRawStream.of(dict, jpeg)]);
        }
        const share = (i + 1) / pictures.length;
        context.progress(options.mode === 'size' ? 1 - 0.75 ** (round + share) : share);
      }
      round++;
      const originals = replaced.map(([ref]) => [ref, doc.context.lookup(ref)!] as const);
      for (const [ref, stream] of replaced) doc.context.assign(ref, stream);
      const bytes = await doc.save({ useObjectStreams: true });
      // Put the originals back so the next attempt starts from full quality.
      for (const [ref, stream] of originals) doc.context.assign(ref, stream);
      return { size: bytes.length, value: bytes };
    };

    let bytes: Uint8Array;
    let fits = true;
    if (options.mode === 'size') {
      const best = await fitSize(inTurn(attempt), options.target * 1e6, { low: 35, high: 90, mayShrink: pictures.length > 0 });
      ({ fits, value: bytes } = best);
    } else {
      ({ value: bytes } = await attempt(options.quality, 1));
    }
    // Already compact files can grow slightly; the original is the better result.
    const unchanged = bytes.length >= file.size;
    return { blob: unchanged ? new Blob([file], { type: 'application/pdf' }) : pdfBlob(bytes), fits: fits || unchanged && file.size <= options.target * 1e6, unchanged, pictures: pictures.length };
  },
});

export type PdfWorker = typeof handlers;
