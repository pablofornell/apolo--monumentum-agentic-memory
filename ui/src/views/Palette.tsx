// Ctrl K: one box that finds items, commands and workspaces.
import { createEffect, createMemo, createSignal, For, type JSX, on, onCleanup, Show } from "solid-js";
import type { Hit } from "../api/types";
import { match, type Range } from "../lib/fuzzy";
import { plainTitle } from "../lib/markdown-text";
import { marked } from "../lib/text";
import { api, go, index, inView, now, open, workspace } from "../state/app";
import { decayOf } from "../lib/clock";
import { Hits } from "../ui/controls";
import { Dialog } from "../ui/Dialog";
import { Icon } from "../ui/icons";
import { Mark, markOfNode } from "../ui/Mark";
import { commands } from "./commands";
import { markOfHit } from "./Search";

interface Item {
  sign: JSX.Element;
  body: JSX.Element;
  aside?: string;
  keys?: string;
  run(): void;
}
type Entry = { group: string } | Item;
const isItem = (e: Entry): e is Item => "run" in e;

/** The letters that match are bold, as `monu` in the wordmark. */
function Found(props: { text: string; ranges: Range[] }) {
  const parts = () => {
    const out: { text: string; bold: boolean }[] = [];
    let at = 0;
    for (const [a, b] of props.ranges) {
      out.push({ text: props.text.slice(at, a), bold: false }, { text: props.text.slice(a, b), bold: true });
      at = b;
    }
    return [...out, { text: props.text.slice(at), bold: false }].filter((p) => p.text);
  };
  return <For each={parts()}>{(p) => (p.bold ? <b>{p.text}</b> : p.text)}</For>;
}

