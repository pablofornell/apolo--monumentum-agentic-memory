// The picture of the splash: the memory as ground, and it is alive.
//
//   Entries fall from the sky and settle as a new layer. The ground sinks below them, and time presses it: old layers are
//   thin and flat. Each block is as bright as its entry is worth now, with the types and the minerals of the app.
//   An entry that is used shines, its clock closes to a full ring, and it comes up to the newest layer.
//   Entries that belong together press into a white stone, a page. It goes down to the bedrock and stays.
//
// All measures are parts of 100 of the width. The same time gives the same picture.

type Mineral = "decision" | "lesson" | "fact" | "preference" | "correction" | "note" | "attempt" | "summary" | "step";
/** The layers after which an entry is worth the half. The first three do not fade in the app: here time takes a little. */
const HALF: Record<Mineral, number> = { decision: 22, fact: 22, preference: 22, correction: 22, lesson: 14, attempt: 8, note: 8, summary: 5, step: 3 };
/** The order of the veins: neighbours in this list lie beside each other in the ground. */
const VEINS: readonly Mineral[] = ["correction", "note", "lesson", "fact", "decision", "fact", "lesson", "fact", "decision", "preference", "decision", "attempt", "correction", "note"];

const LAYERS = 27;
/** Seconds for one new layer. */
const PERIOD = 1.5;
/** How much the depth presses a layer. */
const PRESS = 1.55;
const FLOOR = 23.2;
const GAP = 0.15;
const FALL = 1.1;
/** Seconds: the ring closes, and the entry is up. */
const CLOSED = 0.34;
const RISEN = 1.05;
/** Seconds: the entries are white, they are one stone, and the stone is in the bedrock. */
const WHITE = 0.22;
const ONE = 0.6;
const SET = 1.15;
const PAGE = { width: 1.72, height: 0.95, step: 1.9 };
const SLOTS = Math.ceil(100 / PAGE.step);

interface Block {
  x: number;
  width: number;
  type: Mineral;
  /** When it lands, from 0 to 1 in the time of its layer. */
  land: number;
  seed: number;
  /** The waves of its four corners: lower left, lower right, upper left, upper right. */
  wave: [number, number, number, number];
  /** It went up, or it is in a page. */
  gone: boolean;
}
/** An entry that is used. */
interface Use {
  layer: number;
  block: Block;
  start: number;
  landed: boolean;
}
/** Entries that become a page. */
interface Stone {
  layer: number;
  x: number;
  parts: { layer: number; block: Block }[];
  slot: number;
  start: number;
}

const clamp = (v: number, low = 0, high = 1) => Math.min(high, Math.max(low, v));
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const smooth = (v: number) => ((v = clamp(v)), v * v * (3 - 2 * v));
const out = (v: number) => 1 - (1 - clamp(v)) ** 4;

/** A number from 0 to 1 that depends only on its place. */
function hash(a: number, b: number): number {
  let h = Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = Math.imul(h ^ (h >>> 16), 2246822519);
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
}
function noise(x: number, y: number, seed: number): number {
  const [i, j] = [Math.floor(x), Math.floor(y)];
  const [u, v] = [smooth(x - i), smooth(y - j)];
  const at = (a: number, b: number) => hash(a + seed * 101, b - seed * 57);
  return mix(mix(at(i, j), at(i + 1, j), u), mix(at(i, j + 1), at(i + 1, j + 1), u), v);
}

export interface Ground {
  step(seconds: number): void;
  draw(): void;
}

