/** Reads and writes data files such as JSON and YAML. */
import { XMLBuilder, XMLParser, XMLValidator } from 'fast-xml-parser';
import { parse as parseToml, stringify as writeToml } from 'smol-toml';
import { parseAllDocuments, stringify as writeYaml } from 'yaml';
import { compare, type CompareOptions } from '../lib/compare';
import type { DataFormat, DataOptions } from '../lib/data-options';
import { CodedError, serve, type Context } from '../lib/rpc';

type Data = Record<string, unknown>;

const isObject = (value: unknown): value is Data => typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof Date);

/** Points at the line with the mistake, when the parser says which one. */
function mistake(line?: number): CodedError {
  return line ? new CodedError('syntaxLine', String(line)) : new CodedError('syntax');
}

const { rawJSON } = JSON as unknown as { rawJSON?: (text: string) => unknown };

/** Numbers that JavaScript would round keep every digit. */
function readJson(text: string, exact: boolean): unknown {
  try {
    if (!/\d{16}|\d[eE.]\d/.test(text)) return JSON.parse(text);
    return JSON.parse(text, ((_key: string, value: unknown, { source }: { source?: string } = {}) => {
      if (typeof value !== 'number' || !source || String(value) === source) return value;
      if (exact && rawJSON) return rawJSON(source);
      return /^-?\d+$/.test(source) ? BigInt(source) : value;
    }) as (key: string, value: unknown) => unknown);
  } catch {
    throw mistake(brokenLine(text));
  }
}

/** The line where JSON stops making sense. Not every browser tells. */
function brokenLine(text: string): number {
  const token = /\s*(?:([{}[\],:])|("(?:[^"\\\x00-\x1f]|\\(?:["\\/bfnrt]|u[\da-f]{4}))*")|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:e[+-]?\d+)?|true|false|null)/iy;
  const open: string[] = [];
  let want: 'value' | 'key' | 'colon' | 'next' = 'value';
  /** Right after an opening bracket, which may close again at once. */
  let fresh = false;
  let end = 0;
  for (let match = token.exec(text); match; match = token.exec(text)) {
    const [, sign, string] = match;
    const inside = open.at(-1);
    if (sign === '}' || sign === ']') {
      if (inside !== (sign === '}' ? '{' : '[') || (want !== 'next' && !fresh)) break;
      open.pop();
      want = 'next';
    } else if (want === 'value' && (sign === '{' || sign === '[')) {
      open.push(sign);
      want = sign === '{' ? 'key' : 'value';
    } else if (want === 'value' && !sign) want = 'next';
    else if (want === 'key' && string) want = 'colon';
    else if (want === 'colon' && sign === ':') want = 'value';
    else if (want === 'next' && sign === ',' && inside) want = inside === '{' ? 'key' : 'value';
    else break;
    fresh = sign === '{' || sign === '[';
    end = token.lastIndex;
  }
  return (text.slice(0, end) + /^\s*/.exec(text.slice(end))![0]).split('\n').length;
}

const readLines = (text: string, exact: boolean) =>
  text.split(/\r?\n/).flatMap((line, i) => {
    if (!line.trim()) return [];
    try {
      return [readJson(line, exact)];
    } catch {
      throw mistake(i + 1);
    }
  });

function readYaml(text: string) {
  const documents = parseAllDocuments(text, { intAsBigInt: false });
  if (!Array.isArray(documents)) return [];
  for (const { errors } of documents) if (errors[0]) throw mistake(errors[0].linePos?.[0].line);
  return documents;
}

const xmlSettings = { ignoreAttributes: false, attributeNamePrefix: '@', textNodeName: '#text', commentPropName: '#comment', cdataPropName: '#cdata' } as const;

function checkXml(text: string) {
  const checked = XMLValidator.validate(text);
  if (checked !== true) throw mistake(checked.err.line);
}

