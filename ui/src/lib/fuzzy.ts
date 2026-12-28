// Finds a short text in names: letters in order, better at the start of a word and side by side.
export type Range = [number, number];
export const fold = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

export function match(query: string, name: string): { score: number; ranges: Range[] } | null {
  const q = fold(query).replace(/\s+/g, " ").trim();
  // `fold` can change the length of rare texts. Then the ranges would be wrong, so there are none.
  const text = fold(name);
  const exactRanges = text.length === name.length;
  if (!q) return { score: 0, ranges: [] };
  const at = text.indexOf(q);
  if (at >= 0) {
    const start = at === 0 || /[\s/\-_.]/.test(text[at - 1]!);
    return { score: 1000 - at + (start ? 300 : 0) - text.length * 0.5, ranges: exactRanges ? [[at, at + q.length]] : [] };
  }
  // All words, in any order.
  const parts = q.split(" ");
  if (parts.length > 1) {
    const found = parts.map((p) => text.indexOf(p));
    if (found.every((i) => i >= 0)) {
      const ranges = found.map((i, n): Range => [i, i + parts[n]!.length]).sort((a, b) => a[0] - b[0]);
      return { score: 600 - text.length * 0.5, ranges: exactRanges ? ranges.filter((r, i) => !i || r[0] >= ranges[i - 1]![1]) : [] };
    }
  }
  const ranges: Range[] = [];
  let score = 0;
  let from = 0;
  for (const c of q.replaceAll(" ", "")) {
    const i = text.indexOf(c, from);
    if (i < 0) return null;
    const last = ranges.at(-1);
    if (last && last[1] === i) {
      last[1]++;
      score += 6;
    } else {
      ranges.push([i, i + 1]);
      score += i === 0 || /[\s/\-_.]/.test(text[i - 1]!) ? 5 : -3;
    }
    from = i + 1;
  }
  // Many single letters far from each other are no real hit.
  return score > 0 ? { score: score - text.length * 0.1, ranges: exactRanges ? ranges : [] } : null;
}
