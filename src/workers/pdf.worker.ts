import {
  degrees,
  LineCapStyle,
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFRef,
  rgb,
  StandardFonts,
  type PDFImage,
  type PDFPage,
  type PDFObject,
} from '@cantoo/pdf-lib';
import { CodedError, serve, type Context } from '../lib/rpc';
import { fitSize, inTurn } from '../lib/target';
import { bytesOf, decodeStill, loadRust, sniff } from './decode';
import { encodeStill } from './encode';
import { runAll } from './crew';
import { measure } from './measure';
import type { PictureSource } from './picture';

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

interface Placed {
  page: number;
  /** Place and size as shares of the page as it is shown, from its top left corner. */
  x: number;
  y: number;
  width: number;
  height: number;
}
export type Stamp = Placed &
  (
    | { kind: 'ink'; path: string; boxWidth: number; thickness: number; color: string }
    | { kind: 'text'; text: string; size: number; lineHeight: number; color: string }
    | { kind: 'picture'; picture: Blob }
  );

/** Size of a page as it is shown, which may be turned, and where a point of it is in the file. */
function shownPage(page: PDFPage) {
  const { x, y, width, height } = page.getCropBox();
  const angle = ((page.getRotation().angle % 360) + 360) % 360;
  const turned = angle % 180 !== 0;
  return {
    width: turned ? height : width,
    height: turned ? width : height,
    rotate: degrees(angle),
    at(across: number, down: number) {
      const [a, b] = { 90: [down, across], 180: [1 - across, down], 270: [1 - down, 1 - across] }[angle] ?? [across, 1 - down];
      return { x: x + a! * width, y: y + b! * height };
    },
  };
}

const color = (hex: string) => rgb(...([1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255) as [number, number, number]));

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

interface Picture {
  ref: PDFRef;
  dict: PDFDict;
  size: number;
  pixels: number;
  source: PictureSource;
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

    let source: PictureSource | undefined;
    if (name(filter) === 'DCTDecode') {
      source = { jpeg: object.contents };
    } else if (name(filter) === 'FlateDecode') {
      let params = dict.lookup(PDFName.of('DecodeParms'));
      if (params instanceof PDFArray) params = params.size() ? params.lookup(0) : undefined;
      const predictor = params instanceof PDFDict ? (number(params, 'Predictor') ?? 1) : 1;
      if (predictor !== 1 && predictor < 10) continue;
      source = { deflated: object.contents, width, height, channels, filtered: predictor >= 10 };
    }
    if (source) pictures.push({ ref, dict, size: object.contents.length, pixels: width * height, source });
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

  /** Lays invisible text over a scan, so it can be searched and copied. */
  async addText(context: Context, file: File, isPdf: boolean, password: string | undefined, layers: (Uint8Array | undefined)[]): Promise<Blob> {
    let doc: PDFDocument;
    if (isPdf) {
      await context.reserve(100e6 + file.size * 4, 'text');
      doc = await open(file, password);
    } else {
      const { width, height } = await measure(file, file.name);
      await context.reserve(100e6 + file.size * 3 + width * height * 35, 'text');
      doc = await PDFDocument.create();
      const picture = await embedPicture(doc, file);
      const page = doc.addPage([picture.width * 0.75, picture.height * 0.75]);
      page.drawImage(picture, { x: 0, y: 0, width: page.getWidth(), height: page.getHeight() });
    }
    for (const [i, page] of doc.getPages().entries()) {
      const layer = layers[i];
      if (!layer) continue;
      const [text] = await doc.embedPdf(layer);
      const { at, width, height, rotate } = shownPage(page);
      page.drawPage(text!, { ...at(0, 1), width, height, rotate });
      context.progress((i + 1) / layers.length);
    }
    return pdfBlob(await doc.save({ useObjectStreams: true }));
  },

  /** Puts text, pictures and signatures on pages. */
  async stamp(context: Context, file: Blob, password: string | undefined, stamps: Stamp[]): Promise<Blob> {
    await context.reserve(100e6 + file.size * 4, 'stamp');
    const doc = await open(file, password);
    const helvetica = await doc.embedFont(StandardFonts.Helvetica);
    const pictures = new Map<Blob, PDFImage>();
    for (const stamp of stamps) {
      const page = doc.getPage(stamp.page);
      const shown = shownPage(page);
      const [width, height] = [stamp.width * shown.width, stamp.height * shown.height];
      const { rotate } = shown;
      if (stamp.kind === 'ink') {
        const scale = width / stamp.boxWidth;
        page.drawSvgPath(stamp.path, { ...shown.at(stamp.x, stamp.y), scale, rotate, borderColor: color(stamp.color), borderWidth: stamp.thickness, borderLineCap: LineCapStyle.Round });
      } else if (stamp.kind === 'text') {
        const size = stamp.size * shown.height;
        // The first line starts below the top by the height of its letters.
        const lead = size * stamp.lineHeight;
        for (const [i, line] of stamp.text.split('\n').entries()) {
          const down = stamp.y + (lead * i + (lead - size) / 2 + size * 0.79) / shown.height;
          page.drawText(line, { ...shown.at(stamp.x, down), size, font: helvetica, rotate, color: color(stamp.color) });
        }
      } else {
        let image = pictures.get(stamp.picture);
        if (!image) pictures.set(stamp.picture, (image = await embedPicture(doc, new File([stamp.picture], 'picture.png'))));
        page.drawImage(image, { ...shown.at(stamp.x, stamp.y + stamp.height), width, height, rotate });
      }
    }
    return pdfBlob(await doc.save({ useObjectStreams: true }));
  },

