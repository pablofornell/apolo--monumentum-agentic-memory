// Changes of the pages: what waits for a person, and what can be taken back?
import { createEffect, createMemo, createSignal, For, type JSX, on, Show } from "solid-js";
import { ApiError } from "../api/client";
import type { Change, ChangeDetail, ChangeState, Operation, Side } from "../api/types";
import { type Difference, differencesOf, staleOf } from "../lib/details";
import { plainTitle } from "../lib/markdown-text";
import { ago, dateTime } from "../lib/time";
import { count } from "../lib/text";
import { api, can, go, hrefOf, index, inView, now, refresh, route, setParams, workspace } from "../state/app";
import { failed } from "../state/actions";
import { usePaged, useQuery, useSelection } from "../state/query";
import { Button, Empty, Failure, IconButton, Load, Loading, Segmented } from "../ui/controls";
import { DiffCount, DiffView } from "../ui/DiffView";
import { Icon } from "../ui/icons";
import { Bar, ItemLink, Split, WithIds } from "../ui/Item";
import { toast } from "../ui/Toasts";
import { Virtual } from "../ui/Virtual";
import { namesOf, PageFields } from "./ChangeFields";
import { comment } from "./forms";

/** The comment of an undo, if the person followed a link in the refusal: change → text. */
const waiting = new Map<string, string>();

/** The reasons of the contract in words. A reason that we do not know shows as it is. */
const WHY: Record<string, string> = {
  protected: "The page is protected.",
  correction: "A person corrected this item. The change touches it.",
  verified: "It changes a page that a person verified, or it retires or replaces something that a person wrote, verified or pinned.",
};
const why = (r: string) => WHY[r] ?? r;
const STATE: Record<ChangeState, string> = { held: "waits", applied: "applied", rejected: "rejected", undone: "taken back" };

export default function Review() {
  const tab = () => (route().params.state === "all" ? "all" : "held");
  const key = () => `${workspace()}|${tab()}`;
  const list = usePaged(key, (offset, limit) => api().changes({ workspace: inView(), state: tab() === "held" ? "held" : undefined, offset, limit }));
  const id = () => route().id;
  const { at, show } = useSelection(list, id, (c) => go("review", c.id, route().params, { replace: !!id() }));
  // What waits is the reason to be here: the first one opens itself on a wide window.
  const first = createMemo(() => list.row(0)?.id);
  createEffect(on([first, list.key], () => {
    if (!id() && first() && tab() === "held" && innerWidth > 900) go("review", first()!, route().params, { replace: true });
  }));
  return (
    <Split
      open={!!id()}
      list={
        <>
          <Bar title="Review" />
          <div class="filters">
            <Segmented label="Changes" value={tab()} options={[{ value: "held", label: "Waits for you" }, { value: "all", label: "All changes" }]} onChange={(v) => go("review", null, { state: v === "all" ? "all" : null }, { replace: true })} />
          </div>
          <div class="list-body">
            <Show when={list.total() !== null} fallback={<Show when={list.error()} fallback={<Loading />}>{(e) => <Failure error={e()} retry={list.retry} />}</Show>}>
              <Show when={list.total()} fallback={<Empty title={tab() === "held" ? "Nothing waits for you" : "No changes yet"} action={tab() === "held" ? <Button onClick={() => setParams({ state: "all" })}>Show all changes</Button> : undefined}>{tab() === "held" ? "Agents change pages at once. Only a change of something that a person protected, corrected, verified or pinned waits here." : "A change creates, edits or links pages."}</Empty>}>
                <Virtual id="changes" label="Changes" count={list.total()!} height={54} active={at()} reset={list.key()} onRange={list.see} onActive={show}>
                  {(i) => <Show when={list.row(i)} fallback={<div class="row-wait" />}>{(c) => <ChangeRow c={c()} />}</Show>}
                </Virtual>
              </Show>
            </Show>
          </div>
        </>
      }
      detail={
        <Show when={id()} keyed fallback={<Empty title={list.total() === 0 && tab() === "held" ? "All is decided" : "Choose a change"} />}>
          {(c) => <ChangeView id={c} />}
        </Show>
      }
    />
  );
}

function ChangeRow(props: { c: Change }) {
  const c = () => props.c;
  return (
    <div class="entry-row" data-change={c().state}>
      <i class="change-sign" aria-hidden="true" />
      <div class="entry-text">
        <p>{c().note || "No note"}</p>
        <small><span>{c().author}</span><Show when={!workspace()}><span>{c().workspace}</span></Show><span>{c().erased ? "a part was deleted" : count(c().operations.length, "operation")}</span></small>
      </div>
      <div class="entry-time"><span>{ago(c().created_at, now())}</span><small>{STATE[c().state]}</small></div>
    </div>
  );
}

