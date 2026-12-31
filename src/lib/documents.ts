/** Reads documents as HTML without LibreOffice, which is far too big for that. */
import { readEpub } from './epub';
import { openPdf } from './pdf';
import { pdfToHtml } from './pdf-text';

const escape = (text: string) => text.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!);

/** Files that become HTML here. Everything else goes through LibreOffice first. */
export const readsAsHtml = (extension: string) => /^(docx|docm|dotx|dotm|md|markdown|txt|text|html?|xhtml|epub|pdf)$/.test(extension);

/** Text in the encodings that text files usually have. */
export async function readText(file: Blob): Promise<string> {
  const bytes = await file.arrayBuffer();
  const [first, second] = new Uint8Array(bytes);
  if (first === 0xff && second === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (first === 0xfe && second === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

export async function readHtml(file: File, extension: string, password: string, onProgress?: (value: number) => void): Promise<Document> {
  let html: string;
  if (/^do[ct][xm]$/.test(extension)) {
    const { default: mammoth } = await import('mammoth/mammoth.browser.min.js');
    ({ value: html } = await mammoth.convertToHtml({ arrayBuffer: await file.arrayBuffer() }, { styleMap: ['u => u', 'strike => s'] }));
  } else if (extension === 'md' || extension === 'markdown') {
    const { marked } = await import('marked');
    html = await marked.parse(await readText(file));
  } else if (extension === 'epub') {
    html = await readEpub(file);
  } else if (extension === 'pdf') {
    const pdf = await openPdf(file, password || undefined);
    try {
      html = await pdfToHtml(pdf, onProgress);
    } finally {
      void pdf.loadingTask.destroy();
    }
  } else if (/^x?html?$/.test(extension)) {
    html = await readText(file);
  } else {
    html = (await readText(file)).split(/\r?\n|\r/).map((line) => `<p>${escape(line) || '<br>'}</p>`).join('\n');
  }
  return clean(html);
}

/** The document stays inert here, but others may open the result, so nothing in it may run or load something. */
function clean(html: string): Document {
  const source = new DOMParser().parseFromString(html, 'text/html');
  for (const element of source.querySelectorAll('script, iframe, frame, object, embed, base, link, meta, template, noscript, form > input, button')) element.remove();
  for (const element of source.querySelectorAll('*')) {
    for (const { name, value } of [...element.attributes]) {
      if (/^on/i.test(name) || (/^(href|src|action|formaction|xlink:href)$/i.test(name) && /^\s*(javascript|vbscript|data:text)/i.test(value))) element.removeAttribute(name);
    }
  }
  return source;
}

const look =
  'body{max-width:46em;margin:2em auto;padding:0 1em;font-family:Calibri,Carlito,sans-serif;line-height:1.45}img{max-width:100%;height:auto}table{border-collapse:collapse}td,th{border:1px solid #999;padding:.2em .5em;vertical-align:top}pre{white-space:pre-wrap}';

/** A complete page. Documents that bring their own styles keep them. */
export function writeHtml(source: Document, title: string): string {
  const styles = [...source.querySelectorAll('style')].map((style) => style.textContent).join('\n');
  const body = source.body.cloneNode(true) as HTMLElement;
  for (const style of body.querySelectorAll('style')) style.remove();
  const language = source.documentElement.lang;
  return `<!DOCTYPE html>\n<html${language ? ` lang="${escape(language)}"` : ''}>\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>${escape(title)}</title>\n<style>${(styles || look).replaceAll('</', '<\\/')}</style>\n</head>\n<body>\n${body.innerHTML}\n</body>\n</html>\n`;
}

/** The page LibreOffice gets. Pictures wider than the paper are made to fit. */
export async function writeForOffice(source: Document, title: string): Promise<Blob> {
  const paper = 620;
  for (const image of source.querySelectorAll('img')) {
    const address = image.getAttribute('src') ?? '';
    const loaded = address.startsWith('data:') ? await fetch(address).then((r) => r.blob()).then(createImageBitmap).catch(() => undefined) : undefined;
    if (!loaded) {
      image.remove();
      continue;
    }
    const wanted = Number(image.getAttribute('width')) || loaded.width;
    const width = Math.min(paper, wanted);
    image.removeAttribute('style');
    image.setAttribute('width', String(Math.round(width)));
    image.setAttribute('height', String(Math.round((loaded.height / loaded.width) * width)));
    loaded.close();
  }
  for (const table of source.querySelectorAll('table:not([border])')) table.setAttribute('border', '1');
  for (const table of source.querySelectorAll('table')) {
    table.setAttribute('cellspacing', '0');
    table.setAttribute('cellpadding', '4');
  }
  const style = 'body,p,li,td,th{font-family:Carlito;font-size:11pt}h1,h2,h3,h4,h5,h6{font-family:Carlito}pre,code{font-family:"Liberation Mono";font-size:10pt}';
  return new Blob([`<!DOCTYPE html><html><head><meta charset="utf-8"><title>${escape(title)}</title><style>${style}</style></head><body>${source.body.innerHTML}</body></html>`], { type: 'text/html' });
}
