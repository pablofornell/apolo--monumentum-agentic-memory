// One entry: what it says, how long it stays and why, and what the agents did with it.
import { createMemo, createSignal, For, Show } from "solid-js";
import type { EntryDetail } from "../api/types";
import { ago, dateTime } from "../lib/time";
import { count } from "../lib/text";
import { plainTitle } from "../lib/markdown-text";
import { api, can, go, now } from "../state/app";
import { togglePin, toggleVerified } from "../state/actions";
import { useQuery } from "../state/query";
import { ClockFigure } from "../ui/ClockFigure";
import { Button, CopyButton, IconButton, Load, Section } from "../ui/controls";
import { DiffView } from "../ui/DiffView";
import { Fact, ItemLink } from "../ui/Item";
import { fade, Mark, markOfEntry } from "../ui/Mark";
import { Markdown } from "../ui/Markdown";
import { openMenu } from "../ui/Menu";
import { correct, setExpiry } from "./forms";
import { deleteEntry } from "./remove";
import type { Evidence, Entry } from "../api/types";

export function Corrections(props: { list: Entry[] }) {
  return (
    <Show when={props.list.length}>
      <aside class="corrections" aria-label="Corrections">
        <For each={props.list}>{(c) => <Correction c={c} />}</For>
      </aside>
    </Show>
  );
}
export function Correction(props: { c: Entry; about?: boolean }) {
  const c = () => props.c;
  return (
    <article>
      <h3><Mark of={markOfEntry(c())} size={14} /> <a href={`#/journal/${c().id}`}>{plainTitle(c().title)}</a></h3>
      <p>{c().content}</p>
      <small>{c().author} · {ago(c().created_at, now())}<Show when={props.about && c().about}>{(id) => <> · about <ItemLink id={id()} plain /></>}</Show></small>
    </article>
  );
}

const FACT = { used: "Used", unused: "Shown, not used", misleading: "Misleading", corrected: "Corrected by a person", undone: "Its change was taken back" } as const;
/** The counters, and the facts behind them. */
export function Usefulness(props: { of: { usefulness: number; for: number; against: number }; evidence?: Evidence[] }) {
  const total = () => props.of.for + props.of.against;
  const groups = createMemo(() => {
    const by = new Map<Evidence["fact"], Evidence[]>();
    for (const e of props.evidence ?? []) by.set(e.fact, [...(by.get(e.fact) ?? []), e]);
    return [...by];
  });
  return (
    <div class="useful">
      <p><strong>{props.of.usefulness.toFixed(2)}</strong> <span class="dim">{props.of.usefulness > 1.05 ? "It helped, so it comes earlier in a search." : props.of.usefulness < 0.95 ? "It misled, so it comes later in a search." : "Neutral. It needs more use to move."}</span></p>
      <div class="balance" role="img" aria-label={`${props.of.for} for, ${props.of.against} against`}>
        <i style={{ "flex-grow": props.of.for / total() }} /><i style={{ "flex-grow": props.of.against / total() }} />
      </div>
      <p class="balance-text"><span>for {props.of.for}</span><span>against {props.of.against}</span></p>
      <Show when={props.evidence}>
        <ul class="evidence">
          <li><span>Start value</span><span class="count">1 and 1</span></li>
          <For each={groups()}>
            {([fact, list]) => (
              <li data-fact={fact}>
                <span>{FACT[fact]}</span>
                <span class="evidence-days">
                  <For each={list.slice(0, 12)}>{(e) => <a href={e.session ? `#/sessions/${e.session}` : undefined} role={e.session ? undefined : "img"} data-tip={`${e.day}, weight ${e.weight}${e.session ? "" : ", by a person"}`} aria-label={`${FACT[fact]} on ${e.day}${e.session ? ": open the session" : ", by a person"}`} />}</For>
                </span>
                <span class="count">{fact === "used" ? "+" : "−"}{list.reduce((n, e) => n + e.weight, 0)}</span>
              </li>
            )}
          </For>
        </ul>
      </Show>
    </div>
  );
}

export function EntryView(props: { id: string; peek?: boolean; onClose?(): void }) {
  const q = useQuery(() => props.id, () => api().entry(props.id));
  return <Load q={q}>{(e) => <Body e={e()} peek={props.peek} onClose={props.onClose} />}</Load>;
}

