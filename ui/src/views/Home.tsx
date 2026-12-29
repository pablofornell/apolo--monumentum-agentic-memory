// Home: what is the state of this memory, and what needs me?
import { batch, createEffect, createMemo, createSignal, For, on, onCleanup, Show } from "solid-js";
import { type Activity, ENTRY_TYPES, type Overview } from "../api/types";
import { upkeep } from "../lib/connect";
import { clamp, fitRows, keepRows } from "../lib/fit";
import { dayTitle, shortDay } from "../lib/time";
import { count } from "../lib/text";
import { api, can, feed, homeWorkspace, index, inView, nodesInView, now, onActivity, workspace, workspaces } from "../state/app";
import { useQuery } from "../state/query";
import { settings } from "../state/settings";
import { Button, CopyButton, Load, Strata } from "../ui/controls";
import { CrossSection } from "../ui/CrossSection";
import { Icon, type IconName } from "../ui/icons";
import { ActivityLine, lineHeight } from "../ui/Item";
import { Dot } from "../ui/Mark";
import { heightOf, media, WIDE, windowSize } from "../ui/room";
import { ConnectText } from "./Agents";
import { newEntry } from "./forms";
import { SessionRow } from "./Sessions";

export default function Home() {
  const q = useQuery(() => workspace() ?? "*", () => api().overview(inView()), { remember: "overview" });
  const empty = (o: Overview) => !o.counts.entries && !o.counts.pages && !o.counts.sessions_open;
  const purpose = () => workspaces().find((w) => w.name === workspace())?.purpose || "No purpose yet. Agents read it first, so write it in the settings.";
  const wide = media(WIDE);
  return (
    <div class="home">
      <Load q={q}>
        {(o) => (
          <Show when={!empty(o())} fallback={<FirstRun />}>
            <header class="home-head">
              <div><h1>{workspace() ?? "All workspaces"}</h1><p><Show when={workspace()} fallback={<a href="#/workspaces">{count(workspaces().length, "workspace")}</a>}>{purpose()}</Show></p></div>
              <Show when={can("save")}><Button icon="plus" onClick={newEntry}>New entry</Button></Show>
            </header>
            <Numbers o={o()} />
            <div class="home-grid">
              <div class="home-main">
                <section>
                  <header class="home-title"><h2 class="label">What is in it</h2><span class="hint">Each block is one memory. It fades with time, and use makes it bright again.</span></header>
                  <Show when={index().ready} fallback={<div class="section-wait"><Strata moving /></div>}><CrossSection /></Show>
                  <Legend />
                </section>
                <section>
                  <header class="home-title"><h2 class="label">30 days</h2><span class="chart-key"><i class="up" /> written <i class="down" /> used</span></header>
                  <Days days={o().days} />
                </section>
                <Show when={!wide()}><OpenSessions n={o().counts.sessions_open} /></Show>
              </div>
              <aside class="home-side">
                <div class="home-needs">
                  <Needs o={o()} />
                  <Show when={wide()}><OpenSessions n={o().counts.sessions_open} /></Show>
                </div>
                <Live first={o().activity} />
              </aside>
            </div>
          </Show>
        )}
      </Load>
    </div>
  );
}

function Numbers(props: { o: Overview }) {
  const c = () => props.o.counts;
  const list = (): { n: number; name: string; to: string; note?: string }[] => [
    { n: c().in_force, name: "entries in force", to: "#/journal", note: c().expired + c().superseded ? `${(c().expired + c().superseded).toLocaleString("en")} hidden` : undefined },
    { n: c().pages, name: "pages", to: "#/knowledge" },
    { n: c().corrections, name: "corrections", to: "#/journal?type=correction" },
    { n: c().candidates, name: "candidates", to: "#/journal?state=candidate", note: c().candidates ? "ready for a page" : undefined },
    { n: c().waiting, name: "wait for a page", to: "#/journal?state=waiting" },
  ];
  return (
    <ul class="numbers">
      <For each={list()}>{(x) => <li><a href={x.to}><b>{x.n.toLocaleString("en")}</b><span>{x.name}</span><Show when={x.note}><small>{x.note}</small></Show></a></li>}</For>
    </ul>
  );
}

