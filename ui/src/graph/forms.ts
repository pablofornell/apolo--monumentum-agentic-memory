// The two forms that need no simulation. Both are pure: nodes in, places out.
import { DAY } from "../lib/time";
import { hash, separate } from "./force";
import { pack } from "./pack";

export interface Ring {
  name: string;
  count: number;
  x: number;
  y: number;
  r: number;
}
export interface Lane {
  type: string;
  count: number;
  /** The middle and the width. */
  x: number;
  width: number;
  /** Where an entry of this type expires. `null`: it never does. */
  end: number | null;
  days: number | null;
}
export interface TimeAxis {
  lanes: Lane[];
  /** Ages with a line. */
  marks: { days: number; y: number; text: string }[];
  height: number;
  width: number;
}
export interface Placed {
  pos: Float32Array;
  rings?: Ring[];
  time?: TimeAxis;
}

/** Each group is a round field. What is worth the most is in the middle. The large groups are in the middle too. */
export function clusters(n: { id: string; radius: number; worth: number; group: number }[], names: string[], aspect = 1.4): Placed {
  const pos = new Float32Array(n.length * 2);
  const members: number[][] = names.map(() => []);
  n.forEach((x, i) => members[x.group]!.push(i));
  const discs = members.map((list, g) => {
    list.sort((a, b) => n[b]!.worth - n[a]!.worth || (n[a]!.id < n[b]!.id ? -1 : 1));
    const own = new Float32Array(list.length * 2);
    const radius = Float32Array.from(list, (i) => n[i]!.radius);
    let area = 0;
    list.forEach((i, k) => {
      const a = (n[i]!.radius + 2.2) ** 2;
      const r = Math.sqrt((area + a / 2) * 1.12);
      area += a;
      const t = k * 2.399963;
      own[k * 2] = k ? Math.cos(t) * r : 0;
      own[k * 2 + 1] = k ? Math.sin(t) * r : 0;
    });
    for (let s = 0; s < 14; s++) separate(own, radius, 3);
    let r = 0;
    list.forEach((_, k) => (r = Math.max(r, Math.hypot(own[k * 2]!, own[k * 2 + 1]!) + radius[k]!)));
    return { g, list, own, r: r + 9, x: 0, y: 0 };
  });
  // An empty group has no ring. The name of a group is above it, so two groups need some free height between them.
  const placed = discs.filter((d) => d.list.length);
  pack(placed.map((d) => d.r), aspect, 26).forEach((at, i) => {
    const d = placed[i]!;
    d.x = at.x;
    d.y = at.y;
    d.list.forEach((n, k) => {
      pos[n * 2] = d.x + d.own[k * 2]!;
      pos[n * 2 + 1] = d.y + d.own[k * 2 + 1]!;
    });
  });
  return { pos, rings: placed.map((d) => ({ name: names[d.g]!, count: d.list.length, x: d.x, y: d.y, r: d.r })) };
}

const AGES: [number, string][] = [[0, "now"], [1, "1 day"], [7, "1 week"], [14, "2 weeks"], [30, "1 month"], [60, "2 months"], [90, "3 months"], [180, "6 months"], [365, "1 year"], [730, "2 years"], [1825, "5 years"]];

/**
 * The strata: down is the time since the last use. Each type has its own lane, because each type has its own clock,
 * and a line in the lane shows where its entries leave. New days have more room than old ones.
 */
export function strata(n: { id: string; radius: number; lane: string; fresh: number }[], lanes: string[], life: (type: string) => number | null, now: number, aspect = 1.6): Placed {
  const age = n.map((x) => Math.max(0, (now - x.fresh) / DAY));
  const oldest = Math.max(95, ...age.map((a) => a * 1.04), 0);
  let area = 0;
  for (const x of n) area += (x.radius * 2 + 3) ** 2;
  const height = Math.max(430, Math.sqrt((area * 5.5) / aspect));
  const width = height * aspect;
  const y = (days: number) => (Math.log1p(days / 3) / Math.log1p(oldest / 3)) * height;
  const count = lanes.map((l) => n.reduce((s, x) => s + +(x.lane === l), 0));
  // Each lane has room for its name, and the rest goes to the lanes with more in them.
  const need = lanes.map((l) => n.reduce((s, x) => s + (x.lane === l ? (x.radius * 2 + 3) ** 2 : 0), 0));
  const share = need.map((a) => 0.09 + (0.2 * a) / area);
  const total = share.reduce((a, b) => a + b, 0) || 1;
  let at = -width / 2;
  const out: Lane[] = lanes.map((type, i) => {
    const w = (share[i]! / total) * width;
    const days = life(type);
    const lane = { type, count: count[i]!, x: at + w / 2, width: w, days, end: days === null || days > oldest ? null : y(days) - height / 2 };
    at += w;
    return lane;
  });
  const pos = new Float32Array(n.length * 2);
  lanes.forEach((type, l) => {
    const lane = out[l]!;
    const list = [...n.keys()].filter((i) => n[i]!.lane === type).sort((a, b) => age[a]! - age[b]! || (n[a]!.id < n[b]!.id ? -1 : 1));
    const done: number[] = [];
    const largest = list.reduce((m, i) => Math.max(m, n[i]!.radius), 0);
    for (const i of list) {
      const r = n[i]!.radius;
      const py = y(age[i]!) - height / 2;
      const half = Math.max(0, lane.width / 2 - r - 6);
      const near: number[] = [];
      for (let k = done.length - 1; k >= 0 && py - pos[done[k]! * 2 + 1]! < r + largest + 2; k--) near.push(done[k]!);
      const free = (x: number) => near.every((j) => (pos[j * 2]! - x) ** 2 + (pos[j * 2 + 1]! - py) ** 2 >= (r + n[j]!.radius + 1.6) ** 2);
      const side = hash(n[i]!.id) & 1 ? 1 : -1;
      let x: number | null = null;
      for (let off = 0; off <= half && x === null; off += Math.max(1.5, r * 0.5)) x = free(lane.x + off * side) ? lane.x + off * side : free(lane.x - off * side) ? lane.x - off * side : null;
      // No free place in the lane: it lies on others, at a place that its id gives.
      pos[i * 2] = x ?? lane.x + ((hash(n[i]!.id) % 2001) / 1000 - 1) * half;
      pos[i * 2 + 1] = py;
      done.push(i);
    }
  });
  const marks = AGES.filter(([d]) => d <= oldest).map(([days, text]) => ({ days, text, y: y(days) - height / 2 }));
  return { pos, time: { lanes: out, marks, height, width } };
}