function Body(props: { e: EntryDetail; peek?: boolean; onClose?(): void }) {
  const e = () => props.e;
  const curate = () => can("curate", e().workspace);
  const [rev, setRev] = createSignal<number | null>(null);
  const title = () => plainTitle(e().title);
  const more = (at: Element) =>
    openMenu(
      at,
      [
        ...(curate() ? [
          { label: e().expires_at === null ? "Set an expiry date" : "Change the expiry date", icon: "clock" as const, run: () => setExpiry(e()) },
          { label: "Correct it", icon: "correct" as const, run: () => correct(e()) },
          { label: "Make a page from it", icon: "knowledge" as const, run: () => go("knowledge", "new", { from: e().id }) },
          null,
        ] : []),
        { label: "Show in the graph", icon: "graph", run: () => go("graph", e().id) },
        { label: "Copy the id", icon: "copy", run: () => void navigator.clipboard?.writeText(e().id) },
        ...(curate() ? [null, { label: "Delete for ever", icon: "trash" as const, danger: true, run: () => deleteEntry(e()) }] : []),
      ],
      "More actions",
    );
  return (
    <article class="reader" classList={{ peek: props.peek }} data-type={e().type}>
      <div class="reader-main">
        <header class="reader-head">
          <div class="reader-path">
            <Mark of={markOfEntry(e())} size={18} />
            <span>{e().type}</span><i>/</i><span>{e().workspace}</span>
            <Show when={e().topic}><i>/</i><code data-tip="The topic. A new entry with this topic revises this one.">{e().topic}</code></Show>
            <span class="bar-space" />
            <Show when={props.peek}><a class="button" href={`#/journal/${e().id}`}>Open</a></Show>
            <Show when={props.onClose}><IconButton icon={props.peek ? "close" : "back"} label={props.peek ? "Close" : "Back to the list"} class={props.peek ? "" : "only-narrow"} onClick={() => props.onClose!()} /></Show>
          </div>
          <h1 class="fades" style={fade(e().in_force ? 0.4 + e().decay * 0.6 : 0)}>{title()}</h1>
          <p class="reader-state">
            <Show when={e().superseded_by}>{(id) => <span class="state-line">Replaced by <ItemLink id={id()} /></span>}</Show>
            <Show when={e().expired && !e().superseded}><span class="state-line">Expired. It is hidden from search and context, not deleted.</span></Show>
            <Show when={e().about}>{(id) => <span class="state-line">About <ItemLink id={id()} /></span>}</Show>
            <Show when={e().candidate}><span class="state-line">Candidate: useful many times. It is ready to become a page.</span></Show>
          </p>
          <div class="actions">
            <Show when={curate()}>
              <Button icon="pin" on={e().pinned} onClick={() => togglePin(e())}>{e().pinned ? "Pinned" : "Pin"}</Button>
              <Button icon="verified" on={!!e().verified_by} tip={e().verified_by ? `${e().verified_by}, ${ago(e().verified_at!, now())}` : undefined} onClick={() => toggleVerified(e())}>{e().verified_by ? "Verified" : "Verify"}</Button>
              <Show when={!props.peek}><Button icon="correct" onClick={() => correct(e())}>Correct</Button></Show>
              <Show when={e().candidate && !props.peek}><Button icon="knowledge" onClick={() => go("knowledge", "new", { from: e().id })}>Make a page</Button></Show>
            </Show>
            <button type="button" class="icon-button" aria-label="More actions" aria-haspopup="menu" data-tip="More actions" onClick={(x) => more(x.currentTarget)}><svg class="icon" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8h.01M8 8h.01M13 8h.01" stroke-width="2" /></svg></button>
          </div>
        </header>
        <Corrections list={e().corrections} />
        <Markdown text={e().content} workspace={e().workspace} />
      </div>
      <div class="reader-side"><div>
        <Section title="Clock"><ClockFigure entry={e()} /></Section>
        <Section title="Usefulness"><Usefulness of={e()} evidence={e().evidence} /></Section>
        </div><div>
        <Show when={e().cited_by.length}>
          <Section title="Cited by" count={e().cited_by.length}><ul class="links"><For each={e().cited_by}>{(p) => <li><ItemLink id={p.id} title={p.title} /></li>}</For></ul></Section>
        </Show>
        <Show when={e().revisions.length > 1}>
          <Section title="History" count={e().revisions.length} closed={props.peek}>
            <ol class="revisions">
              <For each={e().revisions}>
                {(r, i) => (
                  <li>
                    <button type="button" aria-expanded={rev() === r.revision} onClick={() => setRev(rev() === r.revision ? null : r.revision)}>
                      <b>{r.revision}</b><span>{r.author}</span><time>{ago(r.at, now())}</time>
                    </button>
                    <Show when={rev() === r.revision}>
                      <DiffView before={e().revisions[i() + 1]?.content ?? ""} after={r.content} />
                    </Show>
                  </li>
                )}
              </For>
            </ol>
          </Section>
        </Show>
        <Section title="Facts" closed={props.peek}>
          <dl class="facts">
            <Fact name="Written by">{e().author} <span class="dim">({e().author_kind})</span></Fact>
            <Fact name="Written">{dateTime(e().created_at)}</Fact>
            <Fact name="Fresh from">{dateTime(e().fresh_from)}</Fact>
            <Show when={e().session}>{(s) => <Fact name="Session"><a href={`#/sessions/${s()}`}>Open the session</a></Fact>}</Show>
            <Show when={e().repeats}><Fact name="Repeated">{count(e().repeats, "time")}</Fact></Show>
            <Fact name="Id"><CopyButton class="bare" text={e().id} label={e().id} /></Fact>
          </dl>
        </Section>
      </div></div>
    </article>
  );
}
