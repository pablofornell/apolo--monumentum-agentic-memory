// Writes a page. The rule of this file: a text that a person typed is never lost. It is saved as a draft on this device
// with each change, and a page that changed on the server meanwhile is shown beside it, never merged blindly.
import { createDeferred, createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show, Suspense } from "solid-js";
import { createStore } from "solid-js/store";
import { ApiError } from "../api/client";
import { type EntryDetail, type Operation, PAGE_TYPES, type PageDetail, type PageStatus } from "../api/types";
import { draftKey as keyFor } from "../lib/drafts";
import { isAddress, toAddress } from "../lib/links";
import { type Fields, fieldsOf, merge, sameFields } from "../lib/merge";
import { plainTitle } from "../lib/markdown-text";
import { api, can, go, homeWorkspace, index, now, pageBase, remote, version, workspaces } from "../state/app";
import { change, failed } from "../state/actions";
import { readJson, writeJson } from "../state/settings";
import { ago } from "../lib/time";
import { Button, Failure, IconButton, Loading, Segmented, Select } from "../ui/controls";
import { ask } from "../ui/Dialog";
import { DiffView } from "../ui/DiffView";
import { Icon } from "../ui/icons";
import { ItemLink } from "../ui/Item";
import { Markdown } from "../ui/Markdown";
import { toast } from "../ui/Toasts";
import { later } from "../ui/later";
import { media, VAST } from "../ui/room";
import { KeptFields } from "./ChangeFields";

const Editor = later(() => import("../editor/Editor"));

/** All that a person can change here. */
interface Text extends Fields {
  workspace: string;
  address: string;
  note: string;
}
interface Draft extends Text {
  /** The revision that the text comes from. */
  base: number;
  at: number;
}
/** `start`: what the person began with, so that a later look knows what they changed. */
type Saved = Draft & { start: Text };
const sameText = (a: Text, b: Text) => sameFields(a, b) && a.workspace === b.workspace && a.address === b.address && a.note === b.note;
const textOf = (p: PageDetail): Text => ({ ...fieldsOf(p), workspace: p.workspace, address: p.address, note: "" });
const keyOf = (o: { id: string | null; from?: string; address?: string }) => keyFor(remote() ?? pageBase, o);

