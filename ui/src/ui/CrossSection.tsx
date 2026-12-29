// The memory as the ground below us: new layers at the top, old layers below, and the pages as the rock that carries them.
// Each block is one item. It is as bright as the item is worth now. An empty block is hidden already.
import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { ENTRY_TYPES, type GraphNode } from "../api/types";
import { css, readColours } from "../graph/colours";
import { BANDS, bandOf, decayOf } from "../lib/clock";
import { plainTitle } from "../lib/markdown-text";
import { blockAt, planSection } from "../lib/section";
import { clamp } from "../lib/fit";
import { left } from "../lib/time";
import { count, percent } from "../lib/text";
import { nodesInView, now, onActivity, open } from "../state/app";
import { pixelRatio } from "../state/scale";
import { ground, reducedMotion } from "../state/settings";
import { windowSize } from "./room";

/** A third of the window, and not less than what the text beside it needs. */
const room = () => clamp(210, windowSize().height / 3, 640);
/** In a layer, each type is a vein: its blocks are together, always in the same order. */
const VEIN: readonly string[] = ENTRY_TYPES;

export function CrossSection() {
  let canvas!: HTMLCanvasElement;
  let box!: HTMLDivElement;
  const [width, setWidth] = createSignal(0);
  const [over, setOver] = createSignal<{ node: GraphNode; x: number; y: number } | null>(null);
  const layers = createMemo(() => {
    const bands = BANDS.map((b) => ({ name: b.name as string, stone: false, items: [] as GraphNode[] }));
    const stone = { name: "Pages", stone: true, items: [] as GraphNode[] };
    for (const n of nodesInView()) {
      if (n.kind === "page") n.state === "in_force" && stone.items.push(n);
      else bands[bandOf(n.fresh_from, now())]!.items.push(n);
    }
    for (const b of bands) b.items.sort((x, y) => VEIN.indexOf(x.type) - VEIN.indexOf(y.type) || y.fresh_from - x.fresh_from);
    stone.items.sort((x, y) => y.weight - x.weight);
    return [...bands, stone];
  });
  const plan = createMemo(() => planSection(layers().map((l) => ({ count: l.items.length, stone: l.stone })), Math.max(60, width()), room(), clamp(11, Math.floor(width() / 62), 26)));
  const worth = (n: GraphNode) => (n.kind === "page" ? 1 : decayOf(n.type, n.fresh_from, now()));

  onMount(() => {
    const seen = new ResizeObserver(([e]) => setWidth(Math.floor(e!.contentRect.width)));
    seen.observe(box);
    onCleanup(() => seen.disconnect());
  });

  /** Items that an agent touched a moment ago: id → time. */
  const lit = new Map<string, number>();
  let frame = 0;
  const draw = () => {
    frame = 0;
    if (!width()) return;
    const ratio = pixelRatio();
    const p = plan();
    const [w, h] = [width(), p.height + 2];
    if (canvas.width !== Math.round(w * ratio) || canvas.height !== Math.round(h * ratio)) {
      canvas.width = Math.round(w * ratio);
      canvas.height = Math.round(h * ratio);
      canvas.style.height = `${h}px`;
    }
    const g = canvas.getContext("2d")!;
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    g.clearRect(0, 0, w, h);
    const c = readColours();
    const at = performance.now();
    layers().forEach((l, y) =>
      l.items.forEach((n, i) => {
        const b = blockAt(p, y, i, l.stone);
        const colour = c.type(l.stone ? "page" : n.type);
        if (n.state !== "in_force") {
          g.strokeStyle = css(c.ink, 0.28);
          g.lineWidth = 1;
          if (p.size >= 5) g.strokeRect(b.x + 0.5, b.y + 0.5, b.w - 1, b.h - 1);
          else (g.fillStyle = css(c.ink, 0.14)), g.fillRect(b.x, b.y, b.w, b.h);
          return;
        }
        g.fillStyle = css(colour, l.stone ? 0.9 : 0.2 + 0.8 * worth(n));
        g.fillRect(b.x, b.y, b.w, b.h);
        const t = lit.has(n.id) ? (at - lit.get(n.id)!) / 1800 : 1;
        if (t < 1) {
          g.strokeStyle = css(c.ink, 1 - t);
          g.lineWidth = 1.5;
          const r = 1.5 + t * 5;
          g.strokeRect(b.x - r, b.y - r, b.w + 2 * r, b.h + 2 * r);
        }
      }),
    );
    // Also for items that are not in the picture: else it would never stop.
    for (const [id, start] of lit) if (at - start >= 1800) lit.delete(id);
    if (lit.size) ask();
  };
  const ask = () => (frame ||= requestAnimationFrame(draw));
  createEffect(() => (plan(), layers(), ground(), pixelRatio(), ask()));
  onCleanup(() => cancelAnimationFrame(frame));
  onCleanup(
    onActivity((a) => {
      if (reducedMotion()) return;
      for (const id of a.items) lit.set(id, performance.now());
      ask();
    }),
  );

  const find = (e: MouseEvent) => {
    const r = canvas.getBoundingClientRect();
    const [mx, my] = [e.clientX - r.left, e.clientY - r.top];
    const p = plan();
    const half = p.gap / 2;
    const y = p.layers.findIndex((l) => my >= l.y - half && my < l.y + l.height + half);
    if (y < 0) return null;
    const l = layers()[y]!;
    const step = p.size + p.gap;
    const i = Math.floor((my - p.layers[y]!.y + half) / step) * p.layers[y]!.columns + Math.floor((mx + half) / (l.stone ? step * 2 : step));
    const node = l.items[i];
    return node && mx < width() ? { node, x: mx, y: blockAt(p, y, i, l.stone).y } : null;
  };
  const tell = (n: GraphNode) => {
    if (n.kind === "page") return "page";
    if (n.state !== "in_force") return `${n.type}, ${n.state === "expired" ? "expired" : "replaced"}`;
    return `${n.type}, worth ${percent(worth(n))}${n.expires_on === null ? "" : `, ${left(n.expires_on, now())}`}`;
  };
  return (
    <div class="section-figure" role="img" aria-label={`Items by age. ${layers().map((l) => `${l.name}: ${l.items.length}`).join(", ")}.`}>
      <div class="section-names" aria-hidden="true">
        <For each={layers()}>
          {(l, i) => <span style={{ top: `${plan().layers[i()]?.y ?? 0}px`, "line-height": `${Math.max(11, plan().size)}px` }} classList={{ none: !l.items.length }}><b>{l.name}</b> {l.items.length.toLocaleString("en")}</span>}
        </For>
      </div>
      <div ref={box} class="section-canvas">
        <canvas ref={canvas} onPointerMove={(e) => setOver(find(e))} onPointerLeave={() => setOver(null)} onClick={(e) => { const x = find(e); if (x) open(x.node.id); }} classList={{ hit: !!over() }} />
        <Show when={over()}>
          {(o) => (
            <div class="section-tip" classList={{ left: o().x > width() / 2 }} style={{ left: `${o().x}px`, top: `${o().y}px` }}>
              <b>{plainTitle(o().node.title)}</b><small>{tell(o().node)}</small>
            </div>
          )}
        </Show>
      </div>
      <span class="visually-hidden">{count(nodesInView().length, "item")}</span>
    </div>
  );
}
