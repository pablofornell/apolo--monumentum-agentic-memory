import { describe, expect, it } from "vitest";
import { countChanges, diffLines, hunks, type Row, splitLines } from "./diff";

const side = (rows: Row[], which: "removed" | "added") =>
  rows.filter((r) => r.kind === "same" || r.kind === which).map((r) => (r.kind === "same" ? r.text : r.pieces.map((p) => p.text).join("")));

describe("diff", () => {
  it("marks only the words that changed", () => {
    const rows = diffLines("a\nThe limit is 7 days\nz", "a\nThe limit is 14 days\nz");
    expect(rows.map((r) => r.kind)).toEqual(["same", "removed", "added", "same"]);
    expect(rows[2]).toMatchObject({ new: 2, pieces: [{ text: "The limit is ", changed: false }, { text: "14", changed: true }, { text: " days", changed: false }] });
  });
  it("does not mark words in lines with nothing in common", () => {
    expect(diffLines("alpha beta gamma", "one two three four").every((r) => r.kind !== "same" && r.pieces.length === 1 && !r.pieces[0]!.changed)).toBe(true);
  });
  it("handles empty texts", () => {
    expect(diffLines("", "")).toEqual([]);
    expect(countChanges(diffLines("", "x\ny"))).toEqual({ added: 2, removed: 0 });
    expect(countChanges(diffLines("x\ny", ""))).toEqual({ added: 0, removed: 2 });
  });
  it("always gives back both texts", () => {
    let seed = 1;
    const rand = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let i = 0; i < 300; i++) {
      const make = () => Array.from({ length: rand(14) }, () => "abcd"[rand(4)]).join("\n");
      const [a, b] = [make(), make()];
      const rows = diffLines(a, b);
      expect(side(rows, "removed")).toEqual(splitLines(a));
      expect(side(rows, "added")).toEqual(splitLines(b));
    }
  });
  it("stays correct above its limit", () => {
    const a = Array.from({ length: 2000 }, (_, i) => `a${i}`).join("\n");
    const b = Array.from({ length: 2000 }, (_, i) => `b${i}`).join("\n");
    expect(countChanges(diffLines(a, b))).toEqual({ added: 2000, removed: 2000 });
  });
  it("leaves out far lines", () => {
    const a = Array.from({ length: 40 }, (_, i) => `l${i}`);
    const b = a.with(20, "changed");
    const h = hunks(diffLines(a.join("\n"), b.join("\n")));
    expect(h.map((x) => ("skipped" in x ? x.skipped : x.rows.length))).toEqual([17, 8, 16]);
  });
});
