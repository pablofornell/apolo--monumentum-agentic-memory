// The frame: the rail, the view, and the keys that operate in all views.
import { createEffect, createSignal, ErrorBoundary, For, Match, onCleanup, onMount, Show, Suspense, Switch } from "solid-js";
import { dragBar, isDesktop, windowActions } from "../desktop";
import { hostOf } from "../lib/server";
import { ago } from "../lib/time";
import { client, feed, link, now, phase, remote, retryLink, route, setWorkspace, workspace, workspaces } from "../state/app";
import { Loading } from "../ui/controls";
import { Dialog, DialogHost, openDialog } from "../ui/Dialog";
import { Icon, Logo, Wordmark } from "../ui/icons";
import { Guard, later } from "../ui/later";
import { Mark } from "../ui/Mark";
import { MenuHost, openMenu } from "../ui/Menu";
import { toast, ToastHost } from "../ui/Toasts";
import { TooltipHost } from "../ui/Tooltip";
import { commands, NAV } from "./commands";
import { Connect } from "./Connect";
import { newWorkspace } from "./forms";
import Home from "./Home";
import Agents from "./Agents"; // the first page uses parts of these two, so they are in the first bundle
import Sessions from "./Sessions";

const Graph = later(() => import("./Graph"));
const Knowledge = later(() => import("./Knowledge"));
const Journal = later(() => import("./Journal"));
const Search = later(() => import("./Search"));
const Review = later(() => import("./Review"));
const Health = later(() => import("./Health"));
const Settings = later(() => import("./Settings"));
const Palette = later(() => import("./Palette"));

const [palette, setPalette] = createSignal(false);
/** What a person types while the palette still loads. It is for the palette, and never a key of the view behind it. */
let early = "";
const typedEarly = () => early; // a call, so that Solid reads it when the palette is here
function catchEarlyKeys(e: KeyboardEvent) {
  if (!palette()) return void (early = "");
  if (document.querySelector("dialog[open]")) return;
  if (e.key === "Escape") setPalette(false);
  else if (e.key === "Backspace") early = early.slice(0, -1);
  else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) early += e.key;
  e.preventDefault();
  e.stopImmediatePropagation();
}
const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl";

export function Shell() {
  return (
    <>
      <Show when={isDesktop}><TitleBar /></Show>
      {/* Keyed: a different server gets a new frame, so nothing of the old one stays. */}
      <Show when={phase() === "ready" && client()} keyed fallback={<Connect />}>{(_) => <Frame />}</Show>
      <DialogHost />
      <MenuHost />
      <ToastHost />
      <TooltipHost />
    </>
  );
}

function Frame() {
  useKeys();
  createEffect(() => (document.title = `${NAV.find((n) => n.view === route().view)?.name ?? "Search"} · ${workspace() ?? "Monumentum"}`));
  return (
    <div class="app">
      <a class="skip" href="#stage" onClick={(e) => (e.preventDefault(), document.getElementById("stage")?.focus())}>Go to the content</a>
      <Rail />
      <main id="stage" class="stage" tabindex="-1">
        <Guard of={route().view}>
          <Suspense fallback={<Loading />}>
            <Switch>
              <Match when={route().view === "home"}><Home /></Match>
              <Match when={route().view === "graph"}><Graph /></Match>
              <Match when={route().view === "knowledge"}><Knowledge /></Match>
              <Match when={route().view === "journal"}><Journal /></Match>
              <Match when={route().view === "search"}><Search /></Match>
              <Match when={route().view === "review"}><Review /></Match>
              <Match when={route().view === "sessions"}><Sessions /></Match>
              <Match when={route().view === "health"}><Health /></Match>
              <Match when={route().view === "agents"}><Agents /></Match>
              <Match when={route().view === "settings"}><Settings /></Match>
            </Switch>
          </Suspense>
        </Guard>
      </main>
      <Show when={palette()}>
        <ErrorBoundary fallback={(e) => (queueMicrotask(() => (setPalette(false), toast(`The search did not open. ${String(e)}`, { tone: "error" }))), null)}>
          <Suspense><Palette start={typedEarly()} onClose={() => setPalette(false)} /></Suspense>
        </ErrorBoundary>
      </Show>
    </div>
  );
}