export default function Palette(props: { start?: string; onClose(): void }) {
  let list!: HTMLDivElement;
  const [text, setText] = createSignal(props.start ?? "");
  const [active, setActive] = createSignal(0);
  const [hits, setHits] = createSignal<Hit[]>([]);
  let turn = 0;
  let timer = 0;
  // Titles are here already. The server searches the text, and its answer comes a moment later below them.
  createEffect(
    on(text, (raw) => {
      clearTimeout(timer);
      const q = raw.trim();
      const mine = ++turn;
      setActive(0);
      setHits([]);
      if (q.length < 2 || q.startsWith(">")) return;
      timer = window.setTimeout(async () => {
        const r = await api().search({ q, workspace: inView(), limit: 12 }).catch(() => null);
        if (mine === turn && r) setHits(r.hits);
      }, 140);
    }),
  );
  onCleanup(() => clearTimeout(timer));

  const commandItems = (q: string, limit: number): Item[] =>
    commands()
      .filter((c) => !c.when || c.when())
      .map((c) => ({ c, m: match(q, c.name) }))
      .filter((x) => x.m)
      .sort((a, b) => (q ? b.m!.score - a.m!.score : 0))
      .slice(0, limit)
      .map(({ c, m }) => ({ sign: <Icon name={c.icon} size={13} />, body: <Found text={c.name} ranges={m!.ranges} />, keys: c.keys, run: c.run }));
  const nodes = createMemo(() => index().nodes.filter((n) => n.state === "in_force" && (!workspace() || n.workspace === workspace() || n.workspace === "shared")));

  const entries = createMemo<Entry[]>(() => {
    const raw = text().trim();
    if (raw.startsWith(">")) return commandItems(raw.slice(1).trim(), 60);
    if (!raw) {
      const best = [...nodes()].sort((a, b) => b.weight * (b.kind === "page" ? 2 : decayOf(b.type, b.fresh_from, now())) - a.weight * (a.kind === "page" ? 2 : decayOf(a.type, a.fresh_from, now()))).slice(0, 7);
      return [
        ...(best.length ? [{ group: "Worth the most now" }] : []),
        ...best.map((n): Item => ({ sign: <Mark of={markOfNode(n)} />, body: plainTitle(n.title), aside: n.address ?? n.type, run: () => open(n.id) })),
        { group: "Commands" },
        ...commandItems("", 60),
      ];
    }
    const titles = nodes()
      .map((n) => ({ n, t: plainTitle(n.title), m: match(raw, plainTitle(n.title)) ?? (n.address && match(raw, n.address) ? { score: 500, ranges: [] } : null) }))
      .filter((x) => x.m)
      .sort((a, b) => b.m!.score + (b.n.kind === "page" ? 60 : 0) - a.m!.score - (a.n.kind === "page" ? 60 : 0))
      .slice(0, 8);
    const seen = new Set(titles.map((x) => x.n.id));
    const cmd = commandItems(raw, 5);
    const inText = hits().filter((h) => !seen.has(h.id)).slice(0, 8);
    return [
      ...(titles.length ? [{ group: "Titles" }] : []),
      ...titles.map(({ n, t, m }): Item => ({ sign: <Mark of={markOfNode(n)} />, body: <Found text={t} ranges={m!.ranges} />, aside: n.address ?? n.type, run: () => open(n.id) })),
      { group: "" },
      { sign: <Icon name="search" size={13} />, body: <>Search <b>{raw}</b> in all text, with the reasons</>, run: () => go("search", null, { q: raw }) },
      ...(cmd.length ? [{ group: "Commands" }, ...cmd] : []),
      ...(inText.length ? [{ group: "In the text" }] : []),
      ...inText.map((h): Item => ({ sign: <Mark of={markOfHit(h)} />, body: <span class="palette-hit"><span>{plainTitle(h.title)}</span><small><Hits parts={marked(h.snippet)} /></small></span>, run: () => open(h.id) })),
    ];
  });
  const items = createMemo(() => entries().filter(isItem));
  createEffect(() => {
    if (active() === 0) list.scrollTop = 0;
    else list.querySelector("[aria-selected=true]")?.scrollIntoView({ block: "nearest" });
  });
  const run = (i: Item | undefined) => {
    if (!i) return;
    props.onClose();
    i.run();
  };
  const onKey = (e: KeyboardEvent) => {
    const n = items().length;
    const to = { ArrowDown: active() + 1, ArrowUp: active() - 1, PageDown: Math.min(n - 1, active() + 8), PageUp: Math.max(0, active() - 8) }[e.key];
    if (to !== undefined) setActive(n ? (to + n) % n : 0);
    else if (e.key === "Enter" && !e.isComposing) run(items()[active()]);
    else return;
    e.preventDefault();
  };
  return (
    <Dialog label="Search" class="palette" plain onClose={props.onClose}>
      <div class="palette-input">
        <Icon name="search" size={15} />
        <input autofocus role="combobox" aria-expanded="true" aria-controls="palette-list" aria-activedescendant={items().length ? `hit-${active()}` : undefined} aria-label="Find a page, an entry or a command" placeholder="Find a page, an entry or a command" autocomplete="off" spellcheck={false} value={text()} onInput={(e) => setText(e.currentTarget.value)} onKeyDown={onKey} />
        <Show when={workspace()}><span class="tag">{workspace()}</span></Show>
      </div>
      <div ref={list} id="palette-list" class="palette-list" role="listbox" aria-label="Results">
        <For each={entries()}>
          {(e) => {
            if (!isItem(e)) return e.group ? <div class="label" role="presentation">{e.group}</div> : <hr />;
            const i = items().indexOf(e);
            return (
              <div id={`hit-${i}`} class="palette-item" role="option" aria-selected={active() === i} onPointerMove={() => active() !== i && setActive(i)} onClick={() => run(e)}>
                <span class="palette-sign">{e.sign}</span>
                <span class="palette-body">{e.body}</span>
                <Show when={e.aside}><span class="palette-aside">{e.aside}</span></Show>
                <Show when={e.keys}><kbd>{e.keys}</kbd></Show>
              </div>
            );
          }}
        </For>
      </div>
      <footer class="palette-foot"><span><kbd>↑↓</kbd> choose</span><span><kbd>↵</kbd> open</span><span><kbd>&gt;</kbd> only commands</span></footer>
    </Dialog>
  );
}
