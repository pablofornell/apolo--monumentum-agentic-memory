// The journal: what did the agents write, and how long does it stay?
import { Show } from "solid-js";
import { ENTRY_TYPES, type Entry, type EntrySort, type EntryState } from "../api/types";
import { clockOf } from "../lib/clock";
import { excerpt, plainTitle } from "../lib/markdown-text";
import { ago, left } from "../lib/time";
import { count } from "../lib/text";
import { api, can, go, inView, lifetimesOf, now, route, setParams, workspace } from "../state/app";
import { togglePin, toggleVerified } from "../state/actions";
import { usePaged, useSelection } from "../state/query";
import { Button, Empty, Failure, Loading, Select } from "../ui/controls";
import { Bar, Split } from "../ui/Item";
import { fade, Mark, markOfEntry } from "../ui/Mark";
import { Virtual } from "../ui/Virtual";
import { EntryView } from "./EntryView";
import { newEntry } from "./forms";

const STATES: { value: EntryState; label: string; hint?: string }[] = [
  { value: "in_force", label: "In force" },
  { value: "waiting", label: "Waiting for a page" },
  { value: "candidate", label: "Candidates" },
  { value: "expired", label: "Expired" },
  { value: "superseded", label: "Replaced" },
  { value: "all", label: "All" },
];
const SORTS: { value: EntrySort; label: string }[] = [{ value: "recent", label: "Newest" }, { value: "useful", label: "Most useful" }, { value: "expiring", label: "Expires first" }];
const NONE: Record<EntryState, string> = {
  in_force: "Agents write here during their work.", waiting: "All entries are in pages, or they are not for pages.", candidate: "An entry becomes a candidate when it was useful in 3 sessions, on 2 different days.",
  expired: "Nothing is past its end.", superseded: "Nothing was replaced.", all: "Agents write here during their work.",
};

/** What the clock says, in two words. */
export function lifeText(e: Entry): string {
  if (e.superseded) return "replaced";
  const c = clockOf(e, now(), lifetimesOf(e.workspace));
  if (c.until !== null) return c.until > now() ? left(c.until, now()) : "expired";
  return { pinned: "pinned", cited: "in a page", candidate: "candidate", none: "stays", date: "", lifetime: "" }[c.rule];
}

export function EntryRow(props: { e: Entry; plain?: boolean }) {
  const e = () => props.e;
  return (
    <div class="entry-row">
      <Mark of={markOfEntry(e())} />
      <div class="entry-text">
        <p class="fades" style={fade(e().in_force ? e().decay : 0)}>{plainTitle(e().title)}</p>
        <small>
          <span>{e().type}</span>
          <Show when={!workspace()}><span>{e().workspace}</span></Show>
          <span>{e().author}</span>
          <span class="entry-excerpt">{excerpt(e().content, 180)}</span>
        </small>
      </div>
      <div class="entry-time">
        <span>{ago(e().updated_at, now())}</span>
        <small>{lifeText(e())}</small>
      </div>
    </div>
  );
}

export default function Journal() {
  const p = () => route().params;
  const state = () => (STATES.some((s) => s.value === p().state) ? (p().state as EntryState) : "in_force");
  const sort = () => (SORTS.some((s) => s.value === p().sort) ? (p().sort as EntrySort) : "recent");
  const type = () => p().type ?? "";
  const key = () => [workspace(), state(), sort(), type()].join("|");
  const list = usePaged(key, (offset, limit) => api().entries({ workspace: inView(), type: type() || undefined, state: state(), sort: sort(), offset, limit }));
  const id = () => route().id;
  const { at, show } = useSelection(list, id, (e) => go("journal", e.id, p(), { replace: id() !== null }));
  const filtered = () => !!type() || state() !== "in_force";
  const onKey = (x: KeyboardEvent) => {
    const e = list.row(at());
    if (x.ctrlKey || x.metaKey || x.altKey || !e || !can("curate", e.workspace)) return;
    if (x.key === "p") void togglePin(e);
    else if (x.key === "v") void toggleVerified(e);
    else return;
    x.preventDefault();
  };
  return (
    <Split
      open={!!id()}
      list={
        <>
          <Bar title="Journal" count={list.total() === null ? undefined : count(list.total()!, "entry", "entries")}>
            <Show when={can("save")}><Button icon="plus" onClick={newEntry}>New</Button></Show>
          </Bar>
          <div class="filters">
            <Select label="State" value={state()} options={STATES} onChange={(v) => setParams({ state: v === "in_force" ? null : v })} />
            <Select label="Type" value={type()} options={[{ value: "", label: "All types" }, ...ENTRY_TYPES.map((t) => ({ value: t as string, label: t }))]} onChange={(v) => setParams({ type: v || null })} />
            <Select label="Order" value={sort()} options={SORTS} onChange={(v) => setParams({ sort: v === "recent" ? null : v })} />
          </div>
          <div class="list-body" onKeyDown={onKey}>
            <Show when={list.total() !== null} fallback={<Show when={list.error()} fallback={<Loading />}>{(e) => <Failure error={e()} retry={list.retry} />}</Show>}>
              <Show
                when={list.total()}
                fallback={<Empty title={filtered() ? "Nothing matches" : "The journal is empty"} action={filtered() ? <Button onClick={() => setParams({ type: null, state: null })}>Show all in force</Button> : undefined}>{NONE[state()]}</Empty>}
              >
                <Virtual id="journal" label="Entries" count={list.total()!} height={54} active={at()} reset={list.key()} onRange={list.see} onActive={show}>
                  {(i) => <Show when={list.row(i)} fallback={<div class="row-wait" />}>{(e) => <EntryRow e={e()} />}</Show>}
                </Virtual>
              </Show>
            </Show>
          </div>
        </>
      }
      detail={
        <Show when={id()} keyed fallback={list.total() === 0 ? null : <Empty title="Choose an entry">The ring shows how much life is left. The core shows how much it is worth now.</Empty>}>
          {(e) => <EntryView id={e} onClose={() => go("journal", null, p())} />}
        </Show>
      }
    />
  );
}
