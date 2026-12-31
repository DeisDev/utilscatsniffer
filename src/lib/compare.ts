/** Finds what changed between two texts, line by line. */
import { diffArrays, diffWordsWithSpace } from 'diff';

export interface CompareOptions {
  ignoreCase: boolean;
  ignoreSpaces: boolean;
}

export interface Part {
  text: string;
  changed: boolean;
}

export interface Row {
  kind: 'same' | 'removed' | 'added';
  /** Line numbers in the first and the second text, counted from 1. */
  before?: number;
  after?: number;
  parts: Part[];
}

/** Unchanged lines far from any change, shown as a count. */
export interface Gap {
  kind: 'gap';
  rows: Row[];
}

const linesOf = (text: string) => {
  const lines = text.split(/\r\n|\r|\n/);
  if (lines.at(-1) === '') lines.pop();
  return lines;
};

export function compare(before: string, after: string, { ignoreCase, ignoreSpaces }: CompareOptions): { rows: Row[]; added: number; removed: number } {
  const key = (line: string) => {
    let text = line;
    if (ignoreSpaces) text = text.trim().replace(/\s+/g, ' ');
    return ignoreCase ? text.toLowerCase() : text;
  };
  const [old, now] = [linesOf(before), linesOf(after)];
  const rows: Row[] = [];
  let [a, b, added, removed] = [0, 0, 0, 0];
  const changes = diffArrays(old.map(key), now.map(key));
  for (let i = 0; i < changes.length; i++) {
    const { count, added: isNew, removed: isOld } = changes[i]!;
    if (!isNew && !isOld) {
      for (let j = 0; j < count; j++) rows.push({ kind: 'same', before: ++a, after: ++b, parts: [{ text: now[b - 1]!, changed: false }] });
      continue;
    }
    const next = changes[i + 1];
    const [gone, come] = isOld ? [count, next?.added ? next.count : 0] : [next?.removed ? next.count : 0, count];
    if (gone && come) i++;
    const [oldRows, newRows]: Row[][] = [[], []];
    for (let j = 0; j < Math.max(gone, come); j++) {
      const [from, to] = [j < gone ? old[a + j]! : undefined, j < come ? now[b + j]! : undefined];
      const words = from !== undefined && to !== undefined && from.length + to.length < 4000 ? diffWordsWithSpace(from, to, { ignoreCase }) : undefined;
      // Lines with little in common are easier to read as a whole.
      const shared = words?.reduce((sum, { value, added, removed }) => sum + (added || removed ? 0 : value.trim().length), 0) ?? 0;
      const close = words && shared * 3 > Math.min(from!.length, to!.length);
      const partsFor = (text: string, side: 'added' | 'removed') =>
        close ? words.filter((word) => word[side] || (!word.added && !word.removed)).map((word) => ({ text: word.value, changed: !!word[side] })) : [{ text, changed: false }];
      if (from !== undefined) oldRows!.push({ kind: 'removed', before: a + j + 1, parts: partsFor(from, 'removed') });
      if (to !== undefined) newRows!.push({ kind: 'added', after: b + j + 1, parts: partsFor(to, 'added') });
    }
    rows.push(...oldRows!, ...newRows!);
    a += gone;
    b += come;
    removed += gone;
    added += come;
  }
  return { rows, added, removed };
}

/** Folds long stretches without changes, except for a few lines next to each change. */
export function fold(rows: Row[], context = 3): (Row | Gap)[] {
  const near = new Uint8Array(rows.length);
  rows.forEach(({ kind }, i) => kind !== 'same' && near.fill(1, Math.max(0, i - context), i + context + 1));
  const folded: (Row | Gap)[] = [];
  for (let i = 0; i < rows.length; ) {
    let end = i;
    while (end < rows.length && !near[end]) end++;
    // The button takes the room of a line or two itself.
    if (end - i > 3) folded.push({ kind: 'gap', rows: rows.slice(i, end) });
    else folded.push(...rows.slice(i, end));
    if (end < rows.length) folded.push(rows[end]!);
    i = end + 1;
  }
  return folded;
}
