// Workspaces and settings: how long do things live, and how does the app look?
import { createEffect, createMemo, createSignal, For, on, Show } from "solid-js";
import { ENTRY_TYPES, type Workspace } from "../api/types";
import { HALF_LIFE, LIFETIME } from "../lib/clock";
import { count } from "../lib/text";
import { api, can, demo, endpoint, go, leave, pageBase, remote, route, savedServer, setWorkspace, setWorkspaces, status, typedPurpose, typePurpose, workspace, workspaces } from "../state/app";
import { backToThisComputer, write } from "../state/actions";
import { isOpenText } from "../lib/server";
import { settings, setSettings } from "../state/settings";
import { isDesktop } from "../desktop";
import { SIZES } from "../lib/size";
import { automaticSize } from "../state/scale";
import { Button, CopyButton, Field, Segmented, Select } from "../ui/controls";
import { Bar, Fact } from "../ui/Item";
import { Dot } from "../ui/Mark";
import { toast } from "../ui/Toasts";
import { newWorkspace } from "./forms";
import { deleteWorkspace } from "./remove";
import { OPEN_TEXT, ServerForm } from "./ServerForm";

const days = (d: number | null) => (d === null ? "no end" : count(d, "day"));

export default function Settings() {
  const current = createMemo(() => workspaces().find((w) => w.name === (route().id ?? workspace())) ?? workspaces()[0]);
  return (
    <div class="sheet">
      <Bar title="Settings" />
      <div class="sheet-body pair">
        <section class="block">
          <header><h2>Workspace</h2><p>One for each project. Every agent also reads <code>shared</code>.</p></header>
          <Show when={current()} keyed={false}>{(w) => <WorkspaceForm w={w()} />}</Show>
        </section>
        <div class="sheet-column">
        <section class="block">
          <header><h2>Look</h2><p>For this device only.</p></header>
          <div class="settings-lines">
            <div class="line"><span>Ground</span><Segmented label="Ground" value={settings.ground} options={[{ value: "system", label: "System" }, { value: "basalt", label: "Basalt" }, { value: "slate", label: "Slate" }, { value: "marble", label: "Marble" }]} onChange={(v) => setSettings("ground", v)} /></div>
            <Show when={isDesktop}>
              <div class="line"><span>Interface size</span><Select label="Interface size" value={String(SIZES.includes(settings.size) ? settings.size : 0)} options={[0, ...SIZES].map((v) => ({ value: String(v), label: v ? `${Math.round(v * 100)}%` : `Automatic, ${Math.round(automaticSize() * 100)}%`, hint: v ? undefined : "follows the screen" }))} onChange={(v) => setSettings("size", Number(v))} /></div>
            </Show>
            <div class="line"><span>Text size</span><Segmented label="Text size" value={String(settings.scale)} options={[0.9, 1, 1.1, 1.25, 1.4].map((v) => ({ value: String(v), label: `${Math.round(v * 100)}%` }))} onChange={(v) => setSettings("scale", Number(v))} /></div>
            <div class="line"><span>Motion</span><Segmented label="Motion" value={settings.motion} options={[{ value: "system", label: "System" }, { value: "reduced", label: "Reduced" }]} onChange={(v) => setSettings("motion", v)} /></div>
          </div>
        </section>
        <section class="block" ref={(el) => route().params.connection && queueMicrotask(() => el.scrollIntoView())}>
          <header><h2>Connection</h2><p>The memory that this window shows.</p></header>
          <dl class="facts large">
            <Fact name="Server">{isDesktop && !remote() ? "This computer, " : ""}{isDesktop ? endpoint()?.base : location.origin + pageBase}<Show when={demo}> <span class="tag">invented data</span></Show></Fact>
            <Fact name="You">{status()!.actor.name}, {status()!.actor.role}</Fact>
            <Fact name="Data"><CopyButton class="bare" text={status()!.data_dir} label={status()!.data_dir} /></Fact>
            <Fact name="MCP"><CopyButton class="bare" text={status()!.mcp_url} label={status()!.mcp_url} /></Fact>
            <Fact name="Version">{status()!.version}</Fact>
          </dl>
          <Show when={isDesktop} fallback={<Button onClick={() => leave()}>Disconnect</Button>}><ChooseServer /></Show>
        </section>
        </div>
      </div>
    </div>
  );
}

