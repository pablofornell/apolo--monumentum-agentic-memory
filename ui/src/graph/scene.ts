// The picture of the graph: places, camera, pointer and drawing. It draws only when something changes.
import type { GraphEdge, GraphNode } from "../api/types";
import { type Colours, css, mix, type Rgb } from "./colours";
import type { Ring, TimeAxis } from "./forms";
import { type Camera, Renderer } from "./renderer";

export interface SceneNode {
  node: GraphNode;
  title: string;
  radius: number;
  life: number | null;
  worth: number;
  /** 1 for something new, 0 after two days. */
  fresh: number;
  colour: Rgb;
}
export interface Decor {
  rings?: Ring[];
  time?: TimeAxis;
  /** 1: nodes grow with the zoom. Less: they grow slower, so they stay visible in a far view. */
  power: number;
}
export interface Events {
  hover(i: number | null, at: { x: number; y: number }): void;
  pick(id: string | null): void;
  open(id: string): void;
}
/** Parts of the view that panels cover. The camera uses the free part. */
export interface Cover {
  left: number;
  right: number;
  top: number;
  bottom: number;
}
const ease = (t: number) => 1 - (1 - t) ** 3;
const smooth = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);
const LINKS = new Set(["contradicts"]);
/** Too narrow for the longest name of a type. */
const narrowLanes = (t: TimeAxis, k: number) => t.lanes.some((l) => l.width * k < 66);
const laneName = (type: string) => (type === "page" ? "pages" : type);

/** The last picture is drawn some more times: WebKitGTK without DMABUF (common with NVIDIA) shows a WebGL picture only with a later one. */
const SETTLE = 3;

export class Scene {
  nodes: SceneNode[] = [];
  private at = new Map<string, number>();
  private pos: Float32Array = new Float32Array(0);
  private from: Float32Array = new Float32Array(0);
  private goal: Float32Array = new Float32Array(0);
  private born: Float32Array = new Float32Array(0);
  private ends = new Uint32Array(0);
  private kinds: GraphEdge["kind"][] = [];
  private near: number[][] = [];
  private order: number[] = [];
  private decor: Decor = { power: 0.7 };
  private fadeDecor = 1;
  private power = 0.7;
  private powerFrom = 0.7;
  private move: { start: number; ms: number } | null = null;
  private flight: { from: Camera; to: Camera; start: number; ms: number } | null = null;
  private camera: Camera = { x: 0, y: 0, k: 1 };
  private pulses: { id: string; start: number; strong: boolean }[] = [];
  private frame = 0;
  private w = 1;
  private h = 1;
  private ratio = 1;
  private gl: Renderer;
  private pen: CanvasRenderingContext2D;
  private wave: CanvasRenderingContext2D;
  /** The picture changed. A pulse alone does not change it, so then only the small layer of the pulses is drawn. */
  private dirty = true;
  private quit = new AbortController();
  private hovered: number | null = null;
  private chosen: string | null = null;
  private matches: Set<string> | null = null;
  private widths = new Map<string, number>();
  private styled = false;
  /** The person moved the camera: then it no longer follows the layout. */
  private free = false;
  cover: Cover = { left: 0, right: 0, top: 0, bottom: 0 };
  still = false;

  constructor(
    private canvas: HTMLCanvasElement,
    private over: HTMLCanvasElement,
    private waves: HTMLCanvasElement,
    private colours: Colours,
    private on: Events,
  ) {
    this.gl = new Renderer(canvas);
    this.pen = over.getContext("2d")!;
    this.wave = waves.getContext("2d")!;
    this.bind();
  }

  // ---- data