const Legend = () => {
  const types = createMemo(() => {
    const n = new Map<string, number>();
    for (const x of nodesInView()) if (x.kind === "entry" && x.state === "in_force") n.set(x.type, (n.get(x.type) ?? 0) + 1);
    return ENTRY_TYPES.filter((t) => n.has(t)).map((t) => ({ t, n: n.get(t)! }));
  });
  return (
    <ul class="legend">
      <For each={types()}>{(x) => <li><a href={`#/journal?type=${x.t}`}><Dot type={x.t} />{x.t} <span class="count">{x.n}</span></a></li>}</For>
      <li><a href="#/journal?state=expired"><i class="dot hollow" />hidden</a></li>
    </ul>
  );
};

/** Above the line: what agents and people wrote. Below: what helped. One scale for both. */
function Days(props: { days: Overview["days"] }) {
  const [at, setAt] = createSignal<number | null>(null);
  const top = createMemo(() => Math.max(4, ...props.days.map((d) => Math.max(d.saved, d.used))));
  const W = 600;
  const H = 56;
  const step = () => W / props.days.length;
  const day = () => props.days[at() ?? props.days.length - 1];
  const sum = (k: "saved" | "used") => props.days.reduce((n, d) => n + d[k], 0);
  const move = (e: KeyboardEvent) => {
    const by = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!by) return;
    e.preventDefault();
    setAt(Math.max(0, Math.min(props.days.length - 1, (at() ?? props.days.length) + by)));
  };
  return (
    <div class="days">
      <svg
        viewBox={`0 0 ${W} ${H * 2 + 1}`} preserveAspectRatio="none" role="img" tabindex="0"
        aria-label={`The last 30 days: ${sum("saved")} written, ${sum("used")} used. Move with the arrow keys.`}
        onKeyDown={move} onBlur={() => setAt(null)} onPointerLeave={() => setAt(null)}
        onPointerMove={(e) => { const r = e.currentTarget.getBoundingClientRect(); setAt(Math.max(0, Math.min(props.days.length - 1, Math.floor(((e.clientX - r.left) / r.width) * props.days.length)))); }}
      >
        <For each={props.days}>
          {(d, i) => (
            <g classList={{ on: at() === i() }}>
              <rect class="hit-area" x={i() * step()} y="0" width={step()} height={H * 2 + 1} />
              <rect class="up" x={i() * step() + step() * 0.18} width={step() * 0.64} y={H - (d.saved / top()) * H} height={(d.saved / top()) * H} />
              <rect class="down" x={i() * step() + step() * 0.18} width={step() * 0.64} y={H + 1} height={(d.used / top()) * H} />
            </g>
          )}
        </For>
        <rect class="axis" x="0" y={H} width={W} height="1" />
      </svg>
      <p class="days-text" aria-live="polite">
        <span>{props.days[0] ? shortDay(props.days[0].day) : ""}</span>
        <Show when={day()}>{(d) => <span class="days-now"><b>{at() === null ? "Today" : shortDay(d().day)}</b> {d().saved} written, {d().used} used, {d().shown} shown, {d().changed} changed</span>}</Show>
        <span>today</span>
      </p>
    </div>
  );
}