function Rail() {
  const held = () => workspaces().reduce((n, w) => n + (!workspace() || w.name === workspace() ? w.held : 0), 0);
  const choose = (at: Element) =>
    openMenu(
      at,
      [
        { label: "All workspaces", checked: !workspace(), run: () => setWorkspace(null) },
        null,
        ...workspaces().map((w) => ({ label: w.name, aside: w.held ? `${w.held} to review` : undefined, checked: w.name === workspace(), run: () => setWorkspace(w.name) })),
        null,
        { label: "New workspace", icon: "plus" as const, run: newWorkspace },
      ],
      "Workspace",
    );
  return (
    <nav class="rail" aria-label="Main">
      <a class="rail-name" href="#/home" aria-label="Monumentum, home"><Logo /><Wordmark /></a>
      <button type="button" class="rail-search" onClick={() => setPalette(true)} aria-label="Search" data-tip="Search and commands" data-keys={`${mod} K`}>
        <Icon name="search" /><span>Search</span><kbd>{mod} K</kbd>
      </button>
      <button type="button" class="rail-workspace" aria-haspopup="menu" aria-label={`Workspace: ${workspace() ?? "all"}`} data-tip="Workspace" onClick={(e) => choose(e.currentTarget)}>
        <i class="workspace-sign" classList={{ all: !workspace() }} aria-hidden="true">{workspace()?.[0] ?? ""}</i><span>{workspace() ?? "All workspaces"}</span><Icon name="down" size={10} />
      </button>
      <ul class="rail-nav">
        <For each={NAV}>
          {(n) => (
            <li classList={{ gap: n.view === "review" || n.view === "agents" }}>
              <a href={`#/${n.view}`} aria-current={route().view === n.view ? "page" : undefined} aria-label={n.view === "review" && held() ? `Review, ${held()} waiting` : n.name}>
                <Icon name={n.icon} /><span>{n.name}</span>
                <Show when={n.view === "review" && held()}><b class="badge">{held()}</b></Show>
              </a>
            </li>
          )}
        </For>
      </ul>
      <button type="button" class="rail-more" aria-label="More views" onClick={(e) => openMenu(e.currentTarget, NAV.slice(4).map((n) => ({ label: n.name, icon: n.icon, checked: undefined, aside: n.view === "review" && held() ? String(held()) : undefined, run: () => (location.hash = `#/${n.view}`) })), "More views")}>
        <Icon name="more" /><span>More</span><Show when={held()}><b class="badge">{held()}</b></Show>
      </button>
      <div class="rail-foot">
        <Show when={remote()}>{(base) => <a class="rail-server" href="#/settings?connection=1" aria-label={`Server: ${hostOf(base())}`} data-tip={`Not this computer: ${base()}`}><Icon name="external" size={11} /><span>{hostOf(base())}</span></a>}</Show>
        <button type="button" class="link-state" data-state={link()} onClick={() => (link() === "live" ? help() : retryLink())} data-tip={link() === "live" ? "Keys and signs" : "Try now"}>
          <i aria-hidden="true" />
          <span aria-live="polite">{link() === "live" ? (feed()[0] ? `Last event ${ago(feed()[0]!.at, now())}` : "Live") : "Server lost. Trying again"}</span>
          <kbd>?</kbd>
        </button>
      </div>
    </nav>
  );
}

const SIGNS = "M0 5.5h10|M.5 .5h9v9h-9z|M0 0l10 10M10 0L0 10".split("|");
function TitleBar() {
  return (
    <header class="title-bar" {...dragBar}>
      <span>{phase() === "ready" ? (workspace() ?? "All workspaces") : "Monumentum"}</span>
      <For each={["Minimise", "Maximise", "Close"] as const}>
        {(n, i) => (
          <button type="button" class={n.toLowerCase()} aria-label={`${n} the window`} onClick={() => void windowActions[n.toLowerCase() as "close"]()}>
            <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d={SIGNS[i()]} /></svg>
          </button>
        )}
      </For>
    </header>
  );
}

