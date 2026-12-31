import { t } from './i18n';
import { resolve, type Unzip } from './unzip';

const tag = (node: Document | Element, name: string) => [...node.getElementsByTagNameNS('*', name)];

/** Files a part of an office file points to, by their id. */
async function relations(zip: Unzip, part: string): Promise<{ id: string; type: string; target: string }[]> {
  const path = part.replace(/([^/]+)$/, '_rels/$1.rels');
  if (!zip.has(path)) return [];
  return tag(await zip.xml(path), 'Relationship').map((link) => ({
    id: link.getAttribute('Id') ?? '',
    type: link.getAttribute('Type') ?? '',
    target: resolve(part, link.getAttribute('Target') ?? ''),
  }));
}

function paragraphs(node: Document | Element): string[] {
  return tag(node, 'p')
    .map((paragraph) => [...paragraph.getElementsByTagNameNS('*', '*')].map((part) => (part.localName === 't' ? part.textContent : part.localName === 'br' ? '\n' : '')).join(''))
    .filter((text) => text.trim());
}

/** The text of every slide with its notes. */
export async function slidesText(zip: Unzip): Promise<{ text: string; count: number }> {
  const main = 'ppt/presentation.xml';
  const targets = new Map((await relations(zip, main)).map(({ id, target }) => [id, target]));
  const order = tag(await zip.xml(main), 'sldId').map((slide) => targets.get(slide.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id') ?? ''));
  const slides = order.filter((path) => path !== undefined);
  const parts = await Promise.all(
    slides.map(async (path, i) => {
      const lines = [t('office.slideNumber', { number: i + 1 }), ...paragraphs(await zip.xml(path))];
      const notes = (await relations(zip, path)).find(({ type }) => type.endsWith('/notesSlide'));
      if (notes) {
        // Other shapes on the notes page repeat the slide number.
        const body = tag(await zip.xml(notes.target), 'sp').find((shape) => tag(shape, 'ph').some((kind) => kind.getAttribute('type') === 'body'));
        const text = body ? paragraphs(body) : [];
        if (text.length) lines.push('', t('office.notesHeading'), ...text);
      }
      return lines.join('\n');
    }),
  );
  return { text: `${parts.join('\n\n')}\n`, count: slides.length };
}