  /** New nodes and places. Nodes that were there move from their old place, and new ones appear at their place. */
  show(nodes: SceneNode[], edges: GraphEdge[], places: Float32Array, decor: Decor, ms: number) {
    const old = this.at;
    const [oldPos, oldBorn] = [this.pos, this.born];
    const now = performance.now();
    this.nodes = nodes;
    this.at = new Map(nodes.map((n, i) => [n.node.id, i]));
    this.pos = new Float32Array(nodes.length * 2);
    this.born = new Float32Array(nodes.length);
    nodes.forEach((n, i) => {
      const o = old.get(n.node.id);
      this.pos[i * 2] = o === undefined ? places[i * 2]! : oldPos[o * 2]!;
      this.pos[i * 2 + 1] = o === undefined ? places[i * 2 + 1]! : oldPos[o * 2 + 1]!;
      this.born[i] = o === undefined ? (old.size ? now : now - 1e6) : oldBorn[o]!;
    });
    this.near = nodes.map(() => []);
    const ends: number[] = [];
    this.kinds = [];
    for (const e of edges) {
      const [a, b] = [this.at.get(e.from), this.at.get(e.to)];
      if (a === undefined || b === undefined) continue;
      ends.push(a, b);
      this.kinds.push(e.kind);
      this.near[a]!.push(b);
      this.near[b]!.push(a);
    }
    this.ends = Uint32Array.from(ends);
    // Names: pages first, then what is worth more and has more links.
    const rank = (i: number) => (nodes[i]!.node.kind === "page" ? 3 : 0) + nodes[i]!.worth + Math.min(2, this.near[i]!.length * 0.12) + (nodes[i]!.node.pinned ? 0.6 : 0) - (nodes[i]!.node.state === "in_force" ? 0 : 3);
    const ranks = nodes.map((_, i) => rank(i));
    this.order = [...nodes.keys()].sort((a, b) => ranks[b]! - ranks[a]!);
    if (this.hovered !== null) this.hover(null);
    // The same places as before: only the look can be new, so nothing has to move.
    const same = !this.move && nodes.length === old.size && places.every((v, i) => Math.abs(v - this.pos[i]!) < 0.5);
    this.data();
    this.place(places, decor, same ? 0 : ms);
  }
  /** Other places for the same nodes. */
  place(places: Float32Array, decor: Decor, ms: number) {
    if (decor.rings !== this.decor.rings || decor.time !== this.decor.time) this.fadeDecor = 0;
    this.decor = decor;
    this.styled = false;
    this.from = this.pos.slice();
    this.goal = places;
    this.powerFrom = this.power;
    const quick = this.still || !this.nodes.length ? 0 : ms;
    this.move = { start: performance.now(), ms: quick };
    if (!this.free) this.fit(quick);
    this.ask();
  }
  recolour(colours: Colours, colourOf: (n: SceneNode) => Rgb) {
    this.colours = colours;
    for (const n of this.nodes) n.colour = colourOf(n);
    this.style();
  }
  private data() {
    const d = new Float32Array(this.nodes.length * 4);
    const g = new Float32Array(this.nodes.length);
    this.nodes.forEach((n, i) => {
      const x = n.node;
      const shape = x.kind === "page" ? 1 : x.type === "correction" ? 2 : 0;
      d.set([n.radius, shape + (x.state === "in_force" ? 0 : 4) + (x.candidate ? 8 : 0) + (x.protected ? 16 : 0), n.life ?? -1, n.worth], i * 4);
      g[i] = x.state === "in_force" ? n.fresh : 0;
    });
    this.gl.count = this.nodes.length;
    this.gl.set("data", d);
    this.gl.set("glow", g);
    this.style();
  }
  /** The nodes in the light: the one below the pointer (or the chosen one) with its neighbours, or the matches of a search. */
  private lit(): { core: number | null; set: Set<number> } | null {
    const core = this.hovered ?? (this.chosen !== null ? (this.at.get(this.chosen) ?? null) : null);
    if (core !== null) return { core, set: new Set([core, ...this.near[core]!]) };
    if (this.matches) return { core: null, set: new Set([...this.matches].flatMap((id) => this.at.get(id) ?? [])) };
    return null;
  }
  private style() {
    this.styled = false;
    this.ask();
  }
  private paint(now: number) {
    const { ink, bg, light } = this.colours;
    const lit = this.lit();
    const colour = new Uint8Array(this.nodes.length * 4);
    let growing = false;
    const quiet = this.hovered !== null || this.matches ? 0.13 : 0.32;
    this.nodes.forEach((n, i) => {
      const t = this.still ? 1 : Math.min(1, (now - this.born[i]!) / 700);
      if (t < 1) growing = true;
      const alpha = (lit && !lit.set.has(i) ? quiet : 1) * t;
      colour.set([n.colour[0], n.colour[1], n.colour[2], alpha * 255], i * 4);
    });
    const m = this.ends.length / 2;
    const lines = new Uint8Array(m * 4);
    const width = new Float32Array(m);
    // Many links: each is quieter, so that the picture is not a grey cloud.
    const base = (this.decor.time ? 0.35 : 1) * (light ? 0.46 : 0.42) * Math.min(1, Math.max(0.42, (900 / Math.max(1, m)) ** 0.33));
    const alert = this.colours.type("correction");
    for (let l = 0; l < m; l++) {
      const [a, b] = [this.ends[l * 2]!, this.ends[l * 2 + 1]!];
      const strong = lit !== null && lit.core !== null && (a === lit.core || b === lit.core);
      const gone = this.nodes[a]!.node.state !== "in_force" || this.nodes[b]!.node.state !== "in_force";
      const bad = LINKS.has(this.kinds[l]!);
      const c = bad ? alert : strong ? mix(ink, this.nodes[a === lit!.core ? b : a]!.colour, 0.5) : mix(bg, ink, 0.9);
      const alpha = strong ? 0.85 : (bad ? 0.8 : base * (gone ? 0.5 : 1)) * (lit ? 0.35 : 1);
      lines.set([c[0], c[1], c[2], alpha * 255 * Math.min(1, colour[a * 4 + 3]! / 128 + (lit ? 1 : 0))], l * 4);
      width[l] = strong ? 1.5 : 1;
    }
    this.gl.links = m;
    this.gl.set("colour", colour);
    this.gl.set("lineColour", lines);
    this.gl.set("lineWidth", width);
    this.styled = !growing;
    return growing;
  }

