import { describe, expect, it } from "vitest";
import { bandOf, clockOf, decayOf, nodeLife } from "./clock";
import { ago, DAY, fromDateInput, HOUR, left, span, toDateInput } from "./time";

const NOW = Date.UTC(2026, 11, 27, 12);
const entry = (over: Partial<Parameters<typeof clockOf>[0]>) => ({ type: "note" as const, fresh_from: NOW - 10 * DAY, expires_at: null, expires_on: NOW + 20 * DAY, pinned: false, cited: false, candidate: false, ...over });

describe("time as text", () => {
  it("uses one unit", () => {
    expect([0, 5 * 60_000, 5 * HOUR, DAY, 12.9 * DAY, 100 * DAY, 800 * DAY].map(span)).toEqual(["1 min", "5 min", "5 h", "1 day", "12 days", "3 months", "2 years"]);
  });
  it("knows both directions", () => {
    expect(ago(NOW - 10, NOW)).toBe("now");
    expect(ago(NOW + 5000, NOW)).toBe("now");
    expect(ago(NOW - 2 * DAY, NOW)).toBe("2 days ago");
    expect(left(NOW + 3 * HOUR, NOW)).toBe("3 h left");
    expect(left(NOW - 3 * HOUR, NOW)).toBe("expired 3 h ago");
  });
  it("keeps a date of a person through the form, until the end of that day", () => {
    const at = fromDateInput("2027-02-28")!;
    expect(toDateInput(at)).toBe("2027-02-28");
    expect(new Date(at).getHours()).toBe(23);
    expect(fromDateInput("tomorrow")).toBeNull();
  });
});

describe("the clock", () => {
  it("follows the order of the contract", () => {
    const all = entry({ expires_at: NOW + DAY, pinned: true, cited: true, candidate: true });
    expect(clockOf(all, NOW).rule).toBe("date");
    expect(clockOf({ ...all, expires_at: null }, NOW).rule).toBe("pinned");
    expect(clockOf({ ...all, expires_at: null, pinned: false }, NOW).rule).toBe("cited");
    expect(clockOf(entry({ candidate: true }), NOW).rule).toBe("candidate");
    expect(clockOf(entry({}), NOW)).toMatchObject({ rule: "lifetime", title: "Expires in 20 days" });
    expect(clockOf(entry({ type: "decision", expires_on: null }), NOW)).toMatchObject({ rule: "none", life: null, until: null });
  });
  it("tells the life that is left", () => {
    expect(clockOf(entry({}), NOW).life).toBeCloseTo(2 / 3);
    expect(clockOf(entry({ expires_on: NOW - DAY }), NOW)).toMatchObject({ life: 0, title: "Expired 1 day ago" });
  });
  it("uses the lifetime of the workspace", () => {
    expect(clockOf(entry({ expires_on: null }), NOW, { note: 12 }).title).toBe("Expires in 2 days");
    expect(clockOf(entry({ expires_on: null }), NOW, { note: null }).life).toBeNull();
  });
  it("halves the value", () => {
    expect(decayOf("step", NOW - 7 * DAY, NOW)).toBeCloseTo(0.5);
    expect(decayOf("fact", NOW - 700 * DAY, NOW)).toBe(1);
  });
  it("knows the life of a node", () => {
    const n = { kind: "entry" as const, state: "in_force" as const, fresh_from: NOW - 3.5 * DAY, expires_on: NOW + 3.5 * DAY };
    expect(nodeLife(n, NOW)).toBeCloseTo(0.5);
    expect(nodeLife({ ...n, expires_on: null }, NOW)).toBeNull();
    expect(nodeLife({ ...n, state: "expired" }, NOW)).toBe(0);
    expect(nodeLife({ ...n, kind: "page" }, NOW)).toBeNull();
  });
  it("puts an age in its layer", () => {
    expect([0, 0.9, 1, 6.9, 13, 29, 59, 500].map((d) => bandOf(NOW - d * DAY, NOW))).toEqual([0, 0, 1, 1, 2, 3, 4, 5]);
    expect(bandOf(NOW + 60_000, NOW)).toBe(0);
  });
});
