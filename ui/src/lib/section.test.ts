import { describe, expect, it } from "vitest";
import { blockAt, planSection } from "./section";

describe("the cross-section", () => {
  it("uses large blocks for a small memory, and small ones for a large memory", () => {
    const small = planSection([{ count: 10 }, { count: 30 }], 600, 200);
    const large = planSection([{ count: 900 }, { count: 4000 }], 600, 200);
    expect(small.size).toBe(11);
    expect(large.size).toBeLessThan(5);
  });
  it("can have larger blocks, but only if all of them fit", () => {
    expect(planSection([{ count: 40 }, { count: 90 }], 1400, 400, 20).size).toBe(20);
    const full = planSection([{ count: 900 }, { count: 4000 }], 1400, 400, 20);
    expect(full.size).toBeLessThan(11);
    expect(full.height).toBeLessThanOrEqual(400);
  });
  it("fits in the height if it is possible, and layers never touch", () => {
    const p = planSection([{ count: 120 }, { count: 0 }, { count: 300 }, { count: 26, stone: true }], 500, 220);
    expect(p.height).toBeLessThanOrEqual(220);
    for (let i = 1; i < p.layers.length; i++) expect(p.layers[i]!.y).toBeGreaterThan(p.layers[i - 1]!.y + p.layers[i - 1]!.height);
  });
  it("keeps each block in the width and in its layer", () => {
    const p = planSection([{ count: 77 }, { count: 50, stone: true }], 333, 160);
    for (const [layer, n, stone] of [[0, 77, false], [1, 50, true]] as const)
      for (let i = 0; i < n; i++) {
        const b = blockAt(p, layer, i, stone);
        expect(b.x + b.w).toBeLessThanOrEqual(333);
        expect(b.y + b.h).toBeLessThanOrEqual(p.layers[layer]!.y + p.layers[layer]!.height);
      }
  });
});