  // ---- what the view asks

  hover(i: number | null, at = { x: 0, y: 0 }) {
    if (i === this.hovered) return;
    this.hovered = i;
    this.over.style.cursor = i === null ? "" : "pointer";
    this.on.hover(i, at);
    this.style();
  }
  choose(id: string | null, look = false) {
    this.chosen = id;
    const i = id === null ? undefined : this.at.get(id);
    if (i !== undefined) this.reveal(i, look);
    this.style();
  }
  match(ids: Set<string> | null) {
    this.matches = ids;
    this.style();
  }
  pulse(ids: string[], strong: boolean) {
    if (this.still) return;
    const start = performance.now();
    ids.slice(0, 40).forEach((id, i) => this.at.has(id) && this.pulses.push({ id, start: start + i * 60, strong }));
    this.ask(false);
  }
  resize(w: number, h: number, ratio: number) {
    const first = this.w === 1;
    Object.assign(this, { w, h, ratio });
    this.over.width = Math.round(w * ratio);
    this.over.height = Math.round(h * ratio);
    this.waves.width = this.over.width;
    this.waves.height = this.over.height;
    if (first || !this.free) this.fit(0);
    this.ask();
  }
  recolourOnly(colours: Colours) {
    this.colours = colours;
    this.style();
  }
  /** All in view. */
  fit(ms = 420) {
    this.free = false;
    const p = this.goal.length ? this.goal : this.pos;
    if (!p.length) return;
    let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
    this.nodes.forEach((n, i) => {
      x0 = Math.min(x0, p[i * 2]! - n.radius);
      x1 = Math.max(x1, p[i * 2]! + n.radius);
      y0 = Math.min(y0, p[i * 2 + 1]! - n.radius);
      y1 = Math.max(y1, p[i * 2 + 1]! + n.radius);
    });
    for (const r of this.decor.rings ?? []) [x0, x1, y0, y1] = [Math.min(x0, r.x - r.r), Math.max(x1, r.x + r.r), Math.min(y0, r.y - r.r - 16), Math.max(y1, r.y + r.r)];
    const t = this.decor.time;
    if (t) [x0, x1, y0, y1] = [-t.width / 2, t.width / 2, -t.height / 2, t.height / 2];
    const { right, bottom } = this.cover;
    // The names of the ages stand before the first lane.
    const left = this.cover.left + (t ? 50 : 0);
    // The names of the lanes stand above the first line, clear of the items on it.
    let top = this.cover.top + (t ? 14 : 0);
    const pad = t ? { x: 16, y: 34 } : { x: 34, y: 34 };
    const scale = () => Math.min(Math.max(60, this.w - left - right - pad.x * 2) / Math.max(1, x1 - x0), Math.max(60, this.h - top - bottom - pad.y * 2) / Math.max(1, y1 - y0), this.nodes.length < 12 ? 1.6 : 2.4);
    // Narrow lanes have diagonal names, which need more height.
    if (t && narrowLanes(t, scale())) top += 44;
    const k = scale();
    const to = { k, x: (x0 + x1) / 2 - (left - right) / 2 / k, y: (y0 + y1) / 2 - (top - bottom) / 2 / k };
    this.fly(to, ms, false);
  }
  zoom(by: number, x = this.w / 2, y = this.h / 2, ms = 160) {
    const c = this.flight?.to ?? this.camera;
    const k = Math.min(9, Math.max(0.04, c.k * by));
    const wx = c.x + (x - this.w / 2) / c.k;
    const wy = c.y + (y - this.h / 2) / c.k;
    this.fly({ k, x: wx - (x - this.w / 2) / k, y: wy - (y - this.h / 2) / k }, ms);
  }
  pan(dx: number, dy: number, ms = 0) {
    const c = this.flight?.to ?? this.camera;
    this.fly({ k: c.k, x: c.x - dx / c.k, y: c.y - dy / c.k }, ms);
  }
  /** The next node in this direction: a neighbour if there is one, else any near node. */
  step(dx: number, dy: number): string | null {
    const from = this.chosen === null ? undefined : this.at.get(this.chosen);
    if (from === undefined) return this.order.length ? this.nodes[this.order[0]!]!.node.id : null;
    const best = (list: Iterable<number>) => {
      let [found, least] = [-1, Infinity];
      for (const i of list) {
        if (i === from) continue;
        const [x, y] = [this.goal[i * 2]! - this.goal[from * 2]!, this.goal[i * 2 + 1]! - this.goal[from * 2 + 1]!];
        const along = x * dx + y * dy;
        const d = Math.hypot(x, y);
        if (along <= d * 0.5) continue;
        const cost = d * (2 - along / d);
        if (cost < least) [found, least] = [i, cost];
      }
      return found;
    };
    const next = best(this.near[from]!);
    const i = next >= 0 ? next : best(this.nodes.keys());
    return i < 0 ? null : this.nodes[i]!.node.id;
  }
  private reveal(i: number, look: boolean) {
    const c = this.flight?.to ?? this.camera;
    const k = look ? Math.max(c.k, 1.1) : c.k;
    const [x, y] = [(this.goal[i * 2]! - c.x) * c.k + this.w / 2, (this.goal[i * 2 + 1]! - c.y) * c.k + this.h / 2];
    const { left, right, top, bottom } = this.cover;
    if (!look && x > left + 40 && x < this.w - right - 40 && y > top + 40 && y < this.h - bottom - 40) return;
    this.fly({ k, x: this.goal[i * 2]! - (left - right) / 2 / k, y: this.goal[i * 2 + 1]! - (top - bottom) / 2 / k }, 420);
  }
  private fly(to: Camera, ms: number, own = true) {
    if (own) this.free = true;
    if (this.still || ms <= 0) {
      this.camera = to;
      this.flight = null;
    } else this.flight = { from: { ...this.camera }, to, start: performance.now(), ms };
    this.ask();
  }

