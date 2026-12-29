// The workspaces: which project do I look at? It works for 5 and for 300 of them.
import { batch, createMemo, createSignal, For, onCleanup, onMount, Show, untrack } from "solid-js";
import { count } from "../lib/text";
import { ago } from "../lib/time";
import { factsOf, findWorkspaces, routeAfter, sizeOf, sortWorkspaces, WORKSPACE_SORTS, type WorkspaceSort } from "../lib/workspaces";
import { can, feed, go, index, now, route, setWorkspace, workspace, workspaces } from "../state/app";
import { readJson, writeJson } from "../state/settings";
import { Button, Empty, IconButton, Segmented } from "../ui/controls";
import { Found } from "../ui/Found";
import { Icon } from "../ui/icons";
import { Virtual } from "../ui/Virtual";
import { came, goBack, goTo } from "./came";
import { newWorkspace } from "./forms";

const STORE = "monumentum.workspaces";
const SORTS: Record<WorkspaceSort, string> = { recent: "Last use", name: "Name", size: "Size", review: "To review" };
/** The row for all workspaces. No workspace can have this name. */
const ALL = "*";

export default function Workspaces() {
  let input!: HTMLInputElement;
  /** The settings also need a workspace. That choice does not change what is in view. */
  const forSettings = () => route().params.for === "settings";
  const [text, setText] = createSignal("");
  const saved = readJson<{ sort: WorkspaceSort }>(STORE).sort;
  const [sort, setSort] = createSignal<WorkspaceSort>(saved && WORKSPACE_SORTS.includes(saved) ? saved : "recent");
  const [touched, setTouched] = createSignal(false);
  onMount(() => input.focus());

  const facts = createMemo(() => factsOf(index().nodes, feed()));
  const byName = createMemo(() => new Map(workspaces().map((w) => [w.name, w])));
  const names = createMemo(() => workspaces().map((w) => w.name).join("\n"));
  /** The index can come later. It gives the order only if the person did not start to choose. */
  const ready = createMemo<boolean>((was) => was || (index().ready && !touched()), false);
  // The numbers are live, but the order stays while this view is open: a row must not move away from the pointer.
  const list = createMemo(() => {
    names(), ready();
    const [query, by] = [text(), sort()];
    return untrack(() => findWorkspaces(query, sortWorkspaces(workspaces(), facts(), by)).map((x) => ({ name: x.w.name, ranges: x.ranges })));
  });
  const all = () => !forSettings() && "all workspaces".startsWith(text().trim().toLowerCase());
  const rows = createMemo(() => {
    const query = text().trim().toLowerCase();
    // While a person types, a workspace whose name starts so is more likely than all of them.
    const before = query ? list().filter((r) => r.name.toLowerCase().startsWith(query)).length : 0;
    return all() ? [...list().slice(0, before), { name: ALL, ranges: [] }, ...list().slice(before)] : list();
  });
  const current = () => (forSettings() ? (came()?.id ?? workspace() ?? undefined) : (workspace() ?? ALL));

  /** By name: the rows can change under it. */
  const [chosen, setChosen] = createSignal<string | null>(null);
  const active = createMemo(() => {
    const at = (name: string | null | undefined) => rows().findIndex((r) => r.name === name);
    const i = at(chosen());
    return i >= 0 ? i : !rows().length ? -1 : text().trim() ? 0 : Math.max(0, at(current()));
  });
  const mark = (i: number) => (setTouched(true), setChosen(rows()[i]?.name ?? null));

  const take = (name: string) => {
    if (forSettings()) return goTo({ view: "settings", id: name, params: {} });
    const to = name === ALL ? null : name;
    const next = routeAfter(came(), workspace(), to, (id) => index().byId.get(id)?.workspace);
    batch(() => (setWorkspace(to), goTo(next)));
  };
  const setUp = (name: string | undefined) => name && name !== ALL && go("settings", name);
  const make = (name = "") => newWorkspace(name, take);

  const onKey = (e: KeyboardEvent) => {
    if (e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "Enter" && e.shiftKey) setUp(rows()[active()]?.name);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  // Also when the focus is outside this view, for example after a click on an empty place.
  const onEscape = (e: KeyboardEvent) => e.key === "Escape" && !e.isComposing && !e.defaultPrevented && !document.querySelector("dialog[open]") && (e.preventDefault(), goBack());
  onMount(() => addEventListener("keydown", onEscape));
  onCleanup(() => removeEventListener("keydown", onEscape));
  const onInputKey = (e: KeyboardEvent) => {
    if (e.isComposing || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    const last = rows().length - 1;
    const to = { ArrowDown: active() + 1, ArrowUp: active() - 1, PageDown: active() + 8, PageUp: active() - 8 }[e.key];
    if (to !== undefined) last >= 0 && mark(Math.max(0, Math.min(last, to)));
    else if (e.key === "Enter") rows()[active()] && take(rows()[active()]!.name);
    else return;
    e.preventDefault();
  };
  const largest = createMemo(() => Math.max(1, ...workspaces().map(sizeOf)));

  return (
    <div class="workspaces" onKeyDown={onKey}>
      <header class="search-head">
        <Icon name="search" size={18} />
        <input
          ref={input} type="search" role="combobox" aria-expanded="true" aria-controls="workspaces" aria-activedescendant={active() >= 0 ? `workspaces-${active()}` : undefined}
          aria-label="Find a workspace" placeholder={forSettings() ? "Which workspace do you want to set up?" : "Find a workspace"} autocomplete="off" spellcheck={false}
          value={text()} onInput={(e) => (setTouched(true), setChosen(null), setText(e.currentTarget.value))} onKeyDown={onInputKey}
        />
        <IconButton icon="close" label="Back" keys="Esc" onClick={goBack} />
      </header>
      <div class="search-info">
        <span aria-live="polite">{text().trim() ? `${list().length} of ${count(workspaces().length, "workspace")}` : count(workspaces().length, "workspace")}</span>
        <span class="bar-space" />
        <Segmented label="Order" value={sort()} options={WORKSPACE_SORTS.map((s) => ({ value: s, label: SORTS[s] }))} onChange={(s) => (setSort(s), /* a new order is read from its top */ mark(0), writeJson(STORE, { sort: s }))} />
        <Show when={can("save")}><Button icon="plus" onClick={() => make()}>New<span class="wide-only"> workspace</span></Button></Show>
      </div>
      <Show when={workspaces().length < 2}><p class="hint workspaces-few">One workspace for each project is a good start. An agent makes its own when it opens it for the first time.</p></Show>
      <div class="ws-row ws-head label" aria-hidden="true"><i /><span>Name and purpose</span><span>What is in force</span><span>Entries</span><span>Pages</span><span>To review</span><span>Last use</span><i /></div>
      <div class="workspaces-list">
        <Show when={rows().length} fallback={<Empty title={`No workspace matches "${text().trim()}"`} action={can("save") ? <Button icon="plus" onClick={() => make(text().trim())}>New workspace</Button> : undefined}>The search looks at names and purposes.</Empty>}>
          <Virtual id="workspaces" label="Workspaces" count={rows().length} height={52} active={active()} follow reset={`${text()} ${sort()}`} onActive={mark} onOpen={(i) => rows()[i] && take(rows()[i]!.name)}>
            {(i) => <Show when={rows()[i]}>{(r) => <WorkspaceRow name={r().name} ranges={r().ranges} current={r().name === current()} largest={largest()} facts={facts} get={(n) => byName().get(n)} onSetUp={() => setUp(r().name)} />}</Show>}
          </Virtual>
        </Show>
      </div>
      <footer class="palette-foot"><span><kbd>↑↓</kbd> choose</span><span><kbd>↵</kbd> open</span><Show when={!forSettings()}><span><kbd>Shift ↵</kbd> settings</span></Show><span><kbd>Esc</kbd> back</span></footer>
    </div>
  );
}

type Facts = ReturnType<typeof factsOf>;
function WorkspaceRow(props: { name: string; ranges: [number, number][]; current: boolean; largest: number; facts(): Facts; get(name: string): ReturnType<typeof workspaces>[number] | undefined; onSetUp(): void }) {
  const whole = () => props.name === ALL;
  const sum = (k: "entries" | "pages" | "held") => (whole() ? workspaces().reduce((n, w) => n + w[k], 0) : (props.get(props.name)?.[k] ?? 0));
  const last = () => (whole() ? Math.max(0, ...[...props.facts().values()].map((f) => f.last ?? 0)) || null : (props.facts().get(props.name)?.last ?? null));
  const vein = () => props.facts().get(props.name)?.vein ?? [];
  /** The area tells the amount, or a small workspace beside a very large one would have no picture. */
  const length = () => Math.sqrt((sum("entries") + sum("pages")) / props.largest);
  const time = () => {
    const [at, made] = [last(), props.get(props.name)?.created_at];
    return at ? ago(at, now()) : index().ready && made ? `made ${ago(made, now())}` : "";
  };
  return (
    <div class="ws-row" classList={{ current: props.current }}>
      <i class="workspace-sign" classList={{ all: whole() }} aria-hidden="true">{whole() ? "" : props.name[0]}</i>
      <div class="ws-text">
        <p><span class="ws-name"><Show when={!whole()} fallback="All workspaces"><Found text={props.name} ranges={props.ranges} /></Show></span><Show when={props.current}><span class="tag">{route().params.for === "settings" ? "open" : "in view"}</span></Show></p>
        <small>{whole() ? "Everything, side by side" : props.get(props.name)?.purpose || "No purpose yet"}</small>
      </div>
      <Show when={!whole()} fallback={<i />}>
        <i class="ws-vein" aria-hidden="true" style={{ width: `${Math.max(2, length() * 100)}%` }}><For each={vein()}>{(v) => <i data-type={v.type} style={{ "flex-grow": v.n }} />}</For></i>
      </Show>
      <span class="ws-n">{sum("entries").toLocaleString("en")}<span class="visually-hidden"> entries</span></span>
      <span class="ws-n">{sum("pages").toLocaleString("en")}<span class="visually-hidden"> pages</span></span>
      <span class="ws-held"><Show when={sum("held")}><b class="badge">{sum("held")}</b><span class="visually-hidden"> to review</span></Show></span>
      <span class="ws-time">{time()}</span>
      <Show when={!whole()} fallback={<i />}>
        <button type="button" tabindex="-1" class="icon-button" aria-label={`Settings of ${props.name}`} data-tip="Settings" data-keys="Shift ↵" onClick={(e) => (e.stopPropagation(), props.onSetUp())}><Icon name="settings" /></button>
      </Show>
    </div>
  );
}
