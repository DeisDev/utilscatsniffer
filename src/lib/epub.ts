import { createArchive } from './archive';
import { resolve, Unzip } from './unzip';

const escape = (text: string) => text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

const page = (title: string, body: string, language: string) =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE html>\n<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${language}" lang="${language}">\n<head><title>${escape(title)}</title><link rel="stylesheet" type="text/css" href="style.css"/></head>\n<body>${body}</body>\n</html>\n`;

const style =
  'body{margin:5%;line-height:1.4}h1,h2,h3{line-height:1.2;page-break-after:avoid}img{max-width:100%;height:auto}table{border-collapse:collapse}td,th{border:1px solid #888;padding:.2em .4em}pre{white-space:pre-wrap}\n';

/** Makes an e-book with one chapter per main heading. Pictures must be data addresses. */
export async function writeEpub(source: Document, title: string, onProgress?: (value: number) => void): Promise<Blob> {
  const { body } = source;
  const language = source.documentElement.lang || 'en';
  const files: { path: string; file: File }[] = [];
  const manifest: string[] = [];
  const add = (path: string, content: BlobPart) => files.push({ path, file: new File([content], path) });
  add('mimetype', 'application/epub+zip');
  add('META-INF/container.xml', '<?xml version="1.0"?>\n<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>\n');
  add('OEBPS/style.css', style);

  for (const [i, image] of [...body.querySelectorAll('img')].entries()) {
    const src = image.getAttribute('src') ?? '';
    const type = /^data:(image\/[\w+.-]+)/.exec(src)?.[1];
    if (!type) {
      image.remove();
      continue;
    }
    const name = `image-${i + 1}.${type.slice(6).replace('jpeg', 'jpg').replace('svg+xml', 'svg')}`;
    add(`OEBPS/${name}`, await (await fetch(src)).blob());
    manifest.push(`<item id="i${i + 1}" href="${name}" media-type="${type}"/>`);
    image.setAttribute('src', name);
    image.alt ||= '';
  }

  // A single main heading is the title of the book, so chapters start at the next level.
  const level = body.querySelectorAll('h1').length > 1 ? 'H1' : body.querySelector('h2') ? 'H2' : 'H1';
  const chapters: { name: string; nodes: Node[] }[] = [];
  for (const node of [...body.childNodes]) {
    if ((node as Element).tagName === level) chapters.push({ name: node.textContent?.trim() || title, nodes: [] });
    else if (!chapters.length) {
      if (!node.textContent?.trim() && !(node as Element).querySelector?.('img')) continue;
      chapters.push({ name: title, nodes: [] });
    }
    chapters.at(-1)!.nodes.push(node);
  }
  if (!chapters.length) chapters.push({ name: title, nodes: [] });
  const serializer = new XMLSerializer();
  chapters.forEach(({ name, nodes }, i) =>
    add(`OEBPS/chapter-${i + 1}.xhtml`, page(name, nodes.map((node) => serializer.serializeToString(node)).join('').replaceAll(' xmlns="http://www.w3.org/1999/xhtml"', ''), language)),
  );
  const links = chapters.map(({ name }, i) => `<li><a href="chapter-${i + 1}.xhtml">${escape(name)}</a></li>`).join('');
  add('OEBPS/nav.xhtml', page(title, `<nav epub:type="toc"><h1>${escape(title)}</h1><ol>${links}</ol></nav>`, language));
  const id = `urn:uuid:${crypto.randomUUID()}`;
  // Older readers only know this list of chapters.
  const points = chapters.map(({ name }, i) => `<navPoint id="n${i + 1}" playOrder="${i + 1}"><navLabel><text>${escape(name)}</text></navLabel><content src="chapter-${i + 1}.xhtml"/></navPoint>`).join('');
  add('OEBPS/toc.ncx', `<?xml version="1.0" encoding="UTF-8"?>\n<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><head><meta name="dtb:uid" content="${id}"/></head><docTitle><text>${escape(title)}</text></docTitle><navMap>${points}</navMap></ncx>\n`);
  add(
    'OEBPS/content.opf',
    `<?xml version="1.0" encoding="UTF-8"?>\n<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">${id}</dc:identifier><dc:title>${escape(title)}</dc:title><dc:language>${language}</dc:language><meta property="dcterms:modified">${new Date().toISOString().slice(0, 19)}Z</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/><item id="css" href="style.css" media-type="text/css"/>${chapters.map((_, i) => `<item id="c${i + 1}" href="chapter-${i + 1}.xhtml" media-type="application/xhtml+xml"/>`).join('')}${manifest.join('')}</manifest><spine toc="ncx">${chapters.map((_, i) => `<itemref idref="c${i + 1}"/>`).join('')}</spine></package>\n`,
  );
  const zip = await createArchive(files, { format: 'zip', level: 6, password: '' }, { onProgress });
  return zip.slice(0, undefined, 'application/epub+zip');
}

const dataUrl = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });

/** All chapters of an e-book as one document. */
export async function readEpub(file: Blob): Promise<string> {
  const zip = await Unzip.open(file);
  const root = (await zip.xml('META-INF/container.xml')).querySelector('rootfile')!.getAttribute('full-path')!;
  const book = await zip.xml(root);
  const items = new Map([...book.querySelectorAll('manifest > item')].map((item) => [item.getAttribute('id'), item]));
  const parts: string[] = [];
  for (const reference of book.querySelectorAll('spine > itemref')) {
    const item = items.get(reference.getAttribute('idref'));
    const path = item && resolve(root, decodeURIComponent(item.getAttribute('href') ?? ''));
    if (!path || !zip.has(path)) continue;
    const chapter = new DOMParser().parseFromString(await zip.text(path), 'text/html');
    for (const image of chapter.querySelectorAll('img')) {
      const source = resolve(path, decodeURIComponent(image.getAttribute('src') ?? ''));
      const type = [...items.values()].find((other) => resolve(root, decodeURIComponent(other.getAttribute('href') ?? '')) === source)?.getAttribute('media-type');
      if (zip.has(source)) image.src = await dataUrl(await zip.blob(source, type ?? 'image/png'));
      else image.remove();
    }
    parts.push(chapter.body.innerHTML);
  }
  return parts.join('\n');
}
