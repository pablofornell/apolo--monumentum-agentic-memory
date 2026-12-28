// A line diff (Myers), with the changed words of a line that has a partner.
export interface Piece {
  text: string;
  changed: boolean;
}
export type Row =
  | { kind: "same"; old: number; new: number; text: string }
  | { kind: "removed"; old: number; pieces: Piece[] }
  | { kind: "added"; new: number; pieces: Piece[] };
/** `null` in the list is a gap of equal lines that are left out. */
export type Hunk = { skipped: number } | { rows: Row[] };

type Step = { a: number; b: number; kind: "same" | "removed" | "added" };

function steps(a: string[], b: string[]): Step[] {
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const x = a.slice(head, a.length - tail);
  const y = b.slice(head, b.length - tail);
  const out: Step[] = [];
  for (let i = 0; i < head; i++) out.push({ a: i, b: i, kind: "same" });
  for (const s of middle(x, y)) out.push({ a: s.a + head, b: s.b + head, kind: s.kind });
  for (let i = tail; i > 0; i--) out.push({ a: a.length - i, b: b.length - i, kind: "same" });
  return out;
}

/** The cost is about (n + m) × differences. Above a limit, all lines count as changed: correct, only less fine. */
const LIMIT = 1500;
function middle(a: string[], b: string[]): Step[] {
  const n = a.length;
  const m = b.length;
  const plain = (): Step[] => [...a.map((_, i): Step => ({ a: i, b: 0, kind: "removed" })), ...b.map((_, i): Step => ({ a: n, b: i, kind: "added" }))];
  if (!n || !m) return plain();
  const max = Math.min(n + m, LIMIT);
  const off = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  for (let d = 0; d <= max; d++) {
    trace.push(v.slice(off - d - 1, off + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1]! < v[off + k + 1]!) ? v[off + k + 1]! : v[off + k - 1]! + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) x++, y++;
      v[off + k] = x;
      if (x >= n && y >= m) return back(trace, n, m);
    }
  }
  return plain();
}
function back(trace: Int32Array[], n: number, m: number): Step[] {
  const out: Step[] = [];
  let x = n;
  let y = m;
  for (let d = trace.length - 1; d >= 0; d--) {
    const v = trace[d]!;
    const at = (k: number) => v[k + d + 1]!;
    const k = x - y;
    const from = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
    const px = d ? at(from) : 0;
    const py = d ? px - from : 0;
    while (x > px && y > py) out.push({ a: --x, b: --y, kind: "same" });
    if (d) {
      if (x === px) out.push({ a: x, b: --y, kind: "added" });
      else out.push({ a: --x, b: y, kind: "removed" });
    }
  }
  return out.reverse();
}

const words = (s: string) => s.match(/\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu) ?? [];
function pair(a: string, b: string): [Piece[], Piece[]] {
  const x = words(a);
  const y = words(b);
  const s = steps(x, y);
  const kept = s.reduce((n, p) => n + (p.kind === "same" && x[p.a]!.trim() ? x[p.a]!.length : 0), 0);
  // Two lines with nothing in common are not a pair: marks in each word would only be noise.
  if (kept < Math.max(a.trim().length, b.trim().length) * 0.3) return [[{ text: a, changed: false }], [{ text: b, changed: false }]];
  const build = (side: "a" | "b", list: string[], kind: Step["kind"]) => {
    const out: Piece[] = [];
    for (const p of s) {
      if (p.kind !== "same" && p.kind !== kind) continue;
      const changed = p.kind === kind;
      const last = out.at(-1);
      if (last && last.changed === changed) last.text += list[p[side]]!;
      else out.push({ text: list[p[side]]!, changed });
    }
    return out;
  };
  return [build("a", x, "removed"), build("b", y, "added")];
}

export const splitLines = (s: string) => (s === "" ? [] : s.replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n"));

export function diffLines(before: string, after: string): Row[] {
  const a = splitLines(before);
  const b = splitLines(after);
  const out: Row[] = [];
  let gone: number[] = [];
  let come: number[] = [];
  const flush = () => {
    const pairs = gone.map((i, n) => (n < come.length ? pair(a[i]!, b[come[n]!]!) : null));
    gone.forEach((i, n) => out.push({ kind: "removed", old: i + 1, pieces: pairs[n]?.[0] ?? [{ text: a[i]!, changed: false }] }));
    come.forEach((i, n) => out.push({ kind: "added", new: i + 1, pieces: pairs[n]?.[1] ?? [{ text: b[i]!, changed: false }] }));
    gone = [];
    come = [];
  };
  for (const s of steps(a, b)) {
    if (s.kind === "removed") gone.push(s.a);
    else if (s.kind === "added") come.push(s.b);
    else {
      flush();
      out.push({ kind: "same", old: s.a + 1, new: s.b + 1, text: a[s.a]! });
    }
  }
  flush();
  return out;
}

/** Leaves out equal lines that are more than `around` lines from a change. */
export function hunks(rows: Row[], around = 3): Hunk[] {
  const keep = new Uint8Array(rows.length);
  rows.forEach((r, i) => {
    if (r.kind !== "same") keep.fill(1, Math.max(0, i - around), i + around + 1);
  });
  const out: Hunk[] = [];
  for (let i = 0; i < rows.length; ) {
    let j = i;
    while (j < rows.length && keep[j] === keep[i]) j++;
    // A gap of one or two lines costs more room than the lines.
    if (keep[i] || j - i < 3) {
      const last = out.at(-1);
      if (last && "rows" in last) last.rows.push(...rows.slice(i, j));
      else out.push({ rows: rows.slice(i, j) });
    } else out.push({ skipped: j - i });
    i = j;
  }
  // Joins the parts beside a small gap.
  return out.reduce<Hunk[]>((all, h) => {
    const last = all.at(-1);
    if (last && "rows" in last && "rows" in h) last.rows.push(...h.rows);
    else all.push(h);
    return all;
  }, []);
}
export const countChanges = (rows: Row[]) => ({
  added: rows.filter((r) => r.kind === "added").length,
  removed: rows.filter((r) => r.kind === "removed").length,
});
