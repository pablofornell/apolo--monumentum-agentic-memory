// The force layout. The same input always gives the same picture: no chance, no clock, a fixed number of steps.
// Repulsion uses a quadtree (Barnes and Hut), so 5000 nodes need about 10 ms for a step.
import { pack } from "./pack";

export interface ForceInput {
  /** Stable text for each node. Its hash gives the first place. */
  ids: string[];
  radius: Float32Array;
  /** Pairs of indexes. */
  links: Uint32Array;
  /** The group (workspace) of each node. Groups stay side by side. */
  group: Uint16Array;
  groups: number;
  /** Places from before (x, y), or NaN for a new node. With them, the layout only settles again. */
  start?: Float32Array;
}
export const STEPS = 300;
const WARM = 90;
const THETA2 = 0.81;
const PUSH = 46;
/** The pull to the middle of the group. What has links is the core. What has none lies around it. */
const PULL = { linked: 0.08, alone: 0.046 };

export function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  h = Math.imul(h ^ (h >>> 15), 2246822507);
  return (h ^ (h >>> 13)) >>> 0;
}

export class Force {
  readonly pos: Float32Array;
  private v: Float32Array;
  private degree: Uint16Array;
  private anchor: Float32Array;
  private step = 0;
  private steps: number;
  private n: number;
  // The quadtree: four children for each cell. A child below zero is a node: -(index + 2). -1 is empty.
  private kids = new Int32Array(0);
  private mass = new Float32Array(0);
  private cx = new Float32Array(0);
  private cy = new Float32Array(0);
  private size = new Float32Array(0);
  private next: Int32Array;
  /** How strong a node pushes. One without a link pushes less, so many of them stay close together. */
  private charge: Float32Array;
  private members: number[][];
  /** The first cell of each group. Only nodes of one group push each other, so each group is round. */
  private root: Int32Array;

  constructor(private input: ForceInput) {
    const { ids, links, group, groups, start } = input;
    const n = (this.n = ids.length);
    this.pos = new Float32Array(n * 2);
    this.v = new Float32Array(n * 2);
    this.next = new Int32Array(n);
    this.degree = new Uint16Array(n);
    for (let i = 0; i < links.length; i++) this.degree[links[i]!]!++;
    this.charge = Float32Array.from(this.degree, (d) => (d ? 1 : 0.34));
    this.members = Array.from({ length: groups }, () => []);
    group.forEach((g, i) => this.members[g]!.push(i));
    this.root = new Int32Array(groups);
    // Push and pull are equal at this radius, so each group gets the room that it needs.
    const reach = this.members.map((m) => Math.sqrt((m.reduce((q, i) => q + this.charge[i]!, 0) * PUSH) / PULL.alone) + 14);
    this.anchor = Float32Array.from(pack(reach, 1.15, 34).flatMap((d) => [d.x, d.y]));
    // A group that is there already stays at its place.
    if (start)
      this.members.forEach((m, g) => {
        const old = m.filter((i) => Number.isFinite(start[i * 2]!));
        if (old.length) for (const k of [0, 1]) this.anchor[g * 2 + k] = old.reduce((sum, i) => sum + start[i * 2 + k]!, 0) / old.length;
      });
    let known = 0;
    const order = [...ids.keys()].sort((a, b) => +!this.degree[a]! - +!this.degree[b]! || hash(ids[a]!) - hash(ids[b]!) || (ids[a]! < ids[b]! ? -1 : 1));
    const seat = new Uint32Array(groups);
    for (const i of order) {
      const g = group[i]!;
      const k = seat[g]!++;
      const a = k * 2.399963;
      const r = 11 * Math.sqrt(k + 0.5);
      this.pos[i * 2] = this.anchor[g * 2]! + Math.cos(a) * r;
      this.pos[i * 2 + 1] = this.anchor[g * 2 + 1]! + Math.sin(a) * r;
      if (start && Number.isFinite(start[i * 2]!)) {
        this.pos[i * 2] = start[i * 2]!;
        this.pos[i * 2 + 1] = start[i * 2 + 1]!;
        known++;
      }
    }
    // A new node starts beside a node that it has a link with.
    if (start)
      for (let l = 0; l < links.length; l += 2)
        for (const [a, b] of [[links[l]!, links[l + 1]!], [links[l + 1]!, links[l]!]] as const)
          if (!Number.isFinite(start[a * 2]!) && Number.isFinite(start[b * 2]!)) {
            const t = (hash(ids[a]!) % 628) / 100;
            this.pos[a * 2] = start[b * 2]! + Math.cos(t) * 24;
            this.pos[a * 2 + 1] = start[b * 2 + 1]! + Math.sin(t) * 24;
          }
    this.steps = known > n * 0.6 ? WARM : STEPS;
  }
  get done() {
    return this.step >= this.steps;
  }

