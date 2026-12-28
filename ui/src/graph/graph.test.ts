import { describe, expect, it } from "vitest";
import { DAY } from "../lib/time";
import { Force, type ForceInput, separate } from "./force";
import { clusters, strata } from "./forms";

const input = (n: number): ForceInput => ({
  ids: Array.from({ length: n }, (_, i) => `e_${i}`),
  radius: new Float32Array(n).fill(5),
  links: Uint32Array.from(Array.from({ length: n }, (_, i) => [i, (i * 7 + 1) % n]).flat()),
  group: Uint16Array.from({ length: n }, (_, i) => i % 3),
  groups: 3,
});
const run = (i: ForceInput) => {
  const f = new Force(i);
  while (!f.done) f.tick();
  return f.pos;
};

describe("the force layout", () => {
  it("gives the same picture each time", () => {
    expect(run(input(120))).toEqual(run(input(120)));
  });
  it("gives real places, also for nodes at one place, one node or none", () => {
    for (const n of [0, 1, 2, 60]) expect(run(input(n)).every(Number.isFinite)).toBe(true);
    expect(run({ ...input(4), start: new Float32Array(8) }).every(Number.isFinite)).toBe(true);
  });
  it("puts linked nodes nearer than others", () => {
    const n = 90;
    const i = { ...input(n), groups: 1, group: new Uint16Array(n) };
    const p = run(i);
    const far = (a: number, b: number) => Math.hypot(p[a * 2]! - p[b * 2]!, p[a * 2 + 1]! - p[b * 2 + 1]!);
    let linked = 0;
    for (let l = 0; l < i.links.length; l += 2) linked += far(i.links[l]!, i.links[l + 1]!) / n;
    let all = 0;
    for (let a = 0; a < n; a++) all += far(a, (a + 31) % n) / n;
    expect(linked).toBeLessThan(all);
  });
  it("keeps the picture when one node is new", () => {
    const old = run(input(100));
    const start = new Float32Array(202).fill(Number.NaN);
    start.set(old);
    const next = run({ ...input(101), links: Uint32Array.from([...input(100).links, 100, 4]), start });
    let moved = 0;
    for (let i = 0; i < 100; i++) moved += Math.hypot(next[i * 2]! - old[i * 2]!, next[i * 2 + 1]! - old[i * 2 + 1]!) / 100;
    let size = 0;
    for (const v of old) size = Math.max(size, Math.abs(v));
    expect(moved).toBeLessThan(size * 0.25);
  });
  it("separates nodes that touch", () => {
    const pos = Float32Array.from([0, 0, 1, 0]);
    for (let i = 0; i < 20; i++) separate(pos, Float32Array.from([5, 5]), 2);
    expect(pos[2]! - pos[0]!).toBeGreaterThan(11.9);
  });
});

describe("clusters", () => {
  const nodes = Array.from({ length: 90 }, (_, i) => ({ id: `${i}`, radius: 3 + (i % 4), worth: (i % 10) / 10, group: i % 4 }));
  const p = clusters(nodes, ["a", "b", "c", "d", "none"]);
  it("has no ring for an empty group, and rings do not touch", () => {
    expect(p.rings!.map((r) => r.name).sort()).toEqual(["a", "b", "c", "d"]);
    p.rings!.forEach((a, i) => p.rings!.slice(i + 1).forEach((b) => expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(a.r + b.r)));
  });
  it("puts each node in its ring", () => {
    nodes.forEach((n, i) => {
      const r = p.rings!.find((x) => x.name === "abcd"[n.group])!;
      expect(Math.hypot(p.pos[i * 2]! - r.x, p.pos[i * 2 + 1]! - r.y)).toBeLessThan(r.r);
    });
  });
});

describe("strata", () => {
  const now = 1e12;
  const life = (t: string) => (t === "step" ? 7 : null);
  const nodes = Array.from({ length: 80 }, (_, i) => ({ id: `${i}`, radius: 4, lane: i % 2 ? "step" : "fact", fresh: now - i * 0.4 * DAY }));
  const p = strata(nodes, ["step", "fact"], life, now);
  it("puts older below, and an expired entry below the line of its lane", () => {
    expect(p.pos[2 * 2 + 1]!).toBeGreaterThan(p.pos[1]!);
    const step = p.time!.lanes[0]!;
    nodes.forEach((n, i) => n.lane === "step" && expect(p.pos[i * 2 + 1]! > step.end!).toBe(i * 0.4 > 7));
    expect(p.time!.lanes[1]!.end).toBeNull();
  });
  it("keeps each node in its lane, without overlap", () => {
    nodes.forEach((n, i) => {
      const lane = p.time!.lanes.find((l) => l.type === n.lane)!;
      expect(Math.abs(p.pos[i * 2]! - lane.x)).toBeLessThan(lane.width / 2);
      for (let j = 0; j < i; j++) expect(Math.hypot(p.pos[i * 2]! - p.pos[j * 2]!, p.pos[i * 2 + 1]! - p.pos[j * 2 + 1]!)).toBeGreaterThan(8);
    });
  });
  it("accepts an empty memory", () => expect(strata([], [], life, now).time!.lanes).toEqual([]));
});