function Needs(props: { o: Overview }) {
  const health = useQuery(() => workspace() ?? "*", () => api().health(inView()), { remember: "health" });
  const held = useQuery(() => (props.o.counts.held ? `${workspace()}|${props.o.counts.held}` : null), () => api().changes({ workspace: inView(), state: "held", limit: 9 }), { keep: true });
  const wide = media(WIDE);
  /** Not so many that the log has no place below them. On a wide window it has its own column. */
  const most = () => (wide() ? clamp(3, Math.floor((windowSize().height - 700) / 60), 8) : windowSize().height < 1000 && windowSize().width > 920 ? 2 : 3);
  /** One is not worth a line that says "1 more". */
  const shown = () => (props.o.counts.held <= most() + 1 ? props.o.counts.held : most());
  const list = createMemo(() => {
    const h = health.data;
    const out: { n: number; text: string; to: string; icon: IconName }[] = [];
    const add = (n: number | undefined, text: string, to: string, icon: IconName) => n && out.push({ n, text, to, icon });
    add(h?.contradictions?.length, h?.contradictions?.length === 1 ? "contradiction between pages" : "contradictions between pages", "#/health", "warning");
    add(h?.stale_sources?.length, h?.stale_sources?.length === 1 ? "page with an old source" : "pages with an old source", "#/health", "history");
    add(h?.broken_links?.length, h?.broken_links?.length === 1 ? "broken link" : "broken links", "#/health", "link");
    return out;
  });
  const work = () => props.o.counts.waiting + props.o.counts.candidates > 0;
  return (
    <section class="needs">
      <h2 class="label">Needs you</h2>
      <Show when={props.o.counts.held || list().length} fallback={<p class="needs-none"><Icon name="check" size={13} /> Nothing. The agents can go on.</p>}>
        <ul>
          <Show when={props.o.counts.held}>
            <For each={held.data?.items.slice(0, shown())}>{(c) => <li><a class="need held" href={`#/review/${c.id}`}><i class="change-sign" aria-hidden="true" /><span><b>{c.note}</b><small>{c.author} · {c.workspace} · waits for you</small></span><Icon name="right" size={10} /></a></li>}</For>
            <Show when={props.o.counts.held > shown()}><li><a class="need more" href="#/review">{count(props.o.counts.held - shown(), "more change")}</a></li></Show>
          </Show>
          <For each={list()}>{(x) => <li><a class="need" href={x.to}><Icon name={x.icon} size={13} /><span><b>{x.n}</b> {x.text}</span><Icon name="right" size={10} /></a></li>}</For>
        </ul>
      </Show>
      <Show when={work()}>
        <div class="need-agent"><p><b>{props.o.counts.waiting}</b> {props.o.counts.waiting === 1 ? "entry waits" : "entries wait"} for a page. An agent can compile them.</p><CopyButton text={upkeep("compile", homeWorkspace())} label="Copy the text for the agent" /></div>
      </Show>
    </section>
  );
}

function OpenSessions(props: { n: number }) {
  const q = useQuery(() => (props.n ? `${workspace()}|${props.n}` : null), () => api().sessions({ workspace: inView(), limit: 50 }), { keep: true });
  const open = () => q.data?.items.filter((s) => !s.closed_at).slice(0, 6) ?? [];
  return (
    <Show when={props.n && open().length}>
      <section class="at-work"><h2 class="label">At work now</h2><ul class="open-sessions"><For each={open()}>{(s) => <li><a href={`#/sessions/${s.id}`}><SessionRow s={s} /></a></li>}</For></ul></section>
    </Show>
  );
}

/**
 * The log, as long as its place: whole rows only, as many as the window has room for. The person can ask for more of it,
 * and only then the page grows.
 */
