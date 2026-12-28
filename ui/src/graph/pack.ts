export interface Disc {
  x: number;
  y: number;
  r: number;
}
/**
 * Puts round groups side by side, the largest first. Each goes to the free place with which the whole
 * picture stays the smallest, for a window with this width and height (`aspect`).
 */
export function pack(radii: number[], aspect: number, gap: number): Disc[] {
  const out: Disc[] = radii.map((r) => ({ x: 0, y: 0, r }));
  const placed: Disc[] = [];
  for (const d of [...out.keys()].sort((a, b) => radii[b]! - radii[a]! || a - b).map((i) => out[i]!)) {
    let least = Infinity;
    for (let k = 0; k < 96 && placed.length; k++) {
      const [ux, uy] = [Math.cos((k / 96) * Math.PI * 2), Math.sin((k / 96) * Math.PI * 2)];
      for (const p of placed) {
        const x = p.x + ux * (p.r + d.r + gap + 0.5);
        const y = p.y + uy * (p.r + d.r + gap + 0.5);
        if (placed.some((q) => Math.hypot(q.x - x, q.y - y) < q.r + d.r + gap)) continue;
        const all = [...placed, { x, y, r: d.r }];
        const w = Math.max(...all.map((q) => q.x + q.r)) - Math.min(...all.map((q) => q.x - q.r));
        const h = Math.max(...all.map((q) => q.y + q.r)) - Math.min(...all.map((q) => q.y - q.r));
        const cost = Math.max(w / aspect, h) + Math.hypot(x / aspect, y) * 0.15;
        if (cost < least - 1e-6) [least, d.x, d.y] = [cost, x, y];
      }
    }
    placed.push(d);
  }
  return out;
}