  tick() {
    const { n, pos, v } = this;
    const { radius, links, group } = this.input;
    const warm = this.steps === WARM ? 0.12 : 1;
    const alpha = warm * 0.001 ** (this.step++ / this.steps);
    this.used = 0;
    this.members.forEach((m, g) => (this.root[g] = this.build(m)));
    for (let c = 0; c < this.used; c++) {
      this.cx[c]! /= this.mass[c]!;
      this.cy[c]! /= this.mass[c]!;
    }
    for (let i = 0; i < n; i++) {
      this.push(i, alpha);
      const g = group[i]!;
      const pull = (this.degree[i] ? PULL.linked : PULL.alone) * alpha;
      v[i * 2]! += (this.anchor[g * 2]! - pos[i * 2]!) * pull;
      v[i * 2 + 1]! += (this.anchor[g * 2 + 1]! - pos[i * 2 + 1]!) * pull;
    }
    for (let l = 0; l < links.length; l += 2) {
      const a = links[l]!;
      const b = links[l + 1]!;
      if (a === b) continue;
      const dx = pos[b * 2]! + v[b * 2]! - pos[a * 2]! - v[a * 2]! || 1e-3;
      const dy = pos[b * 2 + 1]! + v[b * 2 + 1]! - pos[a * 2 + 1]! - v[a * 2 + 1]! || 1e-3;
      const d = Math.sqrt(dx * dx + dy * dy);
      const [da, db] = [this.degree[a]!, this.degree[b]!];
      const k = ((d - (radius[a]! + radius[b]! + 27)) / d) * (alpha / Math.min(da, db)) * 0.9;
      const share = da / (da + db);
      v[b * 2]! -= dx * k * share;
      v[b * 2 + 1]! -= dy * k * share;
      v[a * 2]! += dx * k * (1 - share);
      v[a * 2 + 1]! += dy * k * (1 - share);
    }
    for (let i = 0; i < n * 2; i++) {
      v[i]! *= 0.6;
      pos[i]! += v[i]!;
    }
    separate(pos, radius, 3, 0.7);
  }

