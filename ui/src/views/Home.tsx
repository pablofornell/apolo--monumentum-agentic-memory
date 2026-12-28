// Home: what is the state of this memory, and what needs me?
import { createMemo, createSignal, For, Show } from "solid-js";
import { type Activity, ENTRY_TYPES, type Overview } from "../api/types";
import { upkeep } from "../lib/connect";
import { dayTitle, shortDay } from "../lib/time";
import { count } from "../lib/text";
import { api, can, feed, homeWorkspace, index, inView, nodesInView, now, workspace, workspaces } from "../state/app";
import { useQuery } from "../state/query";
import { Button, CopyButton, Load, Strata } from "../ui/controls";
import { CrossSection } from "../ui/CrossSection";
import { Icon, type IconName } from "../ui/icons";
import { ActivityRow } from "../ui/Item";
import { Dot } from "../ui/Mark";
import { ConnectText } from "./Agents";
import { newEntry } from "./forms";
import { SessionRow } from "./Sessions";

export default function Home() {
  const q = useQuery(() => workspace() ?? "*", () => api().overview(inView()), { remember: "overview" });
  const empty = (o: Overview) => !o.counts.entries && !o.counts.pages && !o.counts.sessions_open;
  const purpose = () => (workspace() ? workspaces().find((w) => w.name === workspace())?.purpose || "No purpose yet. Agents read it first, so write it in the settings." : count(workspaces().length, "workspace"));
  return (
    <div class="home">
      <Load q={q}>
        {(o) => (
          <Show when={!empty(o())} fallback={<FirstRun />}>
            <header class="home-head">
              <div><h1>{workspace() ?? "All workspaces"}</h1><p>{purpose()}</p></div>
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
              </div>
              <aside class="home-side">
                <Needs o={o()} />
                <OpenSessions n={o().counts.sessions_open} />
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
  const held = useQuery(() => (props.o.counts.held ? `${workspace()}|${props.o.counts.held}` : null), () => api().changes({ workspace: inView(), state: "held", limit: 3 }), { keep: true });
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
            <For each={held.data?.items}>{(c) => <li><a class="need held" href={`#/review/${c.id}`}><i class="change-sign" aria-hidden="true" /><span><b>{c.note}</b><small>{c.author} · {c.workspace} · waits for you</small></span><Icon name="right" size={10} /></a></li>}</For>
            <Show when={props.o.counts.held > 3}><li><a class="need more" href="#/review">{count(props.o.counts.held - 3, "more change")}</a></li></Show>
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
  const open = () => q.data?.items.filter((s) => !s.closed_at).slice(0, 4) ?? [];
  return (
    <Show when={props.n && open().length}>
      <section><h2 class="label">At work now</h2><ul class="open-sessions"><For each={open()}>{(s) => <li><a href={`#/sessions/${s.id}`}><SessionRow s={s} /></a></li>}</For></ul></section>
    </Show>
  );
}

function Live(props: { first: Activity[] }) {
  // The first rows come from the overview, and the new ones from the stream.
  const rows = createMemo(() => {
    const own = feed().filter((a) => !workspace() || a.workspace === workspace());
    const seen = new Set(own.map((a) => a.id));
    return [...own, ...props.first.filter((a) => !seen.has(a.id))].sort((a, b) => b.id - a.id).slice(0, 24);
  });
  const days = createMemo(() => {
    const out: { title: string; rows: Activity[] }[] = [];
    for (const a of rows()) {
      const title = dayTitle(a.at, now());
      if (out.at(-1)?.title === title) out.at(-1)!.rows.push(a);
      else out.push({ title, rows: [a] });
    }
    return out;
  });
  return (
    <section class="live">
      <h2 class="label">Activity</h2>
      <Show when={rows().length} fallback={<p class="hint">Nothing happened yet.</p>}>
        <For each={days().map((d) => d.title)}>{(title) => <><Show when={title !== "Today"}><h3 class="live-day">{title}</h3></Show><ol class="timeline"><For each={days().find((d) => d.title === title)?.rows}>{(a) => <ActivityRow a={a} />}</For></ol></>}</For>
      </Show>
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
