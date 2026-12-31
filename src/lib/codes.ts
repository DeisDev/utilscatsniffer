import type { ReadResult, WriteInputBarcodeFormat } from 'zxing-wasm/full';

export const codeKinds = ['QRCode', 'DataMatrix', 'Aztec', 'PDF417', 'Code128', 'Code39', 'EAN13', 'EAN8', 'UPCA', 'ITF'] as const satisfies readonly WriteInputBarcodeFormat[];
export type CodeKind = (typeof codeKinds)[number];

let ready: Promise<typeof import('zxing-wasm/full')> | undefined;

function load() {
  return (ready ??= Promise.all([import('zxing-wasm/full'), import('zxing-wasm/full/zxing_full.wasm?url')]).then(([zxing, { default: url }]) => {
    // It would be loaded from another site otherwise.
    zxing.prepareZXingModule({ overrides: { locateFile: (path: string, prefix: string) => (path.endsWith('.wasm') ? url : prefix + path) } });
    return zxing;
  }));
}

export interface CodeOptions {
  kind: CodeKind;
  /** How much of a QR code may be damaged. */
  level: 'L' | 'M' | 'Q' | 'H';
  border: boolean;
  /** Wanted width in pixels. Squares stay whole, so the result can be a bit smaller. */
  size: number;
}

/** Draws a code, or gives nothing when the text does not fit its kind. */
export async function makeCode(text: string, { kind, level, border, size }: CodeOptions): Promise<{ svg: Blob; png: Blob; width: number; height: number } | undefined> {
  const { writeBarcode } = await load();
  const options = { format: kind, options: kind === 'QRCode' ? `ecLevel=${level}` : '', addQuietZones: border, addHRT: false } as const;
  const small = await writeBarcode(text, { ...options, scale: 1 });
  if (small.error || !small.image) return undefined;
  const { width } = await createImageBitmap(small.image);
  const large = await writeBarcode(text, { ...options, scale: Math.max(1, Math.floor(size / width)) });
  if (!large.image) return undefined;
  const picture = await createImageBitmap(large.image);
  return { svg: new Blob([large.svg], { type: 'image/svg+xml' }), png: large.image, width: picture.width, height: picture.height };
}

export async function readCodes(source: Blob | ImageData): Promise<{ kind: string; text: string }[]> {
  const { readBarcodes } = await load();
  let image: Blob | ImageData = source;
  if (source instanceof Blob) {
    // The browser knows more picture formats than the reader does.
    const bitmap = await createImageBitmap(source);
    const scale = Math.min(1, 3000 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const context = canvas.getContext('2d')!;
    // Transparent codes need a light background.
    context.fillStyle = 'white';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    image = context.getImageData(0, 0, canvas.width, canvas.height);
  }
  const found: ReadResult[] = await readBarcodes(image, { tryHarder: true, maxNumberOfSymbols: 50 });
  return found.filter(({ isValid }) => isValid).map(({ format, text }) => ({ kind: format, text }));
}

/** The text phones understand as a Wi-Fi login. */
export function wifiText(name: string, password: string, hidden: boolean): string {
  const escape = (text: string) => text.replace(/[\\;,:"]/g, '\\$&');
  return `WIFI:T:${password ? 'WPA' : 'nopass'};S:${escape(name)};${password ? `P:${escape(password)};` : ''}${hidden ? 'H:true;' : ''};`;
}