function OperationText(props: { o: Operation; ws: string; before: Side | null }) {
  const o = props.o;
  const page = (a: string) => {
    const n = index().byAddress.get(`${props.ws}:${a}`);
    return n ? <ItemLink id={n.id} /> : <code>{a}</code>;
  };
  switch (o.op) {
    case "create_page": return <>Create the page {page(o.address)}<PageFields o={o} before={null} /></>;
    case "update_page": return <>Edit {page(o.address)}<span class="dim"> on revision {o.base_revision}{o.body !== undefined && ", with a new text"}</span><PageFields o={o} before={props.before} /></>;
    case "retire_page": return <>Retire {page(o.address)}<Show when={o.replaced_by}>{(b) => <>, and use {page(b())} instead</>}</Show></>;
    case "link": return <>Link {page(o.from)} <i>{o.kind.replace("_", " ")}</i> {page(o.to)}</>;
    case "unlink": return <>Remove the link {page(o.from)} <i>{o.kind.replace("_", " ")}</i> {page(o.to)}</>;
    case "supersede": return <>Replace {<ItemLink id={o.entry} />} by {<ItemLink id={o.by} />}</>;
    case "skip": return <Skipped o={o} />;
  }
}
/** One operation can take 500 entries out of the queue. */
function Skipped(props: { o: Extract<Operation, { op: "skip" }> }) {
  const [all, setAll] = createSignal(false);
  const ids = () => props.o.entries;
  const shown = () => (all() || ids().length <= 6 ? ids() : ids().slice(0, 5));
  return (
    <Show when={ids().length !== 1} fallback={<>Do not make a page from <ItemLink id={ids()[0]!} /><span class="dim"> · {props.o.reason}</span></>}>
      Do not make a page from {count(ids().length, "entry", "entries")}<span class="dim"> · {props.o.reason}</span>
      <For each={shown()}>{(id) => <span class="op-more"><ItemLink id={id} /></span>}</For>
      <Show when={shown().length < ids().length}><span class="op-more"><button type="button" class="text-button" onClick={() => setAll(true)}>Show all {ids().length}</button></span></Show>
    </Show>
  );
}

function ChangeView(props: { id: string }) {
  const q = useQuery(() => props.id, () => api().change(props.id));
  return <Load q={q}>{(c) => <Body c={c()} reload={q.refresh} />}</Load>;
}

