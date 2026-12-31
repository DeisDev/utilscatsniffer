/** Writes HTML documents as Markdown or plain text. */

const blocks = /^(ADDRESS|ARTICLE|ASIDE|BLOCKQUOTE|BODY|DD|DETAILS|DIV|DL|DT|FIGCAPTION|FIGURE|FOOTER|H[1-6]|HEADER|HR|LI|MAIN|NAV|OL|P|PRE|SECTION|SUMMARY|TABLE|UL)$/;
const isElement = (node: Node): node is HTMLElement => node.nodeType === Node.ELEMENT_NODE;
const isBlock = (node: Node) => isElement(node) && blocks.test(node.tagName);

interface Style {
  inline(element: HTMLElement, inner: string): string;
  text(text: string): string;
  heading(level: number, text: string): string;
  quote(text: string): string;
  code(text: string): string;
  table(rows: string[][]): string;
  bullet: string;
  rule: string;
  lineBreak: string;
}

function inline(node: Node, style: Style): string {
  if (node.nodeType === Node.TEXT_NODE) return style.text((node.textContent ?? '').replace(/[ \t\r\n]+/g, ' '));
  if (!isElement(node) || /^(SCRIPT|STYLE|TEMPLATE|HEAD|TITLE)$/.test(node.tagName)) return '';
  if (node.tagName === 'BR') return style.lineBreak;
  return style.inline(node, [...node.childNodes].map((child) => inline(child, style)).join(''));
}

const tidy = (text: string) => text.replace(/ +/g, ' ').replace(/ ?\n ?/g, (found) => (found.startsWith(' ') ? found.slice(1).trimEnd() + '\n' : '\n')).trim();

function block(element: Element, style: Style): string {
  const parts: string[] = [];
  let run = '';
  const flush = () => {
    if (run.trim()) parts.push(tidy(run));
    run = '';
  };
  for (const node of element.childNodes) {
    if (!isElement(node) || (!isBlock(node) && !node.querySelector('p,div,ul,ol,table,h1,h2,h3,h4,h5,h6,pre,blockquote'))) {
      run += inline(node, style);
      continue;
    }
    flush();
    const { tagName } = node;
    if (/^H[1-6]$/.test(tagName)) {
      const text = tidy([...node.childNodes].map((child) => inline(child, style)).join('')).replaceAll('\n', ' ');
      if (text) parts.push(style.heading(Number(tagName[1]), text));
    } else if (tagName === 'UL' || tagName === 'OL') parts.push(list(node, style));
    else if (tagName === 'PRE') parts.push(style.code(node.textContent ?? ''));
    else if (tagName === 'BLOCKQUOTE') parts.push(style.quote(block(node, style)));
    else if (tagName === 'HR') parts.push(style.rule);
    else if (tagName === 'TABLE') {
      const rows = [...(node as HTMLTableElement).rows].map((row) => [...row.cells].map((cell) => block(cell, style).replace(/\s*\n+\s*/g, ' ')));
      if (rows.length) parts.push(style.table(rows));
    } else parts.push(block(node, style));
  }
  flush();
  return parts.filter(Boolean).join('\n\n');
}

function list(element: HTMLElement, style: Style): string {
  const ordered = element.tagName === 'OL';
  let number = Number(element.getAttribute('start') ?? 1);
  return [...element.children]
    .map((item) => {
      const mark = ordered ? `${number++}. ` : style.bullet;
      const text = item.tagName === 'LI' ? block(item, style) : list(item as HTMLElement, style);
      // Lines after the first line up with the text of the item.
      const indented = text.replace(/\n\n(?=\s*([-•]|\d+\.) )/g, '\n').replaceAll('\n', `\n${' '.repeat(mark.length)}`);
      return mark + indented;
    })
    .join('\n');
}

const wrap = (mark: string, text: string) => {
  const [, before, inner, after] = /^(\s*)([^]*?)(\s*)$/.exec(text)!;
  return inner ? `${before}${mark}${inner}${mark}${after}` : text;
};

export function toMarkdown(body: Element): string {
  const cell = (text = '') => text.replaceAll('|', '\\|');
  const style: Style = {
    text: (text) => text.replace(/[\\`*_[\]<]/g, '\\$&'),
    inline(element, inner) {
      switch (element.tagName) {
        case 'B':
        case 'STRONG':
          return wrap('**', inner);
        case 'I':
        case 'EM':
          return wrap('*', inner);
        case 'S':
        case 'DEL':
          return wrap('~~', inner);
        case 'CODE':
          return wrap('`', element.textContent ?? '');
        case 'SUP':
        case 'SUB':
          return inner && `<${element.tagName.toLowerCase()}>${inner}</${element.tagName.toLowerCase()}>`;
        case 'IMG':
          return `![${element.getAttribute('alt') ?? ''}](${element.getAttribute('src') ?? ''})`;
        case 'A': {
          const target = element.getAttribute('href');
          return target && !target.startsWith('#') && inner.trim() ? `[${inner}](${target})` : inner;
        }
        default:
          return inner;
      }
    },
    heading: (level, text) => `${'#'.repeat(level)} ${text}`,
    quote: (text) => text.replace(/^/gm, '> '),
    code: (text) => `\`\`\`\n${text.replace(/\n$/, '')}\n\`\`\``,
    table(rows) {
      const width = Math.max(...rows.map((row) => row.length));
      const line = (row: string[]) => `| ${Array.from({ length: width }, (_, i) => cell(row[i])).join(' | ')} |`;
      return [line(rows[0]!), `| ${Array(width).fill('---').join(' | ')} |`, ...rows.slice(1).map(line)].join('\n');
    },
    bullet: '- ',
    rule: '---',
    lineBreak: '  \n',
  };
  return `${block(body, style)}\n`;
}

export function toText(body: Element): string {
  const style: Style = {
    text: (text) => text,
    inline: (element, inner) => (element.tagName === 'IMG' ? '' : inner),
    heading: (_, text) => text,
    quote: (text) => text.replace(/^/gm, '    '),
    code: (text) => text.replace(/\n$/, ''),
    table: (rows) => rows.map((row) => row.join('\t')).join('\n'),
    bullet: '• ',
    rule: '----------',
    lineBreak: '\n',
  };
  return `${block(body, style)}\n`;
}