/** Splits CSV or TSV into cells. Quotes may hold separators and line breaks. */
function readCsv(text: string): Data[] {
  const first = text.slice(0, (text.indexOf('\n') + 1 || text.length + 1) - 1);
  const separator = [',', ';', '\t', '|'].map((sign) => [sign, first.split(sign).length] as const).reduce((best, next) => (next[1] > best[1] ? next : best))[0];
  const rows: string[][] = [[]];
  let at = text.startsWith('\ufeff') ? 1 : 0;
  while (at < text.length) {
    let cell = '';
    if (text[at] === '"') {
      for (at++; at < text.length; at++) {
        const end = text.indexOf('"', at);
        if (end < 0) throw mistake(rows.length);
        cell += text.slice(at, end);
        at = end + 1;
        if (text[at] !== '"') break;
        cell += '"';
      }
    }
    const start = at;
    while (at < text.length && text[at] !== separator && text[at] !== '\n') at++;
    cell += text.slice(start, at).replace(/\r$/, '');
    rows.at(-1)!.push(cell);
    if (text[at] === '\n' && at + 1 < text.length) rows.push([]);
    at++;
  }
  const names = rows.shift() ?? [];
  return rows.filter((row) => row.length > 1 || row[0]).map((row) => Object.fromEntries(names.map((name, i) => [name || String(i + 1), number(row[i] ?? '')])));
}

/** Text that is written like a number becomes one. Codes such as 007 stay text. */
const number = (text: string): string | number => (/^-?(0|[1-9]\d{0,14})(\.\d+)?$/.test(text) && String(Number(text)) === text ? Number(text) : text);

function writeCsv(data: unknown): string {
  // A list inside a single entry is the table.
  const inner = isObject(data) && Object.keys(data).length === 1 ? Object.values(data)[0] : data;
  const list = Array.isArray(inner) ? inner : [data];
  const rows = list.map((row) => (isObject(row) ? row : { value: row }));
  const names = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  const cell = (value: unknown) => {
    const text = value === null || value === undefined ? '' : typeof value === 'object' ? writeJson(value) : String(value);
    return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  };
  return [names.map(cell).join(','), ...rows.map((row) => names.map((name) => cell((row as Data)[name])).join(','))].join('\r\n') + '\r\n';
}

const writeJson = (data: unknown, indent?: string | number) => JSON.stringify(data, (_key, value: unknown) => (typeof value === 'bigint' ? (rawJSON?.(String(value)) ?? String(value)) : value), indent);

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (!isObject(value) || Object.getPrototypeOf(value) !== Object.prototype) return value;
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, inner]) => [key, sorted(inner)]));
}

/** TOML has no way to say that something is empty, so those entries are left out. */
function withoutNull(value: unknown): unknown {
  if (Array.isArray(value)) return value.filter((inner) => inner !== null).map(withoutNull);
  if (!isObject(value) || Object.getPrototypeOf(value) !== Object.prototype) return value;
  return Object.fromEntries(Object.entries(value).filter(([, inner]) => inner !== null).map(([key, inner]) => [key, withoutNull(inner)]));
}

