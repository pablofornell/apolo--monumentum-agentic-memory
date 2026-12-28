// Sessions: what did one agent read, use and write, and what misled it?
import { createMemo, For, Show } from "solid-js";
import type { Activity, Evidence, Session, SessionDetail } from "../api/types";
import { ago, clockTime, dateTime, span } from "../lib/time";
import { api, go, inView, now, route, workspace } from "../state/app";
import { usePaged, useQuery, useSelection } from "../state/query";
import { Empty, Failure, IconButton, Load, Loading } from "../ui/controls";
import { ActivityRow, Bar, ItemLink, Split } from "../ui/Item";
import { Virtual } from "../ui/Virtual";

const nameOf = (s: Pick<Session, "task" | "purpose">) => s.task || (s.purpose === "maintenance" ? "Maintenance" : "No task");

export default function Sessions() {
  const list = usePaged(() => workspace() ?? "*", (offset, limit) => api().sessions({ workspace: inView(), offset, limit }));
  const id = () => route().id;
  const { at, show } = useSelection(list, id, (s) => go("sessions", s.id, {}, { replace: !!id() }));
  return (
    <Split
      open={!!id()}
      list={
        <>
          <Bar title="Sessions" count={list.total() ? String(list.total()) : undefined} />
          <div class="list-body">
            <Show when={list.total() !== null} fallback={<Show when={list.error()} fallback={<Loading />}>{(e) => <Failure error={e()} retry={list.retry} />}</Show>}>
              <Show when={list.total()} fallback={<Empty title="No sessions yet">Each agent opens a session when it starts to work.</Empty>}>
                <Virtual id="sessions" label="Sessions" count={list.total()!} height={54} active={at()} reset={list.key()} onRange={list.see} onActive={show}>
                  {(i) => <Show when={list.row(i)} fallback={<div class="row-wait" />}>{(s) => <SessionRow s={s()} />}</Show>}
                </Virtual>
              </Show>
            </Show>
          </div>
        </>
      }
      detail={<Show when={id()} keyed fallback={list.total() === 0 ? null : <Empty title="Choose a session">You see each step: what the agent read, saved and used, and what misled it.</Empty>}>{(s) => <SessionView id={s} />}</Show>}
    />
  );
}

export function SessionRow(props: { s: Session }) {
  const s = () => props.s;
  return (
    <div class="entry-row" classList={{ open: !s().closed_at }}>
      <i class="session-sign" data-open={!s().closed_at} aria-hidden="true" />
      <div class="entry-text">
        <p>{nameOf(s())}</p>
        <small><span>{s().agent}</span><Show when={!workspace()}><span>{s().workspace}</span></Show><Show when={s().purpose === "maintenance"}><span>maintenance</span></Show></small>
      </div>
      <div class="entry-time">
        <span>{s().closed_at ? ago(s().opened_at, now()) : "open"}</span>
        <small><Show when={s().saved}>{s().saved} saved </Show><Show when={s().used}>{s().used} used </Show><Show when={s().misleading}><b class="alert-text">{s().misleading} misled</b></Show></small>
      </div>
    </div>
  );
}

function SessionView(props: { id: string }) {
  const q = useQuery(() => props.id, () => api().session(props.id));
  return <Load q={q}>{(s) => <Body s={s()} />}</Load>;
}

function Body(props: { s: SessionDetail }) {
  const s = () => props.s;
  const steps = createMemo(() => [...s().activity].sort((a, b) => a.id - b.id));
  const of = (f: Evidence["fact"]) => s().evidence.filter((e) => e.fact === f);
  /** The time since the start is what matters in a session. */
  const since = (a: Activity) => (a.at - s().opened_at < 60_000 ? "start" : `+${span(a.at - s().opened_at)}`);
  return (
    <article class="reader">
      <div class="reader-main">
        <header class="reader-head">
          <div class="reader-path">
            <span class="change-state"><i class="session-sign" data-open={!s().closed_at} aria-hidden="true" />{s().closed_at ? "closed" : "open now"}</span><i>/</i><span>{s().workspace}</span>
            <Show when={s().purpose === "maintenance"}><i>/</i><span data-tip="Reading in maintenance does not count as use, and it renews no clock.">maintenance</span></Show>
            <span class="bar-space" />
            <IconButton icon="back" label="Back to the list" class="only-narrow" onClick={() => go("sessions")} />
          </div>
          <h1>{nameOf(s())}</h1>
          <p class="reader-state"><span class="dim">{s().agent} · {dateTime(s().opened_at)}<Show when={s().closed_at}>{(c) => <> to {clockTime(c())} ({span(c() - s().opened_at)})</>}</Show></span></p>
          <Show when={s().summary}><p class="summary">{s().summary}</p></Show>
        </header>
        <h2 class="label">What happened</h2>
        <ol class="timeline"><For each={steps()} fallback={<li class="dim">Nothing yet.</li>}>{(a, i) => <ActivityRow a={a} session from={i() && since(steps()[i() - 1]!) === since(a) ? "" : since(a)} />}</For></ol>
      </div>
      <div class="reader-side">
        <For
          each={[
            { title: "Misled it", list: of("misleading"), none: "Nothing misled it.", alert: true },
            { title: "Helped", list: of("used"), none: "It reported nothing as used." },
            { title: "Shown, not used", list: of("unused"), none: "" },
          ]}
        >
          {(g) => (
            <Show when={g.list.length || (g.none && s().closed_at && s().purpose === "work")}>
              <section class="section"><h3><span>{g.title}</span> <span class="count">{g.list.length}</span></h3>
                <div class="section-body"><Show when={g.list.length} fallback={<p class="dim">{g.none}</p>}><ul class="links" classList={{ misled: g.alert }}><For each={g.list}>{(e) => <li><ItemLink id={e.item} /></li>}</For></ul></Show></div>
              </section>
            </Show>
          )}
        </For>
        <Show when={!s().closed_at}><p class="hint">The agent tells what helped and what misled it when it closes the session.</p></Show>
      </div>
    </article>
  );
}