export function createGround(canvas: HTMLCanvasElement, colour: (type: Mineral) => string): Ground {
  const g = canvas.getContext("2d", { alpha: false })!;
  const layers = new Map<number, Block[]>();
  const slots = Array.from({ length: SLOTS }, (_, i) => (hash(i, 77) < 0.62 ? -9 : NaN)); // when the page came
  let uses: Use[] = [];
  let stones: Stone[] = [];
  let time = 0, chance = 1, nextUse = 0.5, nextStone = 0.95;
  const random = () => hash(chance++, 4242);

  /** Colours on black: a level instead of a transparent colour, so that nothing below shows. */
  const LEVELS = 40;
  const tints = new Map<Mineral, string[]>();
  for (const type of Object.keys(HALF) as Mineral[]) {
    const n = Number.parseInt(colour(type).slice(1), 16);
    const rgb = [n >> 16, (n >> 8) & 255, n & 255];
    // The upper half goes from the full colour to white.
    tints.set(type, Array.from({ length: LEVELS * 2 + 1 }, (_, i) => `rgb(${rgb.map((c) => Math.round(i <= LEVELS ? (c * i) / LEVELS : mix(c, 255, i / LEVELS - 1)))})`));
  }
  const tint = (type: Mineral, level: number) => tints.get(type)![Math.round(clamp(level, 0, 2) * LEVELS)]!;

  // ---- the ground

  const wave = (x: number, edge: number) => (noise(x * 0.055, edge * 0.16, 3) - 0.5) * 4.4;
  function layer(n: number): Block[] {
    let blocks = layers.get(n);
    if (blocks) return blocks;
    blocks = [];
    for (let x = -hash(n, 1) * 2, i = 0; x < 100; i++) {
      const seed = hash(n * 131 + i, 9);
      const width = 0.45 + 1.7 * hash(n * 131 + i, 10) ** 2;
      const middle = x + width / 2;
      // A vein goes through many layers, and bends on its way.
      const vein = noise(middle * 0.042 + n * 0.05, n * 0.085, 1) * 0.86 + noise(middle * 0.16, n * 0.25, 2) * 0.14;
      const dust = noise(middle * 0.07 - n * 0.06, n * 0.24, 5) * 0.72 + seed * 0.28;
      const type = dust > 0.63 ? (seed * 97 % 1 < 0.6 ? "step" : "summary") : VEINS[Math.floor(clamp((vein - 0.12) / 0.76, 0, 0.999) * VEINS.length)]!;
      blocks.push({ x, width: width - GAP, type, land: hash(n * 131 + i, 11), seed, wave: [wave(x, n), wave(x + width, n), wave(x, n + 1), wave(x + width, n + 1)], gone: false });
      x += width;
    }
    layers.set(n, blocks);
    return blocks;
  }
  const age = (n: number) => time / PERIOD - n;
  /** The surface: low at the sign of the app, with a hill at the right. It breathes slowly. */
  const surface = (x: number) =>
    15.6 - 9.4 * smooth((x - 4) / 66) + 3.4 * smooth((x - 74) / 30) + 0.75 * Math.sin(x * 0.13 + 1 + time * 0.12) + 0.4 * Math.sin(x * 0.29 - time * 0.17);
  const depth = (a: number) => 1 - (1 - clamp(a / LAYERS)) ** PRESS;
  /** A layer goes through all blocks, so the surface at each place is read many times. */
  const top = new Float32Array(102);
  const heightOf = (x: number, d: number, w: number) => {
    const c = clamp(x, 0, 100), i = Math.floor(c);
    const s = mix(top[i]!, top[i + 1]!, c - i);
    return s + (FLOOR - s) * d + w * Math.sin(Math.PI * d) * 0.55;
  };
  const middleOf = (n: number, b: Block): [number, number] => {
    const a = age(n), x = b.x + b.width / 2;
    return [x, (heightOf(x, depth(a), (b.wave[0] + b.wave[1]) / 2) + heightOf(x, depth(a - 1), (b.wave[2] + b.wave[3]) / 2)) / 2];
  };
  const worth = (b: Block, a: number) => 0.5 ** (Math.max(0, a - 1) / HALF[b.type]);

  // ---- what happens

  function step(seconds: number) {
    time += seconds;
    for (let i = 0; i < top.length; i++) top[i] = surface(i);
    for (const n of layers.keys()) if (age(n) > LAYERS + 1) layers.delete(n);
    if (time >= nextUse) {
      nextUse += uses.length || time > 1 ? 0.62 : 0.3;
      use();
    }
    if (time >= nextStone) {
      nextStone += 1.45;
      press();
    }
    for (const u of uses) {
      if (time - u.start > CLOSED) u.block.gone = true;
      if (!u.landed && time - u.start > RISEN) land(u);
    }
    for (const s of stones) if (time - s.start > ONE) for (const p of s.parts) p.block.gone = true;
    uses = uses.filter((u) => time - u.start < RISEN + 0.8);
    stones = stones.filter((s) => {
      if (time - s.start < SET) return true;
      slots[s.slot] = time;
      return false;
    });
  }
  const busy = (x: number, room: number) => uses.some((u) => Math.abs(u.block.x - x) < room) || stones.some((s) => Math.abs(s.x - x) < room);

  function use() {
    const now = Math.floor(time / PERIOD);
    for (let tries = 0; tries < 60; tries++) {
      const n = now - 5 - Math.floor(random() * 12);
      const blocks = layer(n), b = blocks[Math.floor(random() * blocks.length)]!;
      if (b.gone || HALF[b.type] < 10 || b.width < 0.7 || b.x < 9 || b.x > 95 || busy(b.x, 9)) continue;
      uses.push({ layer: n, block: b, start: time, landed: false });
      return;
    }
  }
  /** The entry is new again: it takes a place in the newest layer that is complete there. */
  function land(u: Use) {
    u.landed = true;
    const x = u.block.x + u.block.width / 2, a = Math.floor(time / PERIOD);
    for (const n of [a, a - 1]) {
      const b = layer(n).find((o) => x >= o.x && x < o.x + o.width + GAP);
      if (!b || age(n) < b.land) continue;
      b.type = u.block.type;
      return;
    }
  }
  function press() {
    const now = Math.floor(time / PERIOD);
    for (let tries = 0; tries < 40; tries++) {
      const slot = Math.floor(random() * SLOTS), n = now - 9 - Math.floor(random() * 7);
      const x = (slot + 0.5) * PAGE.step;
      if (!Number.isNaN(slots[slot]!) || x < 4 || x > 96 || busy(x, 8)) continue;
      const parts = [-1, 0, 1].flatMap((d) => layer(n + d).filter((b) => !b.gone && Math.abs(b.x + b.width / 2 - x) < 2.6).map((block) => ({ layer: n + d, block })));
      if (parts.length < 6) continue;
      stones.push({ layer: n, x, parts, slot, start: time });
      return;
    }
  }

  // ---- the drawing

  /** The height of a block in its layer. The space between two layers goes away with the pressure. */
  const height = (thick: number, least: number) => Math.max(least, thick - GAP * Math.min(1, thick / 0.6));
  /** A block that follows the slope of its layer. */
  function quad(x: number, w: number, a: number, b: number, c: number, d: number) {
    g.beginPath();
    g.moveTo(x, a);
    g.lineTo(x + w, b);
    g.lineTo(x + w, d);
    g.lineTo(x, c);
    g.fill();
  }
  function sign(x: number, y: number, type: Mineral, size: number, life: number, level: number) {
    g.strokeStyle = tint(type, level * 0.35);
    g.lineWidth = size * 0.2;
    g.beginPath();
    g.arc(x, y, size, 0, 7);
    g.stroke();
    g.strokeStyle = g.fillStyle = tint(type, level);
    g.beginPath();
    g.arc(x, y, size, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * life);
    g.stroke();
    g.beginPath();
    g.arc(x, y, size * 0.45, 0, 7);
    g.fill();
  }

  function draw() {
    const scale = canvas.width / 100, pixel = 1 / scale;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.fillStyle = "#000";
    g.fillRect(0, 0, canvas.width, canvas.height);
    g.setTransform(scale, 0, 0, scale, 0, 0);

    // A use also lights the ground around it.
    const lamps = uses.map((u) => {
      const t = time - u.start, [x, y] = middleOf(u.layer, u.block);
      return { x, y, power: smooth(t / 0.16) * smooth((0.95 - t) / 0.6) };
    });
    const pressed = new Set(stones.flatMap((s) => s.parts.map((p) => p.block)));
    const used = new Set(uses.map((u) => u.block));

    const newest = Math.floor((time + FALL) / PERIOD);
    for (let n = Math.floor(time / PERIOD) - LAYERS; n <= newest; n++) {
      const a = age(n), low = depth(a), high = depth(a - 1);
      // At the start, the ground settles: the oldest layer first.
      const settle = (LAYERS - a) / LAYERS;
      for (const b of layer(n)) {
        if (a < b.land) {
          fall(b, (b.land - a) * PERIOD);
          continue;
        }
        if (pressed.has(b) || used.has(b)) continue;
        const come = out((time + 0.03 - settle * 0.15 - b.seed * 0.1) / 0.5);
        if (come <= 0) continue;
        const x2 = b.x + b.width;
        const y1 = heightOf(b.x, low, b.wave[0]), y2 = heightOf(x2, low, b.wave[1]);
        const tall1 = height(y1 - heightOf(b.x, high, b.wave[2]), pixel), tall2 = height(y2 - heightOf(x2, high, b.wave[3]), pixel);
        const drop = (1 - come) * (4 + 9 * b.seed);
        let level = (0.09 + 0.91 * worth(b, a)) * (0.72 + 0.28 * ((b.seed * 31) % 1)) * Math.min(1, come * 2.2);
        // Dust is less than a mineral, and what came down a moment ago still shines.
        if (HALF[b.type] < 6) level *= 0.75;
        level += 0.6 * smooth(1 - ((a - b.land) * PERIOD) / 0.5);
        if (b.gone) level = 0.05;
        for (const l of lamps) {
          const d = Math.hypot(b.x - l.x, (y1 - l.y) * 1.4) / 8;
          if (d < 1) level += (1 - d) ** 2 * 0.75 * l.power * (b.gone ? 0.2 : 1);
        }
        g.fillStyle = tint(b.type, Math.min(level, 1.3));
        quad(b.x, b.width, y1 - drop, y2 - drop, y1 - tall1 - drop, y2 - tall2 - drop);
      }
    }
    bedrock();
    for (const s of stones) drawStone(s);
    for (const u of uses) drawUse(u, pixel);
  }

  /** An entry on its way down. The ring is its clock, and it is full. */
  function fall(b: Block, left: number) {
    if (left > FALL || b.gone) return;
    const x = b.x + b.width / 2 + Math.sin(left * 3 + b.seed * 6) * left * 0.5;
    const t = 1 - left / FALL, y = mix(-1.5, heightOf(x, 0, 0) - 0.3, t ** 1.25);
    // The sky around the sign of the app is empty.
    const level = smooth(t * 5) * smooth(time / 0.2) * Math.max(smooth((x - 9) / 2), smooth((y - 9) / 2));
    if (!level) return;
    if (HALF[b.type] < 10 || b.width < 0.8) {
      g.fillStyle = tint(b.type, level * 0.8);
      g.beginPath();
      g.arc(x, y, 0.13 + b.width * 0.08, 0, 7);
      g.fill();
    } else sign(x, y, b.type, 0.3 + b.width * 0.12, 1, level);
  }

  function bedrock() {
    slots.forEach((came, i) => {
      const x = i * PAGE.step + (PAGE.step - PAGE.width) / 2, y = FLOOR + 0.3;
      // It comes from the left to the right in the first moment.
      const there = out((time - i * 0.003) / 0.3);
      if (Number.isNaN(came)) {
        g.fillStyle = `rgb(255 255 255 / ${0.1 * there})`;
        g.fillRect(x, y, PAGE.width, PAGE.height);
        return;
      }
      g.fillStyle = `rgb(255 255 255 / ${there})`;
      g.fillRect(x, y, PAGE.width * there, PAGE.height);
      const t = (time - came) / 0.6;
      if (t < 1) {
        g.strokeStyle = `rgb(255 255 255 / ${1 - t})`;
        g.lineWidth = 0.12;
        const r = 0.15 + 0.6 * out(t);
        g.strokeRect(x - r, y - r, PAGE.width + 2 * r, PAGE.height + 2 * r);
      }
    });
  }

  function drawStone(s: Stone) {
    const t = time - s.start, together = smooth((t - WHITE) / (ONE - WHITE)), down = clamp((t - ONE) / (SET - ONE)) ** 2.2;
    const y0 = heightOf(s.x, depth(age(s.layer) - 0.5), wave(s.x, s.layer));
    if (t < ONE)
      for (const p of s.parts) {
        const [x, y] = middleOf(p.layer, p.block), a = age(p.layer);
        const tall = Math.max(0.12, heightOf(x, depth(a), 0) - heightOf(x, depth(a - 1), 0) - GAP);
        const w = mix(p.block.width, 0.4, together), cx = mix(x, s.x, together), cy = mix(y, y0, together);
        g.fillStyle = tint(p.block.type, mix(0.3, 2, smooth(t / WHITE)));
        g.fillRect(cx - w / 2, cy - tall / 2, w, tall);
      }
    const y = mix(y0, FLOOR + 0.3 + PAGE.height / 2, down);
    g.fillStyle = "#fff";
    const w = PAGE.width * together, h = PAGE.height * together;
    g.fillRect(s.x - w / 2, y - h / 2, w, h);
  }

  function drawUse(u: Use, pixel: number) {
    const t = time - u.start, { block: b } = u;
    const [x, y0] = middleOf(u.layer, b), ground = heightOf(x, 0, 0);
    const up = smooth((t - CLOSED) / (RISEN - CLOSED - 0.05)), y = mix(y0, ground, up);
    const rest = smooth((RISEN + 0.8 - t) / 0.8);
    if (t > CLOSED) {
      g.strokeStyle = tint(b.type, 0.75 * rest);
      g.lineWidth = Math.max(pixel, 0.12);
      g.beginPath();
      g.moveTo(x, y0);
      g.lineTo(x, y);
      g.stroke();
    }
    if (t < RISEN) {
      const size = 1.05 * out(t / 0.25);
      g.fillStyle = "#000";
      g.beginPath();
      g.arc(x, y, size * 1.3, 0, 7);
      g.fill();
      sign(x, y, b.type, size, clamp(0.12 + 0.88 * smooth(t / CLOSED)), 1.15);
      return;
    }
    const wide = out((t - RISEN) / 0.8);
    g.strokeStyle = tint(b.type, rest);
    g.lineWidth = 0.2 * rest;
    g.beginPath();
    g.arc(x, ground, 1.05 + 1.7 * wide, 0, 7);
    g.stroke();
  }

  for (let i = 0; i < top.length; i++) top[i] = surface(i);
  return { step, draw };
}