  // ---- drawing

  private settle = 0;
  private ask(picture = true) {
    this.dirty ||= picture;
    if (picture) this.settle = SETTLE;
    this.frame ||= requestAnimationFrame((t) => this.draw(t));
  }
  private draw(now: number) {
    this.frame = 0;
    const waving = this.beat(now);
    if (!this.dirty) return waving ? this.ask(false) : void (this.over.dataset.still = "true");
    let more = false;
    if (this.move) {
      const t = this.move.ms ? Math.min(1, Math.max(0, (now - this.move.start) / this.move.ms)) : 1;
      const e = this.move.ms > 300 ? smooth(t) : t;
      for (let i = 0; i < this.pos.length; i++) this.pos[i] = this.from[i]! + (this.goal[i]! - this.from[i]!) * e;
      this.power = this.powerFrom + (this.decor.power - this.powerFrom) * e;
      const m = this.ends.length / 2;
      const ends = new Float32Array(m * 4);
      for (let l = 0; l < m; l++) {
        const [a, b] = [this.ends[l * 2]! * 2, this.ends[l * 2 + 1]! * 2];
        ends[l * 4] = this.pos[a]!;
        ends[l * 4 + 1] = this.pos[a + 1]!;
        ends[l * 4 + 2] = this.pos[b]!;
        ends[l * 4 + 3] = this.pos[b + 1]!;
      }
      this.gl.set("pos", this.pos);
      this.gl.set("ends", ends);
      if (t >= 1) this.move = null;
      else more = true;
    }
    if (this.flight) {
      const { from, to, start, ms } = this.flight;
      const t = Math.min(1, Math.max(0, (now - start) / ms));
      const e = ease(t);
      const k = from.k * (to.k / from.k) ** e;
      // The middle moves with the zoom, so that the point below the pointer stays there.
      const s = Math.abs(to.k - from.k) < 1e-6 ? e : (1 / from.k - 1 / k) / (1 / from.k - 1 / to.k);
      this.camera = { k, x: from.x + (to.x - from.x) * s, y: from.y + (to.y - from.y) * s };
      if (t >= 1) {
        this.camera = to;
        this.flight = null;
      } else more = true;
    }
    if (this.fadeDecor < 1) {
      this.fadeDecor = this.still ? 1 : Math.min(1, this.fadeDecor + 0.04);
      more = true;
    }
    if (!this.styled && this.paint(now)) more = true;
    this.gl.draw({ camera: this.camera, width: this.w, height: this.h, ratio: this.ratio, ground: this.colours.bg, light: this.colours.light, power: this.power });
    this.write();
    if (more) this.ask();
    else {
      this.dirty = this.settle-- > 0;
      if (this.dirty || waving) this.ask(false);
    }
    this.over.dataset.still = String(!this.dirty);
  }
  private sx = (x: number) => (x - this.camera.x) * this.camera.k + this.w / 2;
  private sy = (y: number) => (y - this.camera.y) * this.camera.k + this.h / 2;
  private size = (i: number) => Math.max(1.3, this.nodes[i]!.radius * this.camera.k ** this.power);