  private used = 0;
  private build(members: number[]): number {
    const { pos } = this;
    let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const i of members) {
      const [x, y] = [pos[i * 2]!, pos[i * 2 + 1]!];
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
    const side = Math.max(x1 - x0, y1 - y0, 1) * 1.001;
    const cell = (size: number) => {
      const used = this.used;
      if (used * 4 >= this.kids.length) {
        const cap = Math.max(1024, used * 2);
        const grow = <T extends Int32Array | Float32Array>(old: T, k: number): T => {
          const out = new (old.constructor as new (n: number) => T)(cap * k);
          out.set(old as never);
          return out;
        };
        this.kids = grow(this.kids, 4);
        this.mass = grow(this.mass, 1);
        this.cx = grow(this.cx, 1);
        this.cy = grow(this.cy, 1);
        this.size = grow(this.size, 1);
      }
      this.kids.fill(-1, used * 4, used * 4 + 4);
      this.mass[used] = this.cx[used] = this.cy[used] = 0;
      this.size[used] = size;
      return this.used++;
    };
    const root = cell(side);
    for (const i of members) {
      const [x, y, m] = [pos[i * 2]!, pos[i * 2 + 1]!, this.charge[i]!];
      this.next[i] = -1;
      let at = root;
      let [ox, oy, s] = [x0, y0, side];
      for (let depth = 0; ; depth++) {
        this.mass[at]! += m;
        this.cx[at]! += x * m;
        this.cy[at]! += y * m;
        s /= 2;
        const q = (x >= ox + s ? 1 : 0) + (y >= oy + s ? 2 : 0);
        if (q & 1) ox += s;
        if (q & 2) oy += s;
        const kid = this.kids[at * 4 + q]!;
        if (kid === -1) {
          this.kids[at * 4 + q] = -(i + 2);
          break;
        }
        if (kid >= 0) {
          at = kid;
          continue;
        }
        const other = -kid - 2;
        if (depth > 40) {
          // Two nodes at one place: a chain in place of more cells.
          this.next[i] = other;
          this.kids[at * 4 + q] = -(i + 2);
          break;
        }
        const made = cell(s);
        this.kids[at * 4 + q] = made;
        const [px, py] = [pos[other * 2]!, pos[other * 2 + 1]!];
        const pm = this.charge[other]!;
        this.mass[made] = pm;
        this.cx[made] = px * pm;
        this.cy[made] = py * pm;
        this.kids[made * 4 + (px >= ox + s / 2 ? 1 : 0) + (py >= oy + s / 2 ? 2 : 0)] = kid;
        at = made;
      }
    }
    return root;
  }
  private stack = new Int32Array(512);
  private push(i: number, alpha: number) {
    const { pos, v, kids, mass, cx, cy, size, stack } = this;
    const x = pos[i * 2]!;
    const y = pos[i * 2 + 1]!;
    const strength = PUSH * alpha;
    let top = 0;
    let [fx, fy] = [0, 0];
    stack[top++] = this.root[this.input.group[i]!]!;
    while (top) {
      const c = stack[--top]!;
      const dx = x - cx[c]!;
      const dy = y - cy[c]!;
      const d2 = dx * dx + dy * dy;
      if (size[c]! * size[c]! < THETA2 * d2) {
        const f = (strength * mass[c]!) / d2;
        fx += dx * f;
        fy += dy * f;
        continue;
      }
      for (let q = c * 4; q < c * 4 + 4; q++) {
        const kid = kids[q]!;
        if (kid >= 0) stack[top++] = kid;
        else
          for (let j = -kid - 2; kid !== -1 && j >= 0; j = this.next[j]!) {
            if (j === i) continue;
            let [ex, ey] = [x - pos[j * 2]!, y - pos[j * 2 + 1]!];
            if (!ex && !ey) [ex, ey] = [i < j ? 0.1 : -0.1, (i % 7) / 50];
            const f = (strength * this.charge[j]!) / Math.max(30, ex * ex + ey * ey);
            fx += ex * f;
            fy += ey * f;
          }
      }
    }
    v[i * 2]! += fx;
    v[i * 2 + 1]! += fy;
  }
}

/** Moves nodes that touch away from each other. `gap` is the free space between two of them. */
export function separate(pos: Float32Array, radius: Float32Array, gap: number, power = 1) {
  const n = radius.length;
  let most = 1;
  for (let i = 0; i < n; i++) if (radius[i]! > most) most = radius[i]!;
  const cell = most * 2 + gap;
  const grid = new Map<number, number[]>();
  const key = (x: number, y: number) => (Math.floor(x / cell) + 30_000) * 65_536 + Math.floor(y / cell) + 30_000;
  for (let i = 0; i < n; i++) {
    const k = key(pos[i * 2]!, pos[i * 2 + 1]!);
    const at = grid.get(k);
    if (at) at.push(i);
    else grid.set(k, [i]);
  }
  for (let i = 0; i < n; i++) {
    const [x, y] = [pos[i * 2]!, pos[i * 2 + 1]!];
    for (let gx = -1; gx <= 1; gx++)
      for (let gy = -1; gy <= 1; gy++)
        for (const j of grid.get(key(x + gx * cell, y + gy * cell)) ?? []) {
          if (j <= i) continue;
          const dx = pos[j * 2]! - pos[i * 2]! || 0.01;
          const dy = pos[j * 2 + 1]! - pos[i * 2 + 1]! || 0.01;
          const need = radius[i]! + radius[j]! + gap;
          const d2 = dx * dx + dy * dy;
          if (d2 >= need * need) continue;
          const d = Math.sqrt(d2);
          const m = (((need - d) / d) * power) / 2;
          pos[i * 2]! -= dx * m;
          pos[i * 2 + 1]! -= dy * m;
          pos[j * 2]! += dx * m;
          pos[j * 2 + 1]! += dy * m;
        }
  }
}
