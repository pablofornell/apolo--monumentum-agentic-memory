// The graph: how does it all belong together, what is worth something now, and what leaves soon?
import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show } from "solid-js";
import { ENTRY_TYPES, type GraphNode } from "../api/types";
import { decayOf, lifetimeOf, nodeLife } from "../lib/clock";
import { fold } from "../lib/fuzzy";
import { clamp } from "../lib/fit";
import { plainTitle } from "../lib/markdown-text";
import { ago, DAY, left as leftText } from "../lib/time";
import { count, percent } from "../lib/text";
import { hrefOf, index, indexError, lifetimesOf, loadIndex, nodesInView, now, onActivity, open, route, setParams, go, workspace, workspaces } from "../state/app";
import { pixelRatio } from "../state/scale";
import { ground, reducedMotion } from "../state/settings";
import { Button, Empty, Failure, IconButton, Loading, Segmented, Switch } from "../ui/controls";
import { Icon } from "../ui/icons";
import { Mark, markOfNode } from "../ui/Mark";
import { Virtual } from "../ui/Virtual";
import { readColours, type Rgb, css, mix } from "../graph/colours";
import { clusters, type Placed, strata } from "../graph/forms";
import { runForce } from "../graph/run";
import { type Decor, Scene, type SceneNode } from "../graph/scene";
import { EntryView } from "./EntryView";
import { PageView } from "./Knowledge";

type Form = "graph" | "clusters" | "time";
type By = "type" | "workspace" | "worth";
type Group = "workspace" | "type" | "area";
const TYPES = ["page", ...ENTRY_TYPES] as const;

/** Places of the force layout, by workspace. A second visit starts with the finished picture. */
const cache = new Map<string, Map<string, [number, number]>>();

/** As `--graph-side` in `tokens.css`. */
const sideWidth = (room: number) => Math.min(clamp(380, innerWidth * 0.2, 560), room * 0.45);

