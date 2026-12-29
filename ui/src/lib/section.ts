// The places in the cross-section of the memory (the picture on the first page): one small block for each item,
// in layers by age. It finds the largest block with which all layers fit in the height.
export interface Layer {
  count: number;
  /** Pages: blocks of two widths, as bricks. */
  stone?: boolean;
}
export interface LayerPlace {
  y: number;
  height: number;
  /** The blocks in one row. */
  columns: number;
}
export interface Plan {
  size: number;
  gap: number;
  layers: LayerPlace[];
  height: number;
}
const SPACE = 13;

/** `largest`: the size of a block when there is room for all. A wide picture has larger ones. */
export function planSection(layers: Layer[], width: number, room: number, largest = 11): Plan {
  const plan = (size: number): Plan => {
    const gap = size >= 14 ? 4 : size >= 7 ? 3 : size >= 4 ? 2 : 1;
    const step = size + gap;
    const space = Math.max(SPACE, size);
    let y = 0;
    const places = layers.map((l) => {
      const columns = Math.max(1, Math.floor((width + gap) / (l.stone ? step * 2 : step)));
      // An empty layer keeps a thin place: nothing from that time is also a fact.
      const height = Math.max(1, Math.ceil(l.count / columns)) * step - gap;
      const place = { y, height, columns };
      y += height + space;
      return place;
    });
    return { size, gap, layers: places, height: y - space };
  };
  for (let size = largest; size > 2; size--) {
    const p = plan(size);
    if (p.height <= room) return p;
  }
  return plan(2);
}
/** The place of the block `i` in its layer. Rows of stone are moved by a half, as in a wall. */
export function blockAt(p: Plan, layer: number, i: number, stone = false) {
  const l = p.layers[layer]!;
  const step = p.size + p.gap;
  const row = Math.floor(i / l.columns);
  const w = stone ? step * 2 : step;
  return { x: (i % l.columns) * w, y: l.y + row * step, w: w - p.gap, h: p.size };
}