  async compress(context: Context, file: File, password: string | undefined, options: CompressOptions) {
    const doc = await open(file, password);
    const pictures = findPictures(doc);
    const longest = Math.max(...doc.getPages().map((p) => Math.max(p.getWidth(), p.getHeight())));
    // A picture is read at its full size, and written with the pixels that fit the page.
    const largest = Math.max(1, ...pictures.map(({ pixels }) => pixels));
    const each = largest * 14 + Math.min(largest, ((longest / 72) * options.dpi) ** 2) * 30;
    const rest = 100e6 + file.size * 2;
    const room = Math.min(context.memory * 0.7, context.memory - rest);
    const lanes = Math.max(1, Math.min(context.lanes, 8, Math.floor(room / each)));
    await context.reserve(rest + each * lanes, 'compress');
    let round = 0;

    type Replaced = [PDFRef, PDFRawStream][];
    const shrink = async (qualities: number[], scale: number, trial = false, chosen = pictures) => {
      // A picture never needs more pixels than a full page at the chosen density.
      const limit = Math.max(64, (longest / 72) * options.dpi * scale);
      const made = await runAll('shrinkPicture', chosen.length, (i) => [chosen[i]!.source, limit, qualities, trial], {
        lanes,
        onDone: (done) => {
          const share = done / chosen.length;
          context.progress(options.mode === 'size' ? 1 - 0.75 ** (round + share) : share);
        },
      });
      round++;
      return made;
    };
    const attempt = async (quality: number, scale: number): Promise<Replaced> => {
      const made = await shrink([quality], scale);
      return pictures.flatMap((picture, i): Replaced => {
        const small = made[i];
        const jpeg = small?.jpegs[0];
        if (!small || !jpeg || jpeg.length >= picture.size) return [];
        const dict = picture.dict.clone(doc.context);
        dict.set(PDFName.of('Width'), PDFNumber.of(small.width));
        dict.set(PDFName.of('Height'), PDFNumber.of(small.height));
        dict.set(PDFName.of('Filter'), PDFName.of('DCTDecode'));
        dict.set(PDFName.of('ColorSpace'), PDFName.of('DeviceRGB'));
        dict.set(PDFName.of('Length'), PDFNumber.of(jpeg.length));
        dict.delete(PDFName.of('DecodeParms'));
        return [[picture.ref, PDFRawStream.of(dict, jpeg)]];
      });
    };
    const save = async (replaced: Replaced) => {
      for (const [ref, stream] of replaced) doc.context.assign(ref, stream);
      return doc.save({ useObjectStreams: true });
    };

    let bytes: Uint8Array;
    let fits = true;
    if (options.mode === 'size') {
      const sizes = new Map(pictures.map(({ ref, size }) => [ref, size]));
      // Only the pictures change, so the size of the rest is measured once.
      const rest = (await doc.save({ useObjectStreams: true })).length;
      const sizeOf = (replaced: Replaced) => replaced.reduce((sum, [ref, stream]) => sum + stream.getContentsSize() - sizes.get(ref)! + 16, rest);
      const target = options.target * 1e6;
      const encode = async (quality: number, scale: number) => {
        const value = await attempt(quality, scale);
        return { size: sizeOf(value), value };
      };
      // Writing whole pictures takes most of the time, so samples of them show which quality to start with.
      const rehearse = async (qualities: number[], scale: number) => {
        // A few pictures stand for the others of a long document.
        const step = Math.ceil(pictures.length / 12);
        const some = pictures.filter((_, i) => i % step === 0);
        const made = await shrink(qualities, scale, true, some);
        const bytes = (list: Picture[]) => list.reduce((sum, { size }) => sum + size, 0);
        const saved = qualities.map((_, at) => some.reduce((sum, { size }, i) => sum + Math.max(0, size - (made[i] ? made[i].jpegs[at]!.length / made[i].share : size)), 0));
        return saved.map((value) => rest - value * (bytes(pictures) / bytes(some)));
      };
      const best = await fitSize(inTurn(encode), target, { low: 35, high: 90, mayShrink: pictures.length > 0, trials: 3, rehearse: pictures.length ? rehearse : undefined });
      bytes = await save(best.value);
      fits = bytes.length <= target;
    } else {
      bytes = await save(await attempt(options.quality, 1));
    }
    // Already compact files can grow slightly; the original is the better result.
    const unchanged = bytes.length >= file.size;
    return { blob: unchanged ? new Blob([file], { type: 'application/pdf' }) : pdfBlob(bytes), fits: fits || unchanged && file.size <= options.target * 1e6, unchanged, pictures: pictures.length };
  },
});

export type PdfWorker = typeof handlers;