export default function Graph() {
  let box!: HTMLDivElement;
  let canvas!: HTMLCanvasElement;
  let over!: HTMLCanvasElement;
  let waves!: HTMLCanvasElement;
  let panel!: HTMLElement;
  const p = () => route().params;
  const form = createMemo((): Form => (p().form === "clusters" || p().form === "time" ? (p().form as Form) : "graph"));
  const by = createMemo((): By => (p().by === "workspace" || p().by === "worth" ? (p().by as By) : "type"));
  const group = createMemo((): Group => (["workspace", "type", "area"].includes(p().group!) ? (p().group as Group) : workspace() ? "type" : "workspace"));
  const chosen = createMemo(() => route().id);
  const [off, setOff] = createSignal<ReadonlySet<string>>(new Set());
  const [hiddenToo, setHiddenToo] = createSignal(form() === "time");
  const [alone, setAlone] = createSignal(true);
  const [find, setFind] = createSignal("");
  const [list, setList] = createSignal(false);
  const [folded, setFolded] = createSignal(innerWidth < 1100);
  const [tip, setTip] = createSignal<{ n: GraphNode; x: number; y: number } | null>(null);
  const [failed, setFailed] = createSignal<string | null>(null);
  const [scene, setScene] = createSignal<Scene | null>(null);
  const [busy, setBusy] = createSignal(false);
  const [row, setRow] = createSignal(-1);

  const typeOf = (n: GraphNode) => (n.kind === "page" ? "page" : n.type);
  const linked = createMemo(() => {
    const s = new Set<string>();
    for (const e of index().edges) s.add(e.from), s.add(e.to);
    return s;
  });
  const visible = createMemo(() => nodesInView().filter((n) => !off().has(typeOf(n)) && (hiddenToo() || n.state === "in_force") && (alone() || linked().has(n.id))));
  const counts = createMemo(() => {
    const c = new Map<string, number>();
    for (const n of nodesInView()) if (hiddenToo() || n.state === "in_force") c.set(typeOf(n), (c.get(typeOf(n)) ?? 0) + 1);
    return c;
  });
  const degree = createMemo(() => {
    const d = new Map<string, number>();
    for (const e of index().edges) d.set(e.from, (d.get(e.from) ?? 0) + 1), d.set(e.to, (d.get(e.to) ?? 0) + 1);
    return d;
  });
  const worthOf = (n: GraphNode) => (n.kind === "page" ? 1 : decayOf(n.type, n.fresh_from, now()));
  const names = createMemo(() => workspaces().map((w) => w.name));
  const colours = createMemo(() => (ground(), readColours()));
  const colourOf = (n: GraphNode): Rgb => {
    const c = colours();
    if (by() === "workspace") return c.group(names().indexOf(n.workspace));
    // One colour from faint to strong: this is an amount, not a kind.
    if (by() === "worth") return mix(mix(c.bg, c.ink, 0.25), c.type("note"), Math.min(1, n.weight * 1.25));
    return c.type(typeOf(n));
  };
  const toScene = (n: GraphNode): SceneNode => ({
    node: n, title: plainTitle(n.title), colour: colourOf(n), life: nodeLife(n, now()), worth: worthOf(n),
    radius: (n.kind === "page" ? 5.6 : 3.6) + 2.6 * Math.sqrt(n.weight) + Math.min(5, Math.sqrt(degree().get(n.id) ?? 0) * (n.kind === "page" ? 1.15 : 0.6)),
    fresh: Math.max(0, 1 - (now() - n.fresh_from) / DAY / 2),
  });
  const areaOf = (n: GraphNode) => (n.address?.includes("/") ? n.address.split("/")[0]! : n.kind === "page" ? "no area" : "journal");
  const groupOf = (n: GraphNode) => (group() === "workspace" ? n.workspace : group() === "type" ? (n.kind === "page" ? "pages" : n.type) : areaOf(n));

  // ---- places

  let stopForce = () => {};
  /** The nodes that the force layout knows, as one text: it runs again only if this changes. */
  let laid = "";
  const forceKey = () => workspace() ?? "*";
  const placesOf = (nodes: GraphNode[]): Float32Array => {
    const known = cache.get(forceKey());
    const pos = new Float32Array(nodes.length * 2);
    nodes.forEach((n, i) => {
      const at = known?.get(n.id);
      if (at) pos.set(at, i * 2);
    });
    return pos;
  };
  function force() {
    const nodes = nodesInView();
    const known = cache.get(forceKey());
    const text = `${forceKey()} ${nodes.length} ${index().edges.length} ${nodes.map((n) => n.id).join("")}`;
    if (text === laid && known) return;
    laid = text;
    stopForce();
    const at = new Map(nodes.map((n, i) => [n.id, i]));
    const spaces = [...new Set(nodes.map((n) => n.workspace))].sort();
    const links = index().edges.flatMap((e) => {
      const [a, b] = [at.get(e.from), at.get(e.to)];
      return a === undefined || b === undefined ? [] : [a, b];
    });
    let start: Float32Array | undefined;
    if (known) {
      start = new Float32Array(nodes.length * 2).fill(Number.NaN);
      nodes.forEach((n, i) => known.has(n.id) && start!.set(known.get(n.id)!, i * 2));
    }
    const key = forceKey();
    setBusy(true);
    let first = !known;
    stopForce = runForce(
      { ids: nodes.map((n) => n.id), radius: Float32Array.from(nodes, (n) => toScene(n).radius), links: Uint32Array.from(links), group: Uint16Array.from(nodes, (n) => spaces.indexOf(n.workspace)), groups: Math.max(1, spaces.length), start },
      (pos, done) => {
        // A small change shows when it is finished, and so does all with less motion.
        if (!done && (known || reducedMotion())) return;
        cache.set(key, new Map(nodes.map((n, i) => [n.id, [pos[i * 2]!, pos[i * 2 + 1]!]])));
        if (done) setBusy(false);
        if (form() === "graph" && key === forceKey()) draw(first ? 0 : done && known ? 500 : 110);
        first = false;
      },
    );
  }
  let shown = "";
  function draw(ms: number) {
    const s = scene();
    if (!s) return;
    const nodes = visible();
    let placed: Placed;
    let power = 1;
    const aspect = Math.max(0.6, Math.min(2.4, (box.clientWidth - s.cover.left - s.cover.right) / Math.max(200, box.clientHeight - s.cover.top)));
    const items = nodes.map(toScene);
    if (form() === "graph") {
      if (!cache.has(forceKey())) return;
      placed = { pos: placesOf(nodes) };
      power = 0.72;
    } else if (form() === "clusters") {
      const groups = [...new Set(nodes.map(groupOf))].sort();
      placed = clusters(items.map((n) => ({ id: n.node.id, radius: n.radius, worth: n.node.weight + (n.node.kind === "page" ? 1 : 0), group: groups.indexOf(groupOf(n.node)) })), groups, aspect);
    } else {
      const lanes = TYPES.filter((t) => nodes.some((n) => typeOf(n) === t));
      const own = workspace() ? lifetimesOf(workspace()!) : undefined;
      placed = strata(items.map((n) => ({ id: n.node.id, radius: n.radius * 0.86, lane: typeOf(n.node), fresh: n.node.fresh_from })), lanes, (t) => (t === "page" ? null : lifetimeOf(t, own)), now(), aspect);
      for (const n of items) n.radius *= 0.86;
    }
    const decor: Decor = { power, rings: placed.rings, time: placed.time };
    s.show(items, index().edges, placed.pos, decor, ms);
    s.choose(chosen());
    shown = form();
    box.dataset.form = shown;
  }

  onMount(() => {
    let s: Scene;
    try {
      s = new Scene(canvas, over, waves, colours(), {
        hover: (i, at) => setTip(i === null ? null : { n: s.nodes[i]!.node, ...at }),
        pick: (id) => go("graph", id, p(), { replace: true }),
        open,
      });
    } catch (e) {
      setFailed(String(e));
      setList(true);
      return;
    }
    const seen = new ResizeObserver(() => {
      cover(s);
      fit(s);
    });
    seen.observe(box);
    cover(s);
    fit(s);
    setScene(s);
    const deaf = onActivity((a) => s.pulse(a.items, !["search", "read", "context"].includes(a.action)));
    onCleanup(() => {
      seen.disconnect();
      deaf();
      stopForce();
      s.stop();
    });
  });
  const fit = (s: Scene) => s.resize(box.clientWidth, box.clientHeight, Math.min(2.5, pixelRatio()));
  // To another screen, the box can keep its size.
  createEffect(on(pixelRatio, () => scene() && fit(scene()!), { defer: true }));
  const narrow = () => box.clientWidth < 700;
  const cover = (s: Scene) => {
    s.cover = {
      left: folded() || narrow() ? 0 : panel.offsetWidth + 16,
      right: narrow() ? 0 : list() || chosen() ? sideWidth(box.clientWidth) : 0,
      top: narrow() || folded() ? 52 : 0,
      bottom: narrow() && (chosen() || list()) ? box.clientHeight * 0.5 : 0,
    };
  };
  createEffect(() => {
    const s = scene();
    if (s) s.still = reducedMotion();
  });
  // Data or filter: the places stay, only what is new or gone changes.
  createEffect(on([scene, visible, () => index().edges, names], ([s]) => s && index().ready && (force(), draw(500))));
  createEffect(on([form, group], () => scene() && index().ready && (scene()!.match(null), setFind(""), refit(), draw(1100)), { defer: true }));
  createEffect(on([by, colours], () => scene()?.recolour(colours(), (n) => colourOf(n.node)), { defer: true }));
  createEffect(on([list, folded], () => scene() && refit(true), { defer: true }));
  createEffect(on(chosen, (id) => {
    if (!scene()) return;
    if (id && narrow()) setFolded(true); // On a phone the item needs the room.
    cover(scene()!);
    scene()!.choose(id);
  }, { defer: true }));
  function refit(now = false) {
    const s = scene()!;
    cover(s);
    s.fit(now ? 420 : 0.001);
  }
  // Old things are the point of the time form, so it starts with them.
  createEffect(on(form, (f, old) => old !== undefined && setHiddenToo(f === "time"), { defer: false }));

  const found = createMemo(() => {
    const words = fold(find()).trim().split(/\s+/).filter(Boolean);
    return words.length ? visible().filter((n) => words.every((w) => fold(`${n.title} ${n.address ?? ""} ${n.type}`).includes(w))) : null;
  });
  createEffect(on(found, (f) => scene()?.match(f && new Set(f.map((n) => n.id))), { defer: true }));
  const rows = createMemo(() => [...(found() ?? visible())].sort((a, b) => b.weight - a.weight || b.fresh_from - a.fresh_from));

  const select = (id: string | null) => go("graph", id, p(), { replace: true });
  const onKey = (e: KeyboardEvent) => {
    const s = scene();
    if (!s || e.ctrlKey || e.metaKey || e.altKey) return;
    const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (dir && e.shiftKey) s.pan(-dir[0]! * 90, -dir[1]! * 90, 160);
    else if (dir) {
      const id = s.step(dir[0]!, dir[1]!);
      if (id) select(id);
    } else if (e.key === "+" || e.key === "=") s.zoom(1.35);
    else if (e.key === "-") s.zoom(1 / 1.35);
    else if (e.key === "0") s.fit();
    else if (e.key === "Enter" && chosen()) open(chosen()!);
    else if (e.key === "Escape") select(null);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  let next = 0;
  const toggle = (t: string) => setOff((s) => (s.has(t) ? new Set([...s].filter((x) => x !== t)) : new Set([...s, t])));
  const only = (t: string) => setOff((s) => (s.size === counts().size - 1 && !s.has(t) ? new Set<string>() : new Set([...counts().keys()].filter((x) => x !== t))));
  const say = (n: GraphNode) => {
    if (n.kind === "page") return `page, changed ${ago(n.fresh_from, now())}`;
    if (n.state !== "in_force") return `${n.type}, ${n.state === "expired" ? "expired" : "replaced"}`;
    return `${n.type}, worth ${percent(worthOf(n))}, ${n.expires_on === null ? "no end" : leftText(n.expires_on, now())}`;
  };
  const HINT: Record<Form, string> = { graph: "Links and sources pull items together.", clusters: "What is worth the most is in the middle.", time: "Down is the time since the last use. Below its line, an entry leaves." };

  return (
    <div ref={box} class="graph" classList={{ folded: folded(), bare: index().ready && !visible().length }}>
      <canvas ref={canvas} aria-hidden="true" />
      <canvas ref={waves} aria-hidden="true" />
      <canvas ref={over} class="graph-over" tabindex="0" role="application" aria-label={`Graph of ${count(visible().length, "item")}. Arrow keys go to the next item, Enter opens it. The list has the same items.`} onKeyDown={onKey} />

      <section ref={panel} class="graph-panel" aria-label="Graph settings">
        <div class="graph-top">
          <Segmented label="Form" value={form()} options={[{ value: "graph", label: "Graph" }, { value: "clusters", label: "Clusters" }, { value: "time", label: "Time" }]} onChange={(v) => setParams({ form: v === "graph" ? null : v })} />
          <IconButton icon="filter" label={folded() ? "Show the settings" : "Hide the settings"} on={!folded()} onClick={() => setFolded(!folded())} />
        </div>
        <Show when={!folded()}>
          <p class="hint">{HINT[form()]}</p>
          <label class="filter-input">
            <Icon name="search" size={12} />
            <input
              placeholder="Find in the graph" aria-label="Find in the graph" value={find()} onInput={(e) => ((next = 0), setFind(e.currentTarget.value))}
              onKeyDown={(e) => {
                const f = found();
                if (e.key === "Enter" && f?.length) {
                  const n = f[next++ % f.length]!;
                  select(n.id);
                  queueMicrotask(() => scene()?.choose(n.id, true));
                } else if (e.key === "Escape") setFind("");
              }}
            />
            <Show when={found()}>{(f) => <span class="count">{f().length}</span>}</Show>
          </label>
          <Show when={form() === "clusters"}>
            <div class="graph-choice"><span class="label">Groups</span><Segmented label="Groups" value={group()} options={[{ value: "workspace", label: "Workspace" }, { value: "type", label: "Type" }, { value: "area", label: "Area" }]} onChange={(v) => setParams({ group: v })} /></div>
          </Show>
          <div class="graph-choice"><span class="label">Colour</span><Segmented label="Colour" value={by()} options={[{ value: "type", label: "Type" }, { value: "workspace", label: "Workspace" }, { value: "worth", label: "Worth" }]} onChange={(v) => setParams({ by: v === "type" ? null : v })} /></div>
          <div class="graph-choice">
            <span class="label">Show</span>
            <ul class="graph-types">
              <For each={TYPES.filter((t) => counts().has(t) || off().has(t))}>
                {(t) => (
                  <li>
                    <button type="button" role="checkbox" aria-checked={!off().has(t)} onClick={(e) => (e.shiftKey || e.altKey ? only(t) : toggle(t))} onDblClick={() => only(t)} data-tip="Shift: only this one">
                      <i class={t === "page" ? "dot square" : t === "correction" ? "dot diamond" : "dot"} data-type={t} classList={{ plain: by() !== "type" }} aria-hidden="true" />
                      <span>{t === "page" ? "pages" : t}</span><span class="count">{(counts().get(t) ?? 0).toLocaleString("en")}</span>
                    </button>
                  </li>
                )}
              </For>
            </ul>
            <div class="line"><span>Expired and replaced</span><Switch label="Expired and replaced" on={hiddenToo()} onChange={setHiddenToo} /></div>
            <div class="line"><span>Without links</span><Switch label="Without links" on={alone()} onChange={setAlone} /></div>
          </div>
          <Show when={by() === "workspace"}>
            <ul class="graph-key"><For each={names()}>{(n, i) => <li><i class="dot" style={{ background: css(colours().group(i())) }} />{n}</li>}</For></ul>
          </Show>
          <Show when={by() === "worth"}>
            <div class="graph-ramp"><i style={{ background: `linear-gradient(90deg, ${[0, 0.25, 0.5, 0.75, 1].map((v) => css(mix(mix(colours().bg, colours().ink, 0.25), colours().type("note"), v))).join(",")})` }} /><span>little</span><span>much</span></div>
          </Show>
        </Show>
      </section>

      <div class="graph-tools" role="toolbar" aria-label="View">
        <Show when={busy()}><span class="graph-busy" role="status">arranging</span></Show>
        <IconButton icon="list" label="The same items as a list" on={list()} onClick={() => (setList(!list()), select(null))} />
        <IconButton icon="minus" label="Smaller" keys="−" onClick={() => scene()?.zoom(1 / 1.35)} />
        <IconButton icon="plus" label="Larger" keys="+" onClick={() => scene()?.zoom(1.35)} />
        <IconButton icon="fit" label="All in view" keys="0" onClick={() => scene()?.fit()} />
      </div>

      <Show when={tip() && !(chosen() === tip()!.n.id) && tip()}>
        {(t) => (
          <div class="graph-tip" classList={{ left: t().x > box.clientWidth - 280 }} style={{ left: `${t().x}px`, top: `${t().y}px` }}>
            <b>{plainTitle(t().n.title)}</b>
            <small><Mark of={markOfNode(t().n)} size={13} />{say(t().n)}</small>
            <small class="dim">{t().n.address ?? t().n.workspace}{degree().get(t().n.id) ? ` · ${count(degree().get(t().n.id)!, "link")}` : ""}</small>
          </div>
        )}
      </Show>

      <Show when={chosen() && !list()}>
        <aside class="graph-side" aria-label="The chosen item">
          <Show when={chosen()} keyed>{(id) => (id.startsWith("p_") ? <PageView id={id} peek onClose={() => select(null)} /> : <EntryView id={id} peek onClose={() => select(null)} />)}</Show>
        </aside>
      </Show>
      <Show when={list()}>
        <aside class="graph-side list" aria-label="List of the graph">
          <header class="bar"><h2>{count(rows().length, "item")}</h2><span class="bar-space" /><IconButton icon="close" label="Close the list" onClick={() => setList(false)} /></header>
          <Virtual id="graph-list" label="Items of the graph" count={rows().length} height={44} active={row()} onActive={(i) => (setRow(i), rows()[i] && (select(rows()[i]!.id), scene()?.choose(rows()[i]!.id, true)))} onOpen={(i) => rows()[i] && row() === i && failed() && open(rows()[i]!.id)}>
            {(i) => (
              <Show when={rows()[i]}>
                {(n) => <div class="entry-row small"><Mark of={markOfNode(n())} size={14} /><div class="entry-text"><p>{plainTitle(n().title)}</p><small><span>{say(n())}</span></small></div><a class="icon-button" href={hrefOf(n().id)} aria-label="Open" onClick={(e) => e.stopPropagation()}><Icon name="right" size={10} /></a></div>}
              </Show>
            )}
          </Virtual>
        </aside>
      </Show>

      <Show when={failed()}><Empty title="This window cannot draw the graph">It needs WebGL 2. The list has the same items.</Empty></Show>
      <Show when={!index().ready}><Show when={indexError()} fallback={<Loading />}>{(e) => <Failure error={e()} retry={() => void loadIndex()} />}</Show></Show>
      <Show when={index().ready && !visible().length && !failed()}>
        <Empty title={nodesInView().length ? "All is filtered out" : "Nothing to show yet"} action={nodesInView().length ? <Button onClick={() => (setOff(new Set<string>()), setHiddenToo(true), setAlone(true))}>Show all</Button> : undefined}>{nodesInView().length ? "Turn on a type at the left." : "The graph grows when agents save entries and write pages."}</Empty>
      </Show>
    </div>
  );
}