export function PageEditor(props: { id: string | null; address?: string; from?: string; /** Corrections that become sources, with a space between them. */ cite?: string }) {
  const [draft, setDraft] = createStore<Draft>({ workspace: homeWorkspace(), address: "", title: "", type: "guide", status: "stable", body: "", note: "", sources: [], base: 0, at: 0 });
  /** What the fields were when the person began, or when they last took over the newest revision. */
  const [start, setStart] = createSignal<Text>({ ...draft, sources: [] });
  const [page, setPage] = createSignal<PageDetail | null>(null);
  const [error, setError] = createSignal<ApiError | null>(null);
  const [ready, setReady] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  /** The page as it is on the server, if it is newer than the base of the text. */
  const [theirs, setTheirs] = createSignal<PageDetail | null>(null);
  const [side, setSide] = createSignal<"diff" | "theirs" | "mine">("diff");
  const roomy = media(VAST);
  /** `both`: the text and the page side by side, on a wide window. */
  const [wanted, setLook] = createSignal<"write" | "both" | "read">(roomy() ? "both" : "write");
  const look = () => (wanted() === "both" && !roomy() ? "write" : wanted());
  /** The page beside the text follows in the pauses, so that a long page does not slow the keys. */
  const calm = createDeferred(() => draft.body, { timeoutMs: 400 });
  const [restored, setRestored] = createSignal(0);
  const [round, setRound] = createSignal(0);
  /** The text that the last "Use the newest" or "Bring my text back" replaced. */
  const [before, setBefore] = createSignal<string | null>(null);
  const [newSource, setNewSource] = createSignal("");
  // Fixed at the start: the last save of the draft can come after a change of the server.
  const draftKey = keyOf(props);
  const cite = props.cite?.split(" ").filter((s) => /^e_[0-9a-z]{10}$/.test(s)) ?? [];
  let finished = false;
  let gone = false;
  let addressByHand = false;

  const mine = (): Text => ({ title: draft.title, type: draft.type, status: draft.status, body: draft.body, sources: [...draft.sources], workspace: draft.workspace, address: draft.address, note: draft.note });
  const same = () => sameText(mine(), start());
  /** The page after "Keep mine": what the person did not change comes from the newest revision. */
  const kept = createMemo(() => theirs() && merge(start(), mine(), fieldsOf(theirs()!)));
  const fill = (d: Partial<Draft>, old: string | null = null) => (setBefore(old), setDraft(d), setRound((n) => n + 1));

  /** What a new page starts with. */
  async function firstText(): Promise<Partial<Draft>> {
    if (props.from) {
      const e: EntryDetail = await api().entry(props.from);
      const title = plainTitle(e.title);
      return { workspace: e.workspace, title, address: toAddress(title), body: `${e.content.trim()}\n`, sources: [e.id], type: e.type === "decision" ? "decision" : "guide", note: "Made from an entry of the journal" };
    }
    if (!props.address) return {};
    const last = props.address.split("/").at(-1)!.replaceAll("-", " ");
    return { address: props.address, title: last && last[0]!.toUpperCase() + last.slice(1) };
  }

  async function begin() {
    setError(null);
    try {
      const saved = readJson<Saved>(draftKey);
      const has = typeof saved.body === "string" && Array.isArray(saved.sources);
      const restore = () => (fill(saved), setRestored(saved.at ?? now()));
      if (props.id) {
        const p = await api().page(props.id);
        setPage(p);
        setStart(textOf(p));
        fill({ ...textOf(p), base: p.revision });
        if (has && !sameText({ ...textOf(p), ...saved }, textOf(p))) {
          restore();
          if (saved.base !== p.revision) (setStart(saved.start ?? textOf(p)), setTheirs(p));
        }
        setDraft("sources", (l) => [...l, ...cite.filter((s) => !l.includes(s))]);
      } else {
        try {
          fill(await firstText());
        } catch (e) {
          // The entry is away, but the text that came from it is here.
          if (!has) throw e;
        }
        setStart(mine());
        if (has && !sameText({ ...mine(), ...saved }, start())) restore();
        addressByHand = !!draft.address && draft.address !== toAddress(draft.title);
      }
      setReady(true);
    } catch (e) {
      setError(e instanceof ApiError ? e : new ApiError("internal", String(e)));
    }
  }
  onMount(begin);

  let timer = 0;
  const keep = () => {
    clearTimeout(timer);
    if (!ready() || finished) return;
    if (same()) localStorage.removeItem(draftKey);
    else writeJson(draftKey, { ...mine(), base: draft.base, start: start(), at: Date.now() } satisfies Saved);
  };
  createEffect(on(mine, () => (clearTimeout(timer), (timer = window.setTimeout(keep, 400))), { defer: true }));
  addEventListener("pagehide", keep);
  onCleanup(() => ((gone = true), keep(), removeEventListener("pagehide", keep)));

  // Another person or agent changed the page while this text was open.
  const [moved, setMoved] = createSignal<PageDetail | null>(null);
  const [deleted, setDeleted] = createSignal(false);
  createEffect(
    on(version, () => {
      if (props.id && ready() && !theirs() && !finished) void api().page(props.id).then((p) => p.revision !== draft.base && !finished && setMoved(p), (e) => e instanceof ApiError && e.code === "not_found" && setDeleted(true));
    }, { defer: true }),
  );

  const targets = createMemo(() => index().nodes.flatMap((n) => (n.kind === "page" && n.state === "in_force" && (n.workspace === draft.workspace || n.workspace === "shared") ? [{ address: n.address!, title: n.title }] : [])));
  const addressError = () => {
    if (props.id || !draft.address) return null;
    if (!isAddress(draft.address)) return "Use small letters, numbers and - . A / makes an area.";
    return index().byAddress.has(`${draft.workspace}:${draft.address}`) ? "A page has this address." : null;
  };
  const cited = () => cite.filter((s) => draft.sources.includes(s));
  /** A note alone is not a change of the page. */
  const changed = () => !sameFields(mine(), start()) || renewed().length > 0;
  /** A correction that is a source already, but in an old revision. To add it again takes the present one. */
  const renewed = () => cited().filter((s) => start().sources.includes(s));
  const complete = () => !!draft.title.trim() && !!draft.body.trim() && isAddress(draft.address) && !addressError();

  async function save() {
    if (theirs()) return;
    if (props.id && !changed()) return void toast("Nothing changed yet.");
    if (busy() || !complete()) return void (!complete() && toast(addressError() ?? "A page needs a title, an address and a text.", { tone: "error" }));
    setBusy(true);
    const p = page();
    // Only what the person changed: all other fields can be of somebody else.
    const was = start();
    const add = [...draft.sources.filter((s) => !was.sources.includes(s)), ...renewed()];
    const remove = was.sources.filter((s) => !draft.sources.includes(s));
    const op: Operation = p
      ? {
          op: "update_page", address: p.address, base_revision: draft.base, ...(draft.body !== was.body && { body: draft.body }),
          ...(draft.title !== was.title && { title: draft.title.trim() }), ...(draft.type !== was.type && { type: draft.type }), ...(draft.status !== was.status && { status: draft.status }),
          ...(add.length && { add_sources: add }), ...(remove.length && { remove_sources: remove }),
        }
      : { op: "create_page", address: draft.address, type: draft.type, title: draft.title.trim(), body: draft.body, status: draft.status, sources: [...draft.sources] };
    try {
      await change(draft.workspace, draft.note.trim() || (p ? `Edit ${p.address}` : `Create ${draft.address}`), [op]);
      finished = true;
      localStorage.removeItem(draftKey);
      toast(p ? "Saved." : "The page is there.");
      if (p) go("knowledge", p.id, {}, { replace: true });
      else {
        const rows = await api().pages({ workspace: draft.workspace });
        const made = rows.items.find((x) => x.address === draft.address);
        go("knowledge", made?.id ?? null, {}, { replace: true });
      }
    } catch (e) {
      if (e instanceof ApiError && e.code === "stale_revision" && p) {
        try {
          setTheirs(await api().page(p.id));
          setSide("diff");
        } catch (x) {
          failed(x);
        }
      } else failed(e);
    } finally {
      setBusy(false);
    }
  }
  const leave = async () => {
    if (!same() && !(await ask("Close without saving?", "Your text stays as a draft on this device. It is here when you edit this page again.", "Close"))) return;
    keep();
    go("knowledge", props.id, {}, { replace: true });
  };
  const useTheirs = () => {
    const p = theirs()!;
    const [text, was, base] = [mine(), start(), draft.base];
    setPage(p);
    setStart(textOf(p));
    fill({ ...fieldsOf(p), base: p.revision }, text.body);
    setTheirs(null);
    setMoved(null);
    toast("The newest revision is in the editor.", {
      action: {
        label: "Bring my text back",
        run() {
          // The person left this view: the text is a draft again, and the editor finds it there.
          if (gone) {
            writeJson(draftKey, { ...text, base, start: was, at: Date.now() } satisfies Saved);
            if (draftKey === keyOf({ id: p.id })) go("knowledge", p.id, { edit: "1" });
            return;
          }
          fill({ ...text, ...merge(was, text, fieldsOf(p)) }, draft.body);
          setLook(roomy() ? "both" : "write");
        },
      },
    });
  };
  const keepMine = () => {
    const p = theirs()!;
    const next = kept()!;
    setPage(p);
    setStart(textOf(p));
    fill({ ...next, base: p.revision });
    setTheirs(null);
    setMoved(null);
    toast("Your changes are now on top of the newest revision. Save them when they are ready.");
  };
  const discard = () => {
    const p = page();
    localStorage.removeItem(draftKey);
    if (p) setStart(textOf(p));
    fill({ ...start(), base: p?.revision ?? 0 });
    setTheirs(null);
    setRestored(0);
  };
  const addSource = () => {
    const s = newSource().trim();
    if (!s) return;
    if (!/^e_[0-9a-z]{10}$/.test(s) && !/^https?:\/\/\S+$/.test(s)) return toast("A source is the id of an entry (e_…) or a web address.", { tone: "error" });
    if (!draft.sources.includes(s)) setDraft("sources", [...draft.sources, s]);
    setNewSource("");
  };

  return (
    <Show when={ready()} fallback={<Show when={error()} fallback={<Loading />}>{(e) => <Failure error={e()} retry={() => void begin()} />}</Show>}>
      <div class="page-editor" onKeyDown={(e) => e.key === "s" && (e.ctrlKey || e.metaKey) && (e.preventDefault(), void save())}>
        <header class="bar">
          <h1>{props.id ? "Edit" : "New page"}</h1>
          <Show when={props.id}><code class="dim">{draft.address}</code></Show>
          <span class="bar-space" />
          <Segmented label="Look" value={look()} options={[{ value: "write", label: "Write" }, ...(roomy() ? [{ value: "both" as const, label: "Both" }] : []), { value: "read", label: "Read" }]} onChange={setLook} />
          <Button onClick={() => void leave()}>Close</Button>
          <Button solid disabled={busy() || !!theirs() || (!!props.id && !changed())} tip="Ctrl S" onClick={() => void save()}>Save</Button>
        </header>
        <Show when={restored() && !theirs()}>
          <p class="notice">Your draft from {ago(restored(), now())} is here again. <button type="button" class="text-button" onClick={discard}>Discard it</button></p>
        </Show>
        <Show when={cited().length && !theirs() && !deleted()}>
          <p class="notice">{cited().length === 1 ? "The correction is a source now." : "The corrections are sources now."} Change the text so that it agrees with {cited().length === 1 ? "it" : "them"}, then save. <For each={cited()}>{(id) => <ItemLink id={id} />}</For></p>
        </Show>
        <Show when={deleted()}>
          <p class="notice alert">Somebody deleted this page. Your text is still here: copy it, if you need it in a new page.</p>
        </Show>
        <Show when={moved() && !theirs() && !deleted()}>
          <p class="notice alert">The page changed while you write. <button type="button" class="text-button" onClick={() => (setTheirs(moved()), setMoved(null))}>Compare</button></p>
        </Show>
        <Show
          when={!theirs()}
          fallback={
            <section class="stale" aria-label="Two versions">
              <div class="stale-head">
                <div>
                  <h2>The page has a newer revision</h2>
                  <p>You started from revision {draft.base}. {theirs()!.author} saved revision {theirs()!.revision}, {ago(theirs()!.updated_at, now())}. Nothing is lost: compare the two, then choose.</p>
                </div>
                <Segmented label="Version" value={side()} options={[{ value: "diff", label: "Difference" }, { value: "theirs", label: "Newest" }, { value: "mine", label: "Yours" }]} onChange={setSide} />
              </div>
              <div class="stale-body">
                <KeptFields start={start()} newest={fieldsOf(theirs()!)} kept={kept()!} />
                <Show when={side() === "diff"}><DiffView before={theirs()!.body} after={kept()!.body} /></Show>
                <Show when={side() !== "diff"}><Markdown text={side() === "theirs" ? theirs()!.body : kept()!.body} workspace={draft.workspace} /></Show>
              </div>
              <footer class="dialog-foot">
                <span class="dim">+ is only in your text, − is only in the newest.</span>
                <span class="bar-space" />
                <Button onClick={useTheirs}>Use the newest</Button>
                <Button solid onClick={keepMine}>Keep mine, and edit</Button>
              </footer>
            </section>
          }
        >
          <div class="page-form">
            <input class="title-input" aria-label="Title" placeholder="Title" value={draft.title} autofocus={!props.id} onInput={(e) => (setDraft("title", e.currentTarget.value), !props.id && !addressByHand && setDraft("address", toAddress(e.currentTarget.value)))} />
            <div class="page-meta">
              <Show when={!props.id}>
                <Select label="Workspace" value={draft.workspace} options={workspaces().filter((w) => can("curate", w.name)).map((w) => ({ value: w.name, label: w.name }))} onChange={(v) => setDraft("workspace", v)} />
                <input class="input mono" classList={{ bad: !!addressError() }} aria-label="Address" placeholder="area/name" value={draft.address} onInput={(e) => ((addressByHand = true), setDraft("address", e.currentTarget.value))} />
              </Show>
              <Select label="Type" value={draft.type} options={[...new Set([...PAGE_TYPES, draft.type])].map((t) => ({ value: t as string, label: t }))} onChange={(v) => setDraft("type", v)} />
              <Select label="Status" value={draft.status} options={(["draft", "stable"] as PageStatus[]).map((s) => ({ value: s, label: s }))} onChange={(v) => setDraft("status", v)} />
              <input class="input grow" aria-label="Note about the change" placeholder="Why this change? (optional)" value={draft.note} onInput={(e) => setDraft("note", e.currentTarget.value)} />
            </div>
            <Show when={addressError()}>{(e) => <small class="field-error" role="alert">{e()}</small>}</Show>
          </div>
          <div class="page-body" classList={{ both: look() === "both" }}>
            <Show when={look() !== "read"}>
              <Suspense fallback={<Loading />}>
                <Show when={round() + 1} keyed>
                  {(_) => <Editor value={draft.body} before={before()} label="Text of the page" hint="Write Markdown. Type [[ to link a page." targets={targets} onChange={(v) => setDraft("body", v)} onSave={() => void save()} />}
                </Show>
              </Suspense>
            </Show>
            <Show when={look() !== "write"}><div class="page-look" tabindex={look() === "both" ? 0 : undefined} role="region" aria-label="The page as people read it"><Markdown class="page-preview" text={(look() === "both" ? calm() : draft.body) || "*Nothing yet.*"} workspace={draft.workspace} /></div></Show>
          </div>
          <footer class="page-sources">
            <span class="label">Sources</span>
            <For each={draft.sources}>
              {(s) => <span class="source-chip"><Show when={s.startsWith("e_")} fallback={<><Icon name="external" size={11} /> {s.replace(/^https?:\/\//, "")}</>}><ItemLink id={s} /></Show><IconButton icon="close" size={8} label="Remove the source" onClick={() => setDraft("sources", draft.sources.filter((x) => x !== s))} /></span>}
            </For>
            <input class="bare-input" aria-label="Add a source" placeholder="+ id of an entry, or a web address" value={newSource()} onInput={(e) => setNewSource(e.currentTarget.value)} onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), addSource())} onBlur={addSource} />
          </footer>
        </Show>
      </div>
    </Show>
  );
}
