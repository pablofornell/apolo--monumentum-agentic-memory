// The small forms: a new entry, a correction, a date, a comment, a workspace.
import { createSignal, type JSX, Show } from "solid-js";
import { ApiError } from "../api/client";
import { ENTRY_TYPES, type Entry, type EntryType } from "../api/types";
import { lifetimeOf } from "../lib/clock";
import { toWorkspaceName } from "../lib/links";
import { DAY, fromDateInput, toDateInput } from "../lib/time";
import { api, can, homeWorkspace, lifetimesOf, now, refresh, setWorkspace, workspaces } from "../state/app";
import { patchEntry, tellReceipt } from "../state/actions";
import { Button, Field, Select } from "../ui/controls";
import { Dialog, openDialog } from "../ui/Dialog";
import { toast } from "../ui/Toasts";

/** A dialog with one form. An error stays in the form, and the text stays too. */
export function FormDialog(props: { title: string; yes: string; ready: boolean; class?: string; /** Nothing brings back what it does. The focus starts on Cancel, or in a box, and no key sends it from there. */ danger?: boolean; close(): void; send(): Promise<unknown>; /** Shows more than the message of a refusal. */ refused?(e: ApiError, dismiss: () => void): JSX.Element; children: JSX.Element }) {
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<ApiError | null>(null);
  let form!: HTMLFormElement;
  let touched = false;
  /** Only a text is hard to write again. A choice or a date is not. */
  const lost = () => (touched && !props.danger && [...form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("textarea, input:not([type=date], [type=checkbox])")].some((x) => x.value.trim()) ? "Your text is not saved, and it goes away." : null);
  const submit = async (e: SubmitEvent) => {
    e.preventDefault();
    if (busy() || !props.ready) return;
    setBusy(true);
    setError(null);
    try {
      await props.send();
      props.close();
    } catch (x) {
      setError(x instanceof ApiError ? x : new ApiError("internal", String(x)));
      setBusy(false);
    }
  };
  return (
    <Dialog label={props.title} class={error() && props.refused ? "wide" : props.class} guard={lost} onClose={props.close}>
      <form ref={form} onInput={() => (touched = true)} onSubmit={submit} onKeyDown={(e) => e.key === "Enter" && (e.ctrlKey || e.metaKey) && !props.danger && e.currentTarget.requestSubmit()}>
        <div class="dialog-body">{props.children}</div>
        <Show when={error()}>{(e) => props.refused?.(e(), () => setError(null)) ?? <p class="form-error" role="alert">{e().message} {e().hint}</p>}</Show>
        <footer class="dialog-foot">
          <Button autofocus={props.danger} onClick={props.close}>Cancel</Button>
          <Button solid={!props.danger} class={props.danger ? "danger" : ""} icon={props.danger ? "trash" : undefined} type="submit" disabled={busy() || !props.ready}>{props.yes}</Button>
        </footer>
      </form>
    </Dialog>
  );
}

const life = (type: string, workspace: string) => {
  const d = lifetimeOf(type, lifetimesOf(workspace));
  return d === null ? "no end" : `${d} days`;
};
export const writable = () => workspaces().filter((w) => can("save", w.name)).map((w) => ({ value: w.name, label: w.name }));