  private write() {
    const { pen: g, w, h } = this;
    const { ink, bg } = this.colours;
    g.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
    g.clearRect(0, 0, w, h);
    const font = getComputedStyle(this.over).fontFamily;
    // What is full: a grid of small cells. 1 is a node, 2 is a text or a page. A name goes only where there is room.
    const C = 5;
    const [gw, gh] = [Math.ceil(w / C), Math.ceil(h / C)];
    const full = new Uint8Array(gw * gh);
    const cells = (x: number, y: number, bw: number, bh: number, on: (i: number) => boolean | void) => {
      const [x0, x1] = [Math.max(0, Math.floor(x / C)), Math.min(gw - 1, Math.floor((x + bw) / C))];
      const [y0, y1] = [Math.max(0, Math.floor(y / C)), Math.min(gh - 1, Math.floor((y + bh) / C))];
      for (let cy = y0; cy <= y1; cy++) for (let cx = x0; cx <= x1; cx++) if (on(cy * gw + cx)) return;
    };
    const block = (x: number, y: number, bw: number, bh: number, what = 2) => cells(x, y, bw, bh, (i) => void (full[i] = Math.max(full[i]!, what)));
    /** The part of a place that nodes cover, or 1 if a text or a page is there. */
    const covered = (x: number, y: number, bw: number, bh: number) => {
      let [n, on, wall] = [0, 0, false];
      cells(x, y, bw, bh, (i) => (n++, full[i] === 2 ? (wall = true) : void (on += full[i]!)));
      return wall ? 1 : on / Math.max(1, n);
    };
    const measure = (text: string) => {
      let v = this.widths.get(text);
      if (v === undefined) this.widths.set(text, (v = g.measureText(text).width));
      return v;
    };
    const { left, right, top } = this.cover;
    g.textBaseline = "middle";

    const time = this.decor.time;
    if (time) {
      g.globalAlpha = this.fadeDecor;
      g.lineWidth = 1;
      const [x0, x1] = [this.sx(-time.width / 2), this.sx(time.width / 2)];
      g.font = `500 10.5px ${font}`;
      for (const m of time.marks) {
        const y = Math.round(this.sy(m.y)) + 0.5;
        g.strokeStyle = css(ink, m.days ? 0.1 : 0.4);
        g.beginPath();
        g.moveTo(Math.max(left, x0), y);
        g.lineTo(Math.min(w - right, x1), y);
        g.stroke();
        const tw = g.measureText(m.text).width;
        const tx = Math.max(left + 8, x0 - tw - 8);
        g.fillStyle = css(bg, 0.86);
        g.fillRect(tx - 3, y - 8, tw + 7, 15);
        g.fillStyle = css(ink, 0.72);
        g.fillText(m.text, tx, y + 0.5);
        block(tx - 4, y - 8, tw + 8, 16);
      }
      const base = this.sy(time.height / 2);
      const slanted = narrowLanes(time, this.camera.k);
      for (const l of time.lanes) {
        const [a, b] = [this.sx(l.x - l.width / 2), this.sx(l.x + l.width / 2)];
        const c = this.colours.type(l.type === "page" ? "page" : l.type);
        if (l.end !== null) {
          // Below this line, entries of this type are gone, if nothing holds them.
          const y = Math.round(this.sy(l.end)) + 0.5;
          g.fillStyle = css(ink, 0.035);
          g.fillRect(a + 3, y, b - a - 6, Math.max(0, base - y));
          g.strokeStyle = css(c, 0.9);
          g.setLineDash([3, 3]);
          g.beginPath();
          g.moveTo(a + 3, y);
          g.lineTo(b - 3, y);
          g.stroke();
          g.setLineDash([]);
          const text = `${l.days} days`;
          const tw = g.measureText(text).width;
          if (b - a > tw + 16) {
            g.fillStyle = css(bg, 0.9);
            g.fillRect(b - tw - 11, y + 3, tw + 6, 14);
            g.fillStyle = css(ink, 0.72);
            g.fillText(text, b - tw - 8, y + 10.5);
            block(b - tw - 11, y, tw + 8, 18);
          }
        }
        // The names stay at the top, also when the picture moves up. In narrow lanes they are diagonal.
        const name = laneName(l.type);
        g.font = `600 11.5px ${font}`;
        const nw = g.measureText(name).width;
        const x = (a + b) / 2;
        if (slanted) {
          const y = Math.max(top + 66, this.sy(-time.height / 2) - 20);
          g.save();
          g.translate(x, y);
          g.rotate(-Math.PI / 3.2);
          g.fillStyle = css(bg, 0.9);
          g.fillRect(-3, -8, nw + 6, 16);
          g.fillStyle = css(ink);
          g.fillText(name, 0, 0);
          g.restore();
        } else {
          const y = Math.max(top + 14, this.sy(-time.height / 2) - 30);
          g.fillStyle = css(bg, 0.9);
          g.fillRect(x - nw / 2 - 5, y - 9, nw + 10, 18);
          g.fillStyle = css(ink);
          g.fillText(name, x - nw / 2, y);
          block(x - nw / 2 - 5, y - 9, nw + 10, 18);
        }
        g.font = `500 10.5px ${font}`;
      }
      g.globalAlpha = 1;
    }
    for (const r of this.decor.rings ?? []) {
      g.globalAlpha = this.fadeDecor;
      const [x, y, rr] = [this.sx(r.x), this.sy(r.y), r.r * this.camera.k];
      g.strokeStyle = css(ink, 0.2);
      g.lineWidth = 1;
      g.beginPath();
      g.arc(x, y, rr, 0, Math.PI * 2);
      g.stroke();
      g.font = `600 11.5px ${font}`;
      const n = ` ${r.count.toLocaleString("en")}`;
      const [a, b] = [g.measureText(r.name).width, g.measureText(n).width];
      const [tx, ty] = [x - (a + b) / 2, y - rr - 9];
      if (covered(tx - 3, ty - 8, a + b + 6, 16) < 1) {
        g.fillStyle = css(ink);
        g.fillText(r.name, tx, ty);
        g.fillStyle = css(ink, 0.6);
        g.fillText(n, tx + a, ty);
        block(tx - 3, ty - 8, a + b + 6, 16);
      }
      g.globalAlpha = 1;
    }

    const lit = this.lit();
    for (let i = 0; i < this.nodes.length; i++) {
      if (lit && !lit.set.has(i)) continue;
      const [x, y, r] = [this.sx(this.pos[i * 2]!), this.sy(this.pos[i * 2 + 1]!), this.size(i) * 0.8];
      if (x > -r && x < w + r && y > -r && y < h + r) block(x - r, y - r, r * 2, r * 2, this.nodes[i]!.node.kind === "page" ? 2 : 1);
    }
    g.font = `11px ${font}`;
    g.lineJoin = "round";
    const label = (i: number, strong: boolean) => {
      const [x, y, r] = [this.sx(this.pos[i * 2]!), this.sy(this.pos[i * 2 + 1]!), this.size(i)];
      if (x < left - 20 || x > w - right + 20 || y < top || y > h) return false;
      const name = this.nodes[i]!.title;
      const text = !strong && name.length > 34 ? `${name.slice(0, 32).trimEnd()}…` : name.length > 80 ? `${name.slice(0, 78)}…` : name;
      const tw = measure(text);
      // The name of a page is worth more than some points below it, but only if there is no better place.
      const page = this.nodes[i]!.node.kind === "page" && !time;
      const places = [[x - tw / 2, y + r + 9], [x + r + 6, y], [x - r - 6 - tw, y], [x - tw / 2, y - r - 9]] as const;
      let [best, least] = [strong ? 0 : -1, page ? 0.34 : 0.001];
      places.forEach(([tx, ty], n) => {
        if (tx < left + 4 || tx + tw > w - right - 4) return;
        const c = covered(tx - 2, ty - 6, tw + 4, 12);
        if (c < least) [best, least] = [n, c];
      });
      if (best >= 0) {
        const [tx, ty] = places[best]!;
        block(tx - 3, ty - 7, tw + 6, 14);
        g.strokeStyle = css(bg, 0.92);
        g.lineWidth = 3.5;
        g.strokeText(text, tx, ty);
        g.fillStyle = css(ink, strong ? 1 : 0.62 + 0.3 * this.nodes[i]!.worth);
        g.fillText(text, tx, ty);
        return true;
      }
      return false;
    };
    // While the nodes fly, names would only shake.
    const flying = this.move !== null && this.move.ms > 300;
    if (lit) {
      if (lit.core !== null) {
        const i = lit.core;
        const [x, y, r] = [this.sx(this.pos[i * 2]!), this.sy(this.pos[i * 2 + 1]!), this.size(i) + 4];
        g.strokeStyle = css(ink);
        g.lineWidth = 1.2;
        g.beginPath();
        if (this.nodes[i]!.node.kind === "page") g.rect(x - r, y - r, r * 2, r * 2);
        else g.arc(x, y, r, 0, Math.PI * 2);
        g.stroke();
        block(x - r, y - r, r * 2, r * 2);
        g.font = `600 11.5px ${font}`;
        const keep = this.widths;
        this.widths = new Map();
        label(i, true);
        this.widths = keep;
        g.font = `11px ${font}`;
      }
      let n = 0;
      for (const i of [...lit.set].sort((a, b) => this.nodes[b]!.worth - this.nodes[a]!.worth)) if (i !== lit.core && n < 40 && label(i, false)) n++;
    } else if (!flying) {
      // More zoom, more names. Small points have none.
      const most = Math.round(Math.min(70, (w * h) / 20_000));
      let [done, tried] = [0, 0];
      for (const i of this.order) {
        if (done >= most || tried > 500) break;
        const r = this.size(i);
        const page = this.nodes[i]!.node.kind === "page";
        if (r < (page ? 3.5 : 6.2)) continue;
        tried++;
        if (label(i, false)) done++;
      }
    }
  }

