import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { TextItem } from 'pdfjs-dist/types/src/display/api';

interface Line {
  text: string;
  x: number;
  y: number;
  width: number;
  size: number;
}

const escape = (text: string) => text.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!);

/** Joins the pieces of text on a page into lines. */
async function linesOf(document: PDFDocumentProxy, index: number): Promise<Line[]> {
  const page = await document.getPage(index + 1);
  const { items } = await page.getTextContent();
  const lines: Line[] = [];
  let line: Line | undefined;
  for (const item of items as TextItem[]) {
    if (!('str' in item)) continue;
    const [, , , , x, y] = item.transform as number[] as [number, number, number, number, number, number];
    const size = item.height || Math.hypot(item.transform[2], item.transform[3]);
    if (line && Math.abs(line.y - y) < Math.max(size, line.size) * 0.5) {
      const gap = x - (line.x + line.width);
      if (item.str && gap > size * 0.15 && !/\s$/.test(line.text) && !/^\s/.test(item.str)) line.text += gap > size * 2.5 ? '\t' : ' ';
      line.text += item.str;
      line.width = Math.max(line.width, x + item.width - line.x);
      if (item.str.trim()) line.size = Math.max(line.size, size);
    } else if (item.str.trim()) {
      lines.push((line = { text: item.str, x, y, width: item.width, size }));
    }
  }
  page.cleanup();
  return lines;
}

/** Rebuilds paragraphs, headings and lists from the positions of the text, since PDFs do not store them. */
export async function pdfToHtml(document: PDFDocumentProxy, onProgress?: (value: number) => void): Promise<string> {
  const pages: Line[][] = [];
  for (let i = 0; i < document.numPages; i++) {
    pages.push(await linesOf(document, i));
    onProgress?.((i + 1) / document.numPages);
  }
  // The most common size, by letters, is that of ordinary text.
  const letters = new Map<number, number>();
  for (const { size, text } of pages.flat()) letters.set(Math.round(size), (letters.get(Math.round(size)) ?? 0) + text.length);
  const normal = [...letters].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 12;
  const sizes = [...letters.keys()].filter((size) => size > normal * 1.15).sort((a, b) => b - a).slice(0, 3);
  const out: string[] = [];
  let paragraph: { text: string; tag: string; last: Line } | undefined;
  const flush = () => {
    if (paragraph) out.push(`<${paragraph.tag}>${escape(paragraph.text.trim())}</${paragraph.tag}>`);
    paragraph = undefined;
  };
  for (const lines of pages) {
    const right = Math.max(0, ...lines.map(({ x, width }) => x + width));
    for (const line of lines) {
      const rank = sizes.findIndex((size) => Math.round(line.size) >= size);
      const tag = rank >= 0 && line.text.length < 200 ? `h${rank + 1}` : 'p';
      const bullet = /^\s*([•●▪◦‣–-]|\d{1,3}[.)])\s/.test(line.text);
      const last = paragraph?.last;
      const near = last && last.y > line.y ? last.y - line.y < Math.max(line.size, last.size) * 1.9 : !!last && !lines.includes(last);
      // A line that ends early was the end of its paragraph.
      const full = last && last.x + last.width > right - Math.max(40, right * 0.12);
      if (paragraph && last && paragraph.tag === tag && near && !bullet && (full || tag !== 'p') && !line.text.includes('\t')) {
        // Words split at the end of a line belong together again.
        paragraph.text = /[a-zà-ÿ]-$/.test(paragraph.text) && /^[a-zà-ÿ]/.test(line.text) ? paragraph.text.slice(0, -1) + line.text : `${paragraph.text} ${line.text}`;
        paragraph.last = line;
      } else {
        flush();
        paragraph = { text: line.text, tag, last: line };
      }
    }
  }
  flush();
  return out.join('\n');
}