export function newEntry() {
  openDialog((close) => {
    const [ws, setWs] = createSignal(homeWorkspace());
    const [type, setType] = createSignal<EntryType>("note");
    const [title, setTitle] = createSignal("");
    const [content, setContent] = createSignal("");
    const [topic, setTopic] = createSignal("");
    // A second try of the same text is one save. A text that changed after a failed try is a different save, or the server drops it.
    let tried = "";
    let request_key = "";
    const keyFor = (text: string) => {
      if (text !== tried) [tried, request_key] = [text, crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}`];
      return request_key;
    };
    const types = () => ENTRY_TYPES.filter((t) => (t === "correction" ? can("curate", ws()) : t !== "summary")).map((t) => ({ value: t, label: t, hint: life(t, ws()) }));
    return (
      <FormDialog
        title="New entry"
        yes="Save"
        close={close}
        ready={!!title().trim() && !!content().trim()}
        send={async () => {
          const e = { workspace: ws(), type: type(), title: title().trim(), content: content().trim(), topic: topic().trim() || undefined };
          const r = await api().saveEntry({ ...e, request_key: keyFor(JSON.stringify(e)) });
          refresh();
          tellReceipt(r);
        }}
      >
        <div class="fields two">
          <div class="field"><span class="label">Workspace</span><Select label="Workspace" value={ws()} options={writable()} onChange={setWs} /></div>
          <div class="field"><span class="label">Type</span><Select label="Type" value={type()} options={types()} onChange={setType} /></div>
        </div>
        <Field label="Title"><input class="input" autofocus value={title()} onInput={(e) => setTitle(e.currentTarget.value)} placeholder="One sentence that tells the point" /></Field>
        <Field label="Text"><textarea class="input" rows="7" value={content()} onInput={(e) => setContent(e.currentTarget.value)} placeholder="What, and why. Markdown is possible." /></Field>
        <Field label="Topic (optional)" hint="A new entry with the same topic replaces the text of the old one."><input class="input mono" value={topic()} onInput={(e) => setTopic(e.currentTarget.value)} /></Field>
      </FormDialog>
    );
  });
}

export function correct(about: { id: string; title: string; workspace: string }) {
  openDialog((close) => {
    const [title, setTitle] = createSignal("");
    const [content, setContent] = createSignal("");
    return (
      <FormDialog
        title="Correct it"
        yes="Save the correction"
        close={close}
        ready={!!content().trim()}
        send={async () => {
          const text = content().trim();
          const r = await api().saveEntry({ workspace: about.workspace, type: "correction", title: title().trim() || text.split("\n")[0]!.slice(0, 80), content: text, about: about.id });
          refresh();
          tellReceipt(r);
        }}
      >
        <p class="dialog-lead">About <b>{about.title}</b>. A correction does not expire, and each agent sees it first. Changes of agents to this item then wait for you.</p>
        <Field label="What is right"><textarea class="input" rows="5" autofocus value={content()} onInput={(e) => setContent(e.currentTarget.value)} placeholder="The limit is 600, not 1000." /></Field>
        <Field label="Title (optional)"><input class="input" value={title()} onInput={(e) => setTitle(e.currentTarget.value)} /></Field>
      </FormDialog>
    );
  });
}

export function setExpiry(e: Entry) {
  openDialog((close) => {
    const [day, setDay] = createSignal(toDateInput(e.expires_at ?? e.expires_on ?? now() + 30 * DAY));
    const save = (at: number | null, said: string) => patchEntry(e, { expires_at: at }, said, { expires_at: e.expires_at });
    return (
      <FormDialog title="Expiry date" yes="Set the date" class="small" close={close} ready={fromDateInput(day()) !== null} send={() => save(fromDateInput(day()), "The date is set.")}>
        <p class="dialog-lead">Your date counts more than all other rules: also more than a pin or a page that cites the entry. After it, the entry is hidden, not deleted.</p>
        <Field label="Last day"><input class="input" type="date" autofocus value={day()} onInput={(x) => setDay(x.currentTarget.value)} /></Field>
        <Show when={e.expires_at !== null}>
          <Button icon="trash" onClick={() => (void save(null, "The date is gone. The clock of its type applies again."), close())}>Remove the date</Button>
        </Show>
      </FormDialog>
    );
  });
}

export function comment(p: { title: string; lead: JSX.Element; label: string; hint?: string; yes: string; required?: boolean; send(text: string): Promise<unknown>; refused?(e: ApiError, dismiss: () => void): JSX.Element; /** The dialog is gone. `leave`: with a link in it, so the text must stay for later. */ closed?(how: "sent" | "closed" | "leave", text: string): void; start?: string }) {
  openDialog((shut) => {
    const [text, setText] = createSignal(p.start ?? "");
    let sent = false;
    const close = () => (shut(), p.closed?.(sent ? "sent" : "closed", text()));
    const refused = p.refused && ((e: ApiError, dismiss: () => void) => (
      <div class="refused" onClick={(x) => (x.target as Element).closest("a") && (shut(), p.closed?.("leave", text()))}>{p.refused!(e, dismiss)}</div>
    ));
    return (
      <FormDialog title={p.title} yes={p.yes} close={close} ready={!p.required || !!text().trim()} refused={refused} send={() => p.send(text().trim()).then(() => (sent = true))}>
        <p class="dialog-lead">{p.lead}</p>
        <Field label={p.label} hint={p.hint}><textarea class="input" rows="4" autofocus value={text()} onInput={(e) => setText(e.currentTarget.value)} /></Field>
      </FormDialog>
    );
  });
}

/** `start`: a name that the person typed already. `done`: what comes after it. */
export function newWorkspace(start = "", done?: (name: string) => void) {
  openDialog((close) => {
    const [name, setName] = createSignal(start);
    const [purpose, setPurpose] = createSignal("");
    const clean = () => toWorkspaceName(name());
    return (
      <FormDialog
        title="New workspace"
        yes="Create"
        close={close}
        ready={!!clean()}
        send={async () => {
          const w = await api().createWorkspace(clean(), purpose().trim());
          refresh();
          if (done) done(w.name);
          else setWorkspace(w.name);
          toast(`The workspace ${w.name} is there.`);
        }}
      >
        <Field label="Name" hint={clean() && clean() !== name() ? <>It becomes <code>{clean()}</code></> : "One for each project is a good start."}><input class="input mono" autofocus value={name()} onInput={(e) => setName(e.currentTarget.value)} /></Field>
        <Field label="Purpose" hint="Agents read it first, at the start of each session."><textarea class="input" rows="3" value={purpose()} onInput={(e) => setPurpose(e.currentTarget.value)} /></Field>
      </FormDialog>
    );
  });
}