  /** A ring leaves each item that an agent just read, used or wrote. */
  private beat(now: number): boolean {
    const { wave: g, w, h } = this;
    if (!this.pulses.length) return false;
    g.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
    g.clearRect(0, 0, w, h);
    this.pulses = this.pulses.filter((p) => now - p.start < 1700);
    for (const p of this.pulses) {
      const i = this.at.get(p.id);
      const t = (now - p.start) / 1700;
      if (i === undefined || t < 0) continue;
      const [x, y, r] = [this.sx(this.pos[i * 2]!), this.sy(this.pos[i * 2 + 1]!), this.size(i)];
      const c = mix(this.nodes[i]!.colour, this.colours.ink, 0.35);
      for (const lag of p.strong ? [0, 0.18] : [0]) {
        const u = (t - lag) / (1 - lag);
        if (u <= 0) continue;
        g.strokeStyle = css(c, (1 - u) ** 1.5 * (p.strong ? 0.95 : 0.7));
        g.lineWidth = p.strong ? 1.8 : 1.2;
        const rr = r + 2 + ease(u) * (p.strong ? 30 : 17);
        g.beginPath();
        if (this.nodes[i]!.node.kind === "page") g.rect(x - rr, y - rr, rr * 2, rr * 2);
        else g.arc(x, y, rr, 0, Math.PI * 2);
        g.stroke();
      }
    }
    return this.pulses.length > 0;
  }