function Body(props: { c: ChangeDetail; reload(): Promise<void> }) {
  const c = () => props.c;
  const curate = () => can("curate", c().workspace);
  const replacementOf = (entry: string) => c().operations.flatMap((o) => (o.op === "supersede" && o.entry === entry ? [o.by] : []))[0];
  const [busy, setBusy] = createSignal(false);
  let head!: HTMLHeadingElement;
  /** The button of a decision goes away with it. The focus must not fall out of the change. */
  const settle = () => head.isConnected && head.focus({ preventScroll: true });
  const [problem, setProblem] = createSignal<ApiError | null>(null);
  // The person decides about the version that is on the screen, so this is the fingerprint that goes back.
  const approve = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const { id, fingerprint } = c();
      await api().approve(id, fingerprint);
      toast("Approved. The change is applied.", { action: { label: "Show", run: () => go("review", id, { state: "all" }) } });
      refresh();
      settle();
    } catch (e) {
      if (e instanceof ApiError && [400, 404, 409].includes(e.status)) {
        setProblem(e);
        settle();
        await props.reload();
      } else failed(e);
    }
    setBusy(false);
  };
  const reject = () =>
    comment({
      title: "Reject the change", yes: "Reject", label: "Why? (optional)", hint: "The agent and other people can read it in the list of changes.",
      lead: "The pages stay as they are.",
      send: async (text) => (await api().reject(c().id, text), setProblem(null), refresh(), toast("Rejected.")),
      closed: (how) => how === "sent" && settle(),
    });
  const undo = () => {
    const { id } = c();
    let refusal: ApiError | null = null;
    comment({
      start: waiting.get(id),
      title: "Take the change back", yes: "Take it back", label: "What was wrong?",
      hint: "Your comment becomes a correction about these pages. Each agent sees it at the start of its next session, so the same error does not come back.",
      lead: <>The pages go back to the text before this change, as a new revision. The entries behind it lose credit.</>,
      async send(text) {
        try {
          await api().undo(id, text);
          refresh();
          toast(text ? "Taken back. Your comment is now a correction." : "Taken back.");
        } catch (e) {
          if (e instanceof ApiError && e.code === "conflict") refusal = e;
          throw e;
        }
      },
      // The differences show in the dialog, so the comment stays there with them.
      refused: (e, dismiss) => (e.code === "conflict" ? <Problem p={e} c={c()} onReject={() => {}} onClose={dismiss} /> : <p class="form-error" role="alert">{e.message} {e.hint}</p>),
      closed(how, text) {
        if (how === "leave") waiting.set(id, text);
        else waiting.delete(id);
        if (how === "sent") (setProblem(null), settle());
        else if (how === "closed") setProblem(refusal);
      },
    });
  };
  return (
    <article class="reader change">
      <div class="reader-main wide">
        <header class="reader-head">
          <div class="reader-path">
            <span class="change-state" data-change={c().state}><i class="change-sign" aria-hidden="true" />{STATE[c().state]}</span><i>/</i><span>{c().workspace}</span>
            <span class="bar-space" />
            <IconButton icon="back" label="Back to the list" class="only-narrow" onClick={() => go("review", null, route().params)} />
          </div>
          <h1 ref={head} tabindex="-1">{c().note || "Change without a note"}</h1>
          <p class="reader-state">
            <span class="dim">{c().author} <Show when={c().author_kind === "agent"}>(agent)</Show> · <time data-tip={dateTime(c().created_at)}>{ago(c().created_at, now())}</time><Show when={c().session}>{(s) => <> · <a href={`#/sessions/${s()}`}>session</a></>}</Show></span>
            <Show when={c().decided_by}><span class="state-line">{STATE[c().state][0]!.toUpperCase() + STATE[c().state].slice(1)} by {c().decided_by}, {ago(c().decided_at!, now())}<Show when={c().comment}>: <q>{c().comment}</q></Show></span></Show>
          </p>
          <Show when={c().state === "held"}>
            <ul class="held-why"><For each={c().held_because}>{(r) => <li>{why(r)}</li>}</For></ul>
          </Show>
          <Show when={c().erased}><p class="erased"><Icon name="trash" size={13} />A person deleted a part of this change for ever{c().state === "applied" ? ", so nobody can take it back." : "."}</p></Show>
          <Show when={curate()}>
            <div class="actions">
              <Show when={c().state === "held" && problem()?.code !== "stale_revision"}>
                <Button solid icon="check" disabled={busy()} onClick={() => void approve()}>Approve</Button>
                <Button icon="close" disabled={busy()} onClick={reject}>Reject</Button>
              </Show>
              <Show when={c().state === "applied" && !c().erased}><Button icon="undo" onClick={undo}>Take it back</Button></Show>
            </div>
          </Show>
        </header>
        <Show when={problem()}>{(p) => <Problem p={p()} c={c()} onReject={reject} onClose={() => setProblem(null)} />}</Show>
        <section class="operations">
          <h2 class="label">What it does</h2>
          {/* Keyed: a new version of the change is drawn again as a whole. */}
          <Show when={`${c().fingerprint} ${c().operations.length}`} keyed>{(_) => <ul><For each={c().operations} fallback={<li class="dim">Nothing of it is left to show.</li>}>{(o) => <li><span><OperationText o={o} ws={c().workspace} before={"address" in o ? (c().diffs.find((d) => d.address === o.address)?.before ?? null) : null} /></span></li>}</For></ul>}</Show>
        </section>
        <div class="page-diffs"><For each={c().diffs}>
          {(d) => (
            <section class="page-diff">
              <h2>
                <Show when={d.address.startsWith("e_")} fallback={<code>{d.address}</code>}>
                  <ItemLink id={d.address} title={d.before?.title} /><span class="dim">becomes</span><Show when={replacementOf(d.address)}>{(by) => <ItemLink id={by()} title={d.after?.title} />}</Show>
                </Show>
                <Show when={!d.before}><span class="tag">new page</span></Show>
                <Show when={d.after?.status === "deprecated" && d.before?.status !== "deprecated"}><span class="tag alert">retired</span></Show>
                <Show when={d.before && d.after && d.before.title !== d.after.title && !d.address.startsWith("e_")}><span class="dim">title: <del>{plainTitle(d.before!.title)}</del> {plainTitle(d.after!.title)}</span></Show>
                <Show when={d.before && d.after && d.before.status !== d.after.status && d.after.status !== "deprecated"}><span class="dim">{d.before!.status} to {d.after!.status}</span></Show>
                <span class="bar-space" />
                <DiffCount before={d.before?.body ?? ""} after={d.after?.body ?? ""} />
              </h2>
              <Show when={(d.before?.body ?? "") !== (d.after?.body ?? "")} fallback={<p class="dim">The text stays the same.<Show when={namesOf(c().operations, d.address).length}> This changes: {namesOf(c().operations, d.address).join(", ")}.</Show></p>}>
                <DiffView before={d.before?.body ?? ""} after={d.after?.body ?? ""} />
              </Show>
            </section>
          )}
        </For></div>
      </div>
    </article>
  );
}