function detect(text: string, extension: string): DataFormat {
  const byName = ({ json: 'json', yaml: 'yaml', yml: 'yaml', toml: 'toml', xml: 'xml', csv: 'csv', tsv: 'csv', tab: 'csv', jsonl: 'jsonl', ndjson: 'jsonl' } as const)[extension];
  if (byName) return byName;
  const start = text.trimStart();
  if (start.startsWith('<')) return 'xml';
  const lines = start.split(/\r?\n/, 20).filter((line) => line.trim() && !line.trim().startsWith('#'));
  // A TOML heading such as [server] looks like the start of a JSON list.
  if (lines.some((line) => /^\s*[\w."'-]+\s*=\s*\S/.test(line)) && !start.startsWith('{')) return 'toml';
  if (/^[[{]/.test(start)) {
    const whole = (line: string) => {
      try {
        return isObject(JSON.parse(line));
      } catch {
        return false;
      }
    };
    return lines.length > 1 && whole(lines[0]!) && whole(lines[1]!) ? 'jsonl' : 'json';
  }
  const separators = lines.map((line) => line.split(/[,;\t]/).length);
  if (lines.length > 1 && separators[0]! > 1 && separators.every((count) => count === separators[0])) return 'csv';
  return 'yaml';
}

const handlers = serve({
  async convert(_: Context, source: Blob, extension: string, { from: wanted, to, indent, sort }: DataOptions): Promise<{ blob: Blob; from: DataFormat }> {
    const text = await source.text();
    const from = wanted === 'auto' ? detect(text, extension) : wanted;
    const done = (made: string) => ({ blob: new Blob([made.endsWith('\n') ? made : `${made}\n`], { type: 'text/plain' }), from });
    const spaces = indent === 'tab' ? '\t' : ' '.repeat(indent);

    // Going through plain values would lose comments and the order of XML.
    if (from === to && !sort) {
      if (from === 'xml') {
        checkXml(text);
        const settings = { ...xmlSettings, preserveOrder: true, processEntities: false } as const;
        const parsed: unknown = new XMLParser({ ...settings, parseTagValue: false, trimValues: true }).parse(text);
        return done(String(new XMLBuilder({ ...settings, format: indent !== 0, indentBy: spaces, suppressEmptyNode: true }).build(parsed)).trimStart());
      }
      if (from === 'yaml') return done(readYaml(text).map((document) => document.toString({ indent: indent === 4 ? 4 : 2, lineWidth: 0 })).join('---\n'));
    }

    let data: unknown;
    if (from === 'json') data = readJson(text, to === 'json' || to === 'jsonl');
    else if (from === 'jsonl') data = readLines(text, to === 'json' || to === 'jsonl');
    else if (from === 'csv') data = readCsv(text);
    else if (from === 'yaml') {
      const documents = readYaml(text).map((document) => document.toJS() as unknown);
      data = documents.length > 1 ? documents : documents[0];
    } else if (from === 'toml') {
      try {
        data = parseToml(text, { integersAsBigInt: 'asNeeded' });
      } catch (error) {
        throw mistake((error as { line?: number }).line);
      }
    } else {
      checkXml(text);
      data = new XMLParser({ ...xmlSettings, numberParseOptions: { leadingZeros: false, hex: false, eNotation: false }, ignoreDeclaration: true }).parse(text);
    }
    if (sort) data = sorted(data);

    if (to === 'json') return done(writeJson(data, spaces) ?? 'null');
    if (to === 'jsonl') return done((Array.isArray(data) ? data : [data]).map((row) => writeJson(row)).join('\n'));
    if (to === 'csv') return done(writeCsv(data));
    if (to === 'yaml') return done(writeYaml(data, { indent: indent === 4 ? 4 : 2, lineWidth: 0 }));
    if (to === 'toml') return done(writeToml((isObject(data) ? withoutNull(data) : { items: withoutNull(data) }) as Data));
    // XML needs exactly one element around everything.
    const entries = isObject(data) ? Object.entries(data) : [];
    const single = entries.length === 1 && !Array.isArray(entries[0]![1]) && !/^[@#]/.test(entries[0]![0]);
    const rooted = single ? data : { root: isObject(data) ? data : { item: data } };
    const body: string = new XMLBuilder({ ...xmlSettings, format: indent !== 0, indentBy: spaces, suppressEmptyNode: true }).build(named(rooted));
    return done(`<?xml version="1.0" encoding="UTF-8"?>\n${body}`);
  },

  async compare(_: Context, before: string, after: string, options: CompareOptions) {
    return compare(before, after, options);
  },
});

/** Element names cannot have spaces or start with a digit. */
function named(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(named);
  if (typeof value === 'bigint') return String(value);
  if (!isObject(value) || Object.getPrototypeOf(value) !== Object.prototype) return value === null ? '' : value;
  return Object.fromEntries(
    Object.entries(value).map(([key, inner]) => {
      const clean = key.replace(/[^\p{L}\p{N}_.:@#-]/gu, '_');
      return [/^[@#\p{L}_]/u.test(clean) ? clean : `_${clean}`, named(inner)];
    }),
  );
}

export type DataWorker = typeof handlers;
