// Delete for ever. Each dialog says what goes, what stays, and the milder way, because nothing brings the item back.
import { createSignal, For, type JSX, Show } from "solid-js";
import type { Entry, EntryDetail, PageDetail, Workspace } from "../api/types";
import { dropDraftsIn, dropDraftsOf } from "../lib/drafts";
import { count } from "../lib/text";
import { plainTitle } from "../lib/markdown-text";
import { api, forgetItem, forgetWorkspace, go, pageBase, refresh, remote, route, workspace } from "../state/app";
import { Button, Field } from "../ui/controls";
import { openDialog } from "../ui/Dialog";
import { ItemLink } from "../ui/Item";
import { toast } from "../ui/Toasts";
import { FormDialog, setExpiry } from "./forms";

const server = () => remote() ?? pageBase;
/** The dialog gives the focus back to a button that is gone. This runs after it. */
const focusLater = (where: string) => setTimeout(() => document.querySelector<HTMLElement>(where)?.focus({ preventScroll: true }));

/** Forgets the item, and goes to the list that it was in, before the views read again: they must not ask for it. */
function itemGone(id: string, said: string) {
  dropDraftsOf(server(), id);
  forgetItem(id);
  const { view, params } = route();
  go(view, null, { ...params, rev: null }, { replace: true });
  refresh();
  toast(said);
  focusLater("#journal, #tree, .graph-over");
}

function Items(props: { of: { id: string; title: string | null }[] }) {
  return <ul class="links removal-list"><For each={props.of}>{(x) => <li><ItemLink id={x.id} title={x.title} /></li>}</For></ul>;
}
/** The corrections about the item stay, and so does the mark of the pages that do not know them. */
function Corrections(props: { of: Entry[]; cited: boolean }) {
  const list = () => props.of.filter((c) => c.in_force);
  return (
    <Show when={list().length}>
      <p>{list().length === 1 ? "The correction about it stays" : `The ${list().length} corrections about it stay`} in the journal{props.cited ? ", and a page that does not know it stays marked as outdated" : ""}.</p>
      <Items of={list().map((c) => ({ id: c.id, title: plainTitle(c.title) }))} />
    </Show>
  );
}
/** The parts of each dialog. A link in it closes it. */
function Removal(props: { title: string; ready?: boolean; close(): void; send(): Promise<unknown>; goes: JSX.Element; stays: JSX.Element; milder: JSX.Element; children?: JSX.Element }) {
  return (
    <FormDialog title={props.title} yes="Delete for ever" danger close={props.close} ready={props.ready ?? true} send={props.send}>
      <div class="removal" onClick={(e) => (e.target as Element).closest("a") && props.close()}>
        <p class="dialog-lead">{props.goes}</p>
        <section><h3 class="label">What stays</h3>{props.stays}</section>
        <section><h3 class="label">A milder way</h3>{props.milder}</section>
      </div>
      {props.children}
    </FormDialog>
  );
}

export function deleteEntry(e: EntryDetail) {
  const { id } = e;
  openDialog((close) => (
    <Removal
      title="Delete the entry"
      close={close}
      send={async () => {
        await api().deleteEntry(id);
        itemGone(id, "The entry is deleted.");
      }}
      goes={<><b>{plainTitle(e.title)}</b> goes with {e.revisions.length > 1 ? `all ${e.revisions.length} revisions` : "its text"}, its evidence, and its part of the log and of all changes. Nothing brings it back.</>}
      stays={
        <>
          <Show when={e.cited_by.length} fallback={<p>No page cites it.</p>}>
            <p>{e.cited_by.length === 1 ? "A page cites it, and the text of that page" : `${e.cited_by.length} pages cite it, and their text`} can still have what was in the entry. Look at {e.cited_by.length === 1 ? "it" : "them"} first.</p>
            <Items of={e.cited_by} />
          </Show>
          <Corrections of={e.corrections} cited={e.cited_by.length > 0} />
        </>
      }
      milder={
        <Show when={e.in_force} fallback={<p>It is {e.superseded ? "replaced" : "expired"} already, so agents do not see it in a search.</p>}>
          <p>If it was once correct, an expiry date is enough: the entry is then hidden, and you can take the date away again.</p>
          <Button icon="clock" onClick={() => (close(), setExpiry(e))}>Set an expiry date</Button>
        </Show>
      }
    />
  ));
}

export function deletePage(p: PageDetail, retire: () => void) {
  const { id } = p;
  const from = () => [...new Map(p.links_in.flatMap((l) => (l.id && l.id !== id ? [[l.id, { id: l.id, title: l.title }]] : []))).values()];
  const sources = () => p.sources.filter((s) => s.kind === "entry" && s.state !== "deleted").length;
  openDialog((close) => (
    <Removal
      title="Delete the page"
      close={close}
      send={async () => {
        await api().deletePage(id);
        itemGone(id, "The page is deleted.");
      }}
      goes={<><b>{p.title}</b> goes with {p.revisions.length > 1 ? `all ${p.revisions.length} revisions` : "its text"}, its evidence, and its part of the log and of all changes. Nothing brings it back.</>}
      stays={
        <>
          <Show when={from().length} fallback={<p>No page has a link to it.</p>}>
            <p>{from().length === 1 ? "A page has a link to it. Its text" : `${from().length} pages have a link to it. Their text`} stays, also what it took from this page, and the link then goes nowhere.</p>
            <Items of={from()} />
          </Show>
          <Show when={sources()}><p>{sources() === 1 ? "Its source stays" : `Its ${sources()} sources stay`} in the journal, and an agent can make a page from {sources() === 1 ? "it" : "them"} again.</p></Show>
          <Corrections of={p.corrections} cited={false} />
        </>
      }
      milder={
        <Show when={p.status !== "deprecated"} fallback={<p>It is retired already, so agents do not see it in a search.</p>}>
          <p>If it was once correct, retire it: agents do not see it in a search, and its history stays.</p>
          <Button icon="retire" onClick={() => (close(), retire())}>Retire the page</Button>
        </Show>
      }
    />
  ));
}

export function deleteWorkspace(w: Workspace) {
  // Fixed at the start: the settings behind the dialog can show a different workspace in the meantime.
  const { name, entries, pages } = w;
  openDialog((close) => {
    const [typed, setTyped] = createSignal("");
    return (
      <Removal
        title="Delete the workspace"
        close={close}
        ready={typed().trim() === name}
        send={async () => {
          // Before: the live event can be here before the answer, and then this workspace is no longer in view.
          const inView = workspace() === name;
          await api().deleteWorkspace(name);
          dropDraftsIn(server(), name);
          forgetWorkspace(name);
          go("settings", null, {}, { replace: true });
          refresh();
          toast(`The workspace ${name} is deleted.${inView ? " You see all workspaces now." : ""}`);
          focusLater(".workspace-list [aria-current]");
        }}
        goes={<><b>{name}</b> goes with <b>{count(entries, "entry", "entries")}</b>, <b>{count(pages, "page")}</b> and the retired ones, all changes, all sessions and its log. Nothing brings it back.</>}
        stays={<p>Other workspaces, <code>shared</code> and all keys. An agent that still opens <code>{name}</code> makes it again, empty.</p>}
        milder={<p>Let it be: what nobody uses expires, and a workspace that no agent opens disturbs nobody.</p>}
      >
        <Field label="Type the name to confirm" hint={<>The name is <code>{name}</code>.</>}><input class="input mono" autofocus autocomplete="off" autocapitalize="off" spellcheck={false} value={typed()} onInput={(e) => setTyped(e.currentTarget.value)} /></Field>
      </Removal>
    );
  });
}