function Live(props: { first: Activity[] }) {
  let box!: HTMLOListElement;
  const PART = 50;
  const room = heightOf(() => box);
  const [all, setAll] = createSignal(false);
  /** All rows that were here: each overview has only the newest ones, and the person or a high window asks for older ones. */
  const [kept, setKept] = createSignal<Activity[]>([]);
  /** The live events before this one are not used: after a lost connection, rows are missing between them and the newest. */
  const [floor, setFloor] = createSignal(0);
  const [state, setState] = createSignal<"" | "busy" | "failed" | "end">("");
  const reset = () => (setKept([]), setFloor(0), setState(""));
  createEffect(on(workspace, () => (reset(), setAll(false)), { defer: true }));
  createEffect(on(() => props.first, (first) => {
    const { kept: list, joined } = keepRows(kept(), first, feed());
    if (!joined) (setFloor(Math.min(...first.map((a) => a.id))), setState(""));
    setKept(list);
  }));
  // The text of a deleted item must not stay here.
  onCleanup(onActivity((a) => {
    if (a.action === "delete") setKept((l) => (a.items.length ? l.map((x) => (x.items.some((id) => a.items.includes(id)) ? { ...x, text: null } : x)) : l.filter((x) => x.workspace !== a.workspace)));
  }));
  // The first rows come from the overview, and the new ones from the stream.
  const rows = createMemo(() => {
    const by = new Map<number, Activity>();
    for (const a of [...kept(), ...props.first, ...feed()]) if (a.id >= floor() && (!workspace() || a.workspace === workspace())) by.set(a.id, a);
    return [...by.values()].sort((a, b) => b.id - a.id);
  });
  /** The name of the day above its first row. "Today" needs none. */
  const days = createMemo(() => {
    let before = "Today";
    return rows().map((a) => {
      const title = dayTitle(a.at, now());
      const first = title !== before;
      before = title;
      return first ? title : undefined;
    });
  });
  const shown = createMemo(() => (all() ? rows() : rows().slice(0, fitRows(rows().map((a, i) => lineHeight(a, !!days()[i]) * settings.scale), room()))));
  const load = async () => {
    if (state() === "busy") return;
    const of = workspace();
    setState("busy");
    try {
      const { items } = await api().activity({ workspace: inView(), before: rows().at(-1)?.id, limit: PART });
      if (of !== workspace()) return;
      batch(() => {
        // They join the rows in view without a hole, so the floor goes down with them.
        if (items.length) setFloor((f) => Math.min(f, ...items.map((a) => a.id)));
        setKept((l) => [...l, ...items]);
      });
      setState(items.length < PART ? "end" : "");
    } catch {
      setState("failed");
    }
  };
  /** After "Show less" the box still has its old height for a moment, and all rows seem to fit. */
  const [settling, setSettling] = createSignal(false);
  createEffect(on(room, () => setSettling(false), { defer: true }));
  createEffect(() => !all() && !settling() && !state() && room() > 0 && rows().length > 0 && shown().length === rows().length && void load());
  const more = () => {
    if (all() || shown().length === rows().length) void load();
    setAll(true);
  };
  return (
    <section class="live" classList={{ all: all() }}>
      <h2 class="label">Activity</h2>
      <ol ref={box} class="timeline">
        <For each={shown()} fallback={<Show when={!rows().length}><li class="hint">Nothing happened yet.</li></Show>}>
          {(a, i) => <ActivityLine a={a} day={days()[i()]} last={i() === shown().length - 1 || !!days()[i() + 1]} />}
        </For>
      </ol>
      <footer class="live-foot">
        <Show when={shown().length < rows().length || (state() !== "end" && rows().length > 0)}><button type="button" class="text-button" disabled={state() === "busy"} onClick={more}>{state() === "failed" ? "Try again" : "Show older"}</button></Show>
        <Show when={all()}><button type="button" class="text-button" onClick={() => (setSettling(true), setAll(false))}>Show less</button></Show>
        <a href="#/sessions">All sessions</a>
      </footer>
    </section>
  );
}

function FirstRun() {
  return (
    <div class="first">
      <Strata />
      <h1>This memory is empty</h1>
      <p class="first-lead">Agents write down what they learn, and look it up before they act. What helps becomes knowledge. What nobody uses fades.</p>
      <ol class="first-steps">
        <li><div><h2>Connect an agent</h2><p>One command. After it, the agent knows what to do.</p><ConnectText /></div></li>
        <li><div><h2>Let it work</h2><p>Each project gets its own workspace when an agent opens it. You see here, live, what the agent reads and saves.</p></div></li>
        <li><div><h2>Correct it</h2><p>You are the only one who can correct, protect and take back. A correction is the first thing that each agent reads.</p><Show when={can("save")}><Button icon="plus" onClick={newEntry}>Write the first entry</Button></Show></div></li>
      </ol>
    </div>
  );
}
