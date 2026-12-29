import { describe, expect, it } from "vitest";
import { fitRows, keepRows } from "./fit";

describe("whole rows", () => {
  it("never shows a part of a row", () => {
    expect(fitRows([26, 46, 26], 97)).toBe(2);
    expect(fitRows([26, 46, 26], 98)).toBe(3);
    expect(fitRows([26, 46, 26], 25)).toBe(0);
  });
  it("has no limit of its own, and permits the small error of a browser", () => {
    expect(fitRows([], 100)).toBe(0);
    expect(fitRows([10, 10], 5000)).toBe(2);
    expect(fitRows([28.6, 28.6], 57)).toBe(2);
  });
});

describe("the rows of a log that stay", () => {
  const rows = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => ({ id: from + i }));
  const ids = (r: { kept: { id: number }[] }) => r.kept.map((a) => a.id).sort((a, b) => a - b);
  it("have no hole when new events push old ones out", () => {
    const r = keepRows(rows(21, 100), rows(72, 101), rows(101, 101));
    expect(ids(r)).toEqual(rows(21, 101).map((a) => a.id));
    expect(r.joined).toBe(true);
  });
  it("start again if something is missing between the old and the new ones", () => {
    const r = keepRows(rows(21, 100), rows(171, 200), [...rows(90, 100), ...rows(199, 200)]);
    expect(ids(r)).toEqual(rows(171, 200).map((a) => a.id));
    expect(r.joined).toBe(false);
  });
  it("join with the live events of a burst", () => {
    const r = keepRows(rows(21, 100), rows(131, 160), rows(101, 160));
    expect(ids(r)).toEqual(rows(21, 160).map((a) => a.id));
  });
  it("begin with the first part", () => expect(keepRows([], rows(1, 3), [])).toEqual({ kept: rows(1, 3), joined: true }));
});