const typing = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
function useKeys() {
  let first = -Infinity;
  const onKey = (e: KeyboardEvent) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") {
      e.preventDefault();
      if (!document.querySelector("dialog[open]")) setPalette(true);
      return;
    }
    if (mod || e.altKey || e.defaultPrevented || typing(e.target) || document.querySelector("dialog[open]")) return;
    const chord = performance.now() - first < 1200 ? `g ${e.key}` : e.key;
    first = -Infinity;
    if (e.key === "?") return void (e.preventDefault(), help());
    const c = commands().find((x) => x.keys === chord && (!x.when || x.when()));
    if (c) return void (e.preventDefault(), c.run());
    if (e.key === "g") first = performance.now();
  };
  onMount(() => (addEventListener("keydown", catchEarlyKeys, true), addEventListener("keydown", onKey)));
  onCleanup(() => (removeEventListener("keydown", catchEarlyKeys, true), removeEventListener("keydown", onKey)));
}

/** The keys, and how to read the marks. */
export function help() {
  const signs = [
    { of: { kind: "entry", type: "note", life: 0.85, worth: 0.95, state: "in_force" }, text: "Fresh. The ring is the life that is left, the core is the worth now." },
    { of: { kind: "entry", type: "note", life: 0.25, worth: 0.35, state: "in_force" }, text: "Old. It leaves soon, unless an agent uses it." },
    { of: { kind: "entry", type: "decision", life: null, worth: 1, state: "in_force" }, text: "No ring: it has no end." },
    { of: { kind: "entry", type: "lesson", life: null, worth: 1, state: "in_force", candidate: true }, text: "A candidate. Useful many times, so it can become a page." },
    { of: { kind: "page", type: "page", life: null, worth: 1, state: "in_force" }, text: "A page. It is stone: time does not change it." },
    { of: { kind: "page", type: "page", life: null, worth: 1, state: "in_force", protected: true }, text: "A protected page. Changes of agents wait for you." },
    { of: { kind: "entry", type: "fact", life: null, worth: 1, state: "in_force", pinned: true }, text: "Pinned." },
    { of: { kind: "entry", type: "step", life: 0, worth: 0, state: "expired" }, text: "Expired. It is hidden, not deleted." },
    { of: { kind: "entry", type: "fact", life: null, worth: 1, state: "superseded" }, text: "Replaced by something newer." },
  ] as const;
  openDialog((close) => (
    <Dialog label="Signs and keys" class="wide" onClose={close}>
      <div class="dialog-body help">
        <section><h3 class="label">How to read a sign</h3><ul class="signs"><For each={signs}>{(s) => <li><Mark of={s.of} size={22} /><span>{s.text}</span></li>}</For></ul></section>
        <section>
          <h3 class="label">Keys</h3>
          <dl class="keys">
            <div><dt>Search and commands</dt><dd><kbd>{mod} K</kbd></dd></div>
            <For each={commands().filter((c) => c.keys)}>{(c) => <div><dt>{c.name}</dt><dd><kbd>{c.keys}</kbd></dd></div>}</For>
            <div><dt>Move in a list</dt><dd><kbd>↑ ↓</kbd> <kbd>j k</kbd></dd></div>
            <div><dt>Pin, verify an entry</dt><dd><kbd>p</kbd> <kbd>v</kbd></dd></div>
            <div><dt>Graph: move, zoom, all in view</dt><dd><kbd>arrows</kbd> <kbd>+ −</kbd> <kbd>0</kbd></dd></div>
            <div><dt>Save in the editor</dt><dd><kbd>{mod} S</kbd></dd></div>
          </dl>
        </section>
      </div>
    </Dialog>
  ));
}