  // ---- pointer

  private find(x: number, y: number, reach = 6): number | null {
    let [found, least] = [-1, Infinity];
    for (let i = 0; i < this.nodes.length; i++) {
      const d = Math.hypot(this.sx(this.pos[i * 2]!) - x, this.sy(this.pos[i * 2 + 1]!) - y) - this.size(i);
      if (d < reach && d < least) [found, least] = [i, d];
    }
    return found < 0 ? null : found;
  }
  private bind() {
    const el = this.over;
    const o = { signal: this.quit.signal };
    const down = new Map<number, { x: number; y: number }>();
    let [moved, pinch, last] = [0, 0, 0];
    const local = (e: MouseEvent) => {
      const r = el.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    el.addEventListener("pointerdown", (e) => {
      if (e.button > 1) return;
      el.setPointerCapture(e.pointerId);
      down.set(e.pointerId, local(e));
      if (down.size === 1) moved = 0;
      pinch = 0;
    }, o);
    el.addEventListener("pointermove", (e) => {
      const p = local(e);
      const was = down.get(e.pointerId);
      if (!was) return this.hover(e.pointerType === "touch" ? null : this.find(p.x, p.y), p);
      down.set(e.pointerId, p);
      if (down.size === 2) {
        const [a, b] = [...down.values()] as [typeof p, typeof p];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        if (pinch) this.zoom(d / pinch, (a.x + b.x) / 2, (a.y + b.y) / 2, 0);
        pinch = d;
        moved = 99;
        return;
      }
      moved += Math.abs(p.x - was.x) + Math.abs(p.y - was.y);
      if (moved > 4) {
        this.hover(null);
        this.pan(p.x - was.x, p.y - was.y);
      }
    }, o);
    const up = (e: PointerEvent) => {
      const was = down.delete(e.pointerId);
      pinch = 0;
      if (!was || moved > 4 || e.type === "pointercancel") return;
      const p = local(e);
      const i = this.find(p.x, p.y, e.pointerType === "touch" ? 14 : 6);
      const id = i === null ? null : this.nodes[i]!.node.id;
      if (id && id === this.chosen && e.timeStamp - last < 400) this.on.open(id);
      last = e.timeStamp;
      this.on.pick(id);
    };
    el.addEventListener("pointerup", up, o);
    el.addEventListener("pointercancel", up, o);
    el.addEventListener("pointerleave", () => this.hover(null), o);
    el.addEventListener("wheel", (e) => {
      e.preventDefault();
      const p = local(e);
      const by = e.deltaY * (e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? 400 : 1);
      this.zoom(Math.exp(-by * (e.ctrlKey ? 0.01 : 0.0022)), p.x, p.y, Math.abs(by) > 60 ? 140 : 0);
    }, { ...o, passive: false });
    this.canvas.addEventListener("webglcontextlost", (e) => e.preventDefault(), o);
    this.canvas.addEventListener("webglcontextrestored", () => {
      // The driver took all away: the programs, the buffers and what was in them.
      this.gl = new Renderer(this.canvas);
      this.data();
      if (!this.move) {
        this.from = this.pos.slice();
        this.powerFrom = this.power;
        this.move = { start: performance.now(), ms: 0 };
      }
      this.ask();
    }, o);
  }
  stop() {
    cancelAnimationFrame(this.frame);
    this.frame = -1;
    this.quit.abort();
    this.gl.free();
  }
}