/** Desktop: the memory of this computer, or a different server. */
function ChooseServer() {
  const [other, setOther] = createSignal(remote() !== null || !!route().params.server);
  const [busy, setBusy] = createSignal(false);
  const asked = createMemo(() => route().params.server);
  createEffect(on(asked, (s) => s && setOther(true), { defer: true }));
  const choose = async (v: "this" | "other") => {
    if (v === "other" || !remote()) return setOther(v === "other");
    setBusy(true);
    await backToThisComputer();
    setBusy(false);
  };
  return (
    <div class="choose-server" aria-busy={busy()}>
      <Segmented label="Memory" value={other() ? "other" : "this"} options={[{ value: "this", label: "This computer" }, { value: "other", label: "A different server" }]} onChange={(v) => void choose(v)} />
      <Show when={other()} fallback={<p class="hint">This window opens the memory of this computer when it starts.</p>}>
        <Show when={remote()}>{(base) => <p class="hint">This window opens this server when it starts.<Show when={isOpenText(base())}> {OPEN_TEXT}</Show></p>}</Show>
        <ServerForm start={remote() ? { base: remote()!, key: endpoint()!.key } : savedServer()} focus={!!route().params.server} />
      </Show>
    </div>
  );
}

function WorkspaceForm(props: { w: Workspace }) {
  const curate = () => can("curate", props.w.name);
  /** What the person typed is apart from the data: the live events bring new data at any time. */
  const purpose = () => typedPurpose(props.w.name) ?? props.w.purpose;
  const savePurpose = async () => {
    const { name } = props.w;
    const text = purpose();
    const saved = await write(() => api().patchWorkspace(name, { purpose: text.trim() }));
    if (!saved) return;
    setWorkspaces((l) => l.map((w) => (w.name === name ? { ...w, purpose: saved.purpose } : w)));
    if (typedPurpose(name) === text) typePurpose(name, undefined);
    toast("The purpose is saved.");
  };
  const own = (t: string) => props.w.lifetimes[t] !== undefined;
  const set = (type: string, value: number | null | "default") =>
    void write(() => api().patchWorkspace(props.w.name, { lifetimes: { [type]: value } })).then((ok) => ok && toast(`${type}: ${value === "default" ? days(LIFETIME[type] ?? null) : days(value)}. It applies at once, also to old entries.`));
  return (
    <div class="workspace-form">
      <div class="workspace-title">
        <i class="workspace-sign" aria-hidden="true">{props.w.name[0]}</i>
        <div><h3>{props.w.name}</h3><small>{count(props.w.entries, "entry", "entries")} written, {count(props.w.pages, "page")}</small></div>
        <Button class="workspace-change" onClick={() => go("workspaces", null, { for: "settings" })}>Change</Button>
        <Button onClick={() => (setWorkspace(props.w.name), go("home"))}>Open</Button>
        <Show when={can("save")}><Button icon="plus" onClick={() => newWorkspace("", (name) => go("settings", name))}>New</Button></Show>
      </div>
      <Field label="Purpose" hint="Agents read it first, at the start of each session.">
        <textarea class="input" rows="3" disabled={!curate()} value={purpose()} onInput={(e) => typePurpose(props.w.name, e.currentTarget.value)} />
      </Field>
      <Show when={purpose() !== props.w.purpose}>
        <div class="actions">
          <Button solid onClick={() => void savePurpose()}>Save the purpose</Button>
          <Button onClick={() => typePurpose(props.w.name, undefined)}>Cancel</Button>
        </div>
      </Show>
      <h4 class="label">How long an entry lives</h4>
      <p class="hint">After this time without use, an entry is hidden from search. Time never deletes it. The value also fades: that is the second column, and it is fixed.</p>
      <table class="table lifetimes">
        <thead><tr><th>Type</th><th>Worth half after</th><th>Lives for</th><th><span class="visually-hidden">Reset</span></th></tr></thead>
        <tbody>
          <For each={ENTRY_TYPES}>
            {(t) => {
              const value = () => (own(t) ? props.w.lifetimes[t]! : (LIFETIME[t] ?? null));
              const choices = () => [...new Set([value(), LIFETIME[t] ?? null, 3, 7, 14, 30, 45, 60, 90, 180, 365, null])].sort((a, b) => (a ?? 1e9) - (b ?? 1e9));
              return (
                <tr classList={{ own: own(t) }}>
                  <td><Dot type={t} /> {t}</td>
                  <td class="dim">{days(HALF_LIFE[t] ?? null)}</td>
                  <td>
                    <Select
                      label={`Lifetime of ${t}`} disabled={!curate()} value={String(value())}
                      options={choices().map((d) => ({ value: String(d), label: days(d), hint: d === (LIFETIME[t] ?? null) ? "default" : undefined }))}
                      onChange={(v) => set(t, v === "null" ? null : Number(v))}
                    />
                  </td>
                  <td><Show when={own(t)}><button type="button" class="text-button" disabled={!curate()} onClick={() => set(t, "default")}>Reset to {days(LIFETIME[t] ?? null)}</button></Show></td>
                </tr>
              );
            }}
          </For>
        </tbody>
      </table>
      <Show when={curate() && props.w.name !== "shared"}>
        <div class="workspace-delete">
          <p class="hint">For a project that nobody needs any more. All that is in the workspace goes, for ever.</p>
          <Button icon="trash" onClick={() => deleteWorkspace(props.w)}>Delete the workspace</Button>
        </div>
      </Show>
    </div>
  );
}