/** The server refused, because something changed. It shows what is different now, so that the person can decide. */
function Problem(props: { p: ApiError; c: ChangeDetail; onReject(): void; onClose(): void }) {
  const p = () => props.p;
  const stale = () => (p().code === "stale_revision" ? staleOf(p().details) : null);
  const different = () => (p().code === "conflict" ? differencesOf(p().details) : []);
  const diffOf = (key: string | null) => props.c.diffs.find((d) => d.address === key);
  const lead = () =>
    ({
      changed_since: "The change below is the new version. Read it, then approve it.",
      stale_revision: "The proposal is about an old text, so it cannot be applied. Reject it, and the agent can write it again on the new text. Or make the change yourself.",
      conflict: "Nothing was changed. This is different now:",
    })[p().code] ?? p().hint;
  return (
    <section class="problem" role="alert">
      <div class="problem-head"><h2>{{ stale_revision: "The proposal is old", conflict: props.c.state === "applied" ? "It cannot be taken back as it is" : "It cannot be applied as it is" }[p().code] ?? <WithIds text={p().message} />}</h2><IconButton icon="close" size={10} label="Close" onClick={props.onClose} /></div>
      <p>{lead()}</p>
      <Show when={stale()}>
        {(now) => (
          <>
            <Show when={props.c.state === "held"}>
              <div class="actions">
                <Button icon="close" onClick={props.onReject}>Reject</Button>
                <Show when={now().address}><a class="button" href={`#/knowledge/${now().id}?edit=1`}>Edit the page yourself</a></Show>
              </div>
            </Show>
            <Moved id={now().id} title={now().title} body={now().body} note={<>has the revision {now().revision} now. New since the proposal:</>} was={diffOf(now().address ?? now().id)?.before ?? null} />
          </>
        )}
      </Show>
      <Show when={different().length}>
        <ul class="problem-list"><For each={different()}>{(d) => <li><DifferenceText d={d} c={props.c} /></li>}</For></ul>
      </Show>
    </section>
  );
}

/** What is new in a text since the change saw it. */
function Moved(props: { id: string; title: string; body: string; note: JSX.Element; was: Side | null; children?: JSX.Element }) {
  return (
    <div class="page-diff">
      <h2 class="problem-line"><ItemLink id={props.id} title={props.title} /><span class="dim">{props.note}</span><span class="bar-space" />{props.children}</h2>
      <Show when={props.was}>
        {(was) => (
          <>
            <Show when={was().title !== props.title}><p>title: <del>{plainTitle(was().title)}</del> {plainTitle(props.title)}</p></Show>
            <Show when={was().body !== props.body} fallback={<Show when={was().title === props.title}><p>The text is the same. The type, the status or the sources changed.</p></Show>}>
              <DiffView before={was().body} after={props.body} />
            </Show>
          </>
        )}
      </Show>
    </div>
  );
}

function DifferenceText(props: { d: Difference; c: ChangeDetail }) {
  const d = props.d;
  switch (d.what) {
    case "page":
      return (
        <Moved id={d.id} title={d.title} body={d.body} was={props.c.diffs.find((x) => x.address === d.address)?.after ?? null} note={<>changed after this change: revision {d.revision}, not {d.expected}. <Show when={d.change}>{(by) => <><a href={hrefOf(by())}>The newer change</a> made it. If you take that back first, you can take this one back too.</>}</Show></>}>
          <a class="button" href={`#/knowledge/${d.id}?edit=1`}>Edit by hand</a>
        </Moved>
      );
    case "link": {
      const to = () => index().byAddress.get(`${props.c.workspace}:${d.to}`)?.id;
      return <p class="problem-line">The link <ItemLink id={d.id} /> <i>{d.kind.replaceAll("_", " ")}</i> <Show when={to()} fallback={<code>{d.to}</code>}>{(id) => <ItemLink id={id()} />}</Show> was {d.now} after this change.</p>;
    }
    case "replaced":
      return (
        <p class="problem-line">
          <ItemLink id={d.id} />
          <Show when={d.by} fallback="is no longer replaced">{(by) => <>is now replaced by <ItemLink id={by()} /></>}</Show>
          <Show when={d.expected} fallback=".">{(e) => <>. This change replaced it by <ItemLink id={e()} /></>}</Show>
        </p>
      );
    case "topic":
      return <p class="problem-line"><ItemLink id={d.id} /> would come back, but <ItemLink id={d.rival} /> has its topic now. Only one entry in force can have a topic: set an expiry date for the one that you do not need.</p>;
    case "loop":
      return <p class="problem-line"><ItemLink id={d.id} /> would replace itself through other items.</p>;
    case "unknown":
      return <p class="problem-line"><Show when={d.id} fallback="Something">{(id) => <ItemLink id={id()} />}</Show> is different now.</p>;
  }
}
