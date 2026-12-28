// The full search: what do we know about this, and why is it in this order?
import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show } from "solid-js";
import type { Hit } from "../api/types";
import { decayOf } from "../lib/clock";
import { plainTitle } from "../lib/markdown-text";
import { ago } from "../lib/time";
import { count, marked, percent } from "../lib/text";
import { api, hrefOf, index, inView, now, route, setParams, workspace } from "../state/app";
import { useQuery } from "../state/query";
import { Empty, Hits, Load, Switch } from "../ui/controls";
import { Icon } from "../ui/icons";
import { Mark, type MarkData, markOfNode } from "../ui/Mark";

/** The index has more facts than a hit. An item that came a moment ago can be missing there. */
export const markOfHit = (h: Hit): MarkData => {
  const n = index().byId.get(h.id);
  return n ? markOfNode(n) : { kind: h.kind, type: h.type, life: null, worth: h.kind === "page" ? 1 : h.factors.decay, state: h.state };
};
const STATE = { in_force: "", expired: "expired", superseded: "replaced", retired: "retired" };
const FACTORS: { key: keyof Hit["factors"]; name: string; top: number; what: string }[] = [
  { key: "relevance", name: "relevance", top: 1, what: "How well the words match" },
  { key: "decay", name: "decay", top: 1, what: "Time since the last use" },
  { key: "confidence", name: "confidence", top: 1.5, what: "A page counts more than a note, and less when a person corrected a source of it" },
  { key: "usefulness", name: "usefulness", top: 2, what: "What agents reported" },
  { key: "pinned", name: "pinned", top: 1.5, what: "A pin counts 1.5" },
];

export default function Search() {
  let input!: HTMLInputElement;
  const text = createMemo(() => route().params.q ?? "");
  const all = () => route().params.hidden === "1";
  const [typed, setTyped] = createSignal(text());
  createEffect(on(text, (t) => t !== typed().trim() && setTyped(t), { defer: true }));
  let timer = 0;
  const type = (v: string) => {
    setTyped(v);
    clearTimeout(timer);
    timer = window.setTimeout(() => setParams({ q: v.trim() || null }), 180);
  };
  onMount(() => input.focus());
  onCleanup(() => clearTimeout(timer));
  const q = useQuery(() => (text() ? `${workspace()}|${all()}|${text()}` : null), () => api().search({ q: text(), workspace: inView(), include_hidden: all() || undefined, limit: 60 }), { keep: true });
  const hidden = () => (q.data ? q.data.hidden.expired + q.data.hidden.superseded + q.data.hidden.retired : 0);
  const hiddenText = () => {
    const h = q.data!.hidden;
    return [h.expired && `${h.expired} expired`, h.superseded && `${h.superseded} replaced`, h.retired && `${h.retired} retired`].filter(Boolean).join(", ");
  };
  const move = (e: KeyboardEvent & { currentTarget: HTMLElement }) => {
    const by = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (!by) return;
    const links = [...e.currentTarget.querySelectorAll<HTMLElement>(".hit > a")];
    const i = links.indexOf(document.activeElement as HTMLElement) + by;
    e.preventDefault();
    if (i < 0) input.focus();
    else links[Math.min(i, links.length - 1)]?.focus();
  };
  return (
    <div class="sheet search-view" onKeyDown={move}>
      <header class="search-head">
        <Icon name="search" size={18} />
        <input ref={input} type="search" aria-label="Search the memory" placeholder={workspace() ? `Search in ${workspace()} and shared` : "Search in all workspaces"} value={typed()} onInput={(e) => type(e.currentTarget.value)} />
      </header>
      <div class="sheet-body">
        <Show when={text()} fallback={<Empty title="Search the memory">Accents and capital letters do not count. The last word can be incomplete.</Empty>}>
          <Load q={q}>
            {(d) => (
              <>
                <div class="search-info">
                  <span aria-live="polite">{count(d().hits.length, "result")}</span>
                  <Show when={hidden()}><span class="hidden-note"><Icon name="eye" size={13} /> {all() ? "Also shows" : "Hidden"}: {hiddenText()}</span></Show>
                  <Show when={hidden() || all()}><label class="line"><span>Include them</span><Switch label="Include hidden items" on={all()} onChange={(v) => setParams({ hidden: v ? "1" : null })} /></label></Show>
                </div>
                <Show when={d().hits.length} fallback={<Empty title={`Nothing in force matches "${text()}"`}>{hidden() ? "But there are hidden items. Turn on the switch above." : "Try fewer words."}</Empty>}>
                  <ol class="hits"><For each={d().hits}>{(h) => <HitRow h={h} />}</For></ol>
                </Show>
              </>
            )}
          </Load>
        </Show>
      </div>
    </div>
  );
}

function HitRow(props: { h: Hit }) {
  const h = () => props.h;
  const fresh = () => index().byId.get(h().id)?.fresh_from;
  return (
    <li class="hit" classList={{ gone: h().state !== "in_force" }}>
      <a href={hrefOf(h().id)}>
        <Mark of={markOfHit(h())} />
        <div>
          <h2>{plainTitle(h().title)}</h2>
          <p><Hits parts={marked(h().snippet)} /></p>
          <small><span>{h().type}</span><span>{h().workspace}{h().address ? ` / ${h().address}` : ""}</span><Show when={fresh()}>{(f) => <span>{ago(f(), now())}</span>}</Show><Show when={STATE[h().state]}><span class="tag">{STATE[h().state]}</span></Show><Show when={h().kind === "page" && h().state === "in_force" && h().factors.confidence < 1}><span class="tag alert">outdated</span></Show></small>
        </div>
      </a>
      <dl class="factors" aria-label={`Score ${h().score.toFixed(2)}`}>
        <For each={FACTORS}>
          {(f) => (
            <div data-tip={`${f.what}: ${f.key === "decay" && h().kind === "entry" && fresh() ? percent(decayOf(h().type, fresh()!, now())) : h().factors[f.key].toFixed(2)}`} classList={{ neutral: h().factors[f.key] === 1 && f.key !== "relevance" }}>
              <dt>{f.name}</dt>
              <dd><i style={{ transform: `scaleY(${Math.min(1, h().factors[f.key] / f.top)})` }} /><span>{h().factors[f.key].toFixed(2)}</span></dd>
            </div>
          )}
        </For>
        <div class="score"><dt>score</dt><dd><span>{h().score.toFixed(2)}</span></dd></div>
      </dl>
    </li>
  );
}
