/** Reads "1-3, 5" as page indexes counted from 0, or nothing when it is not valid. */
export function parsePages(text: string, count: number): number[] | undefined {
  const pages: number[] = [];
  for (const part of text.split(',').map((p) => p.trim()).filter(Boolean)) {
    const match = /^(\d+)(?:\s*[-–]\s*(\d+)?)?$/.exec(part);
    if (!match) return undefined;
    const from = Number(match[1]);
    const to = /[-–]/.test(part) ? Number(match[2] ?? count) : from;
    if (from < 1 || to > count || from > to) return undefined;
    for (let page = from; page <= to; page++) pages.push(page - 1);
  }
  return pages.length ? pages : undefined;
}
