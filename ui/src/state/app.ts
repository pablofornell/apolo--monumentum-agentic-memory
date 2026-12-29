// The state that all views share: the connection, the route, the time, the index of all items and the live events.
import { batch, createMemo, createSignal } from "solid-js";
import { createStore } from "solid-js/store";
import { ApiError, type Client, createClient, type Endpoint, type Fetch } from "../api/client";
import { follow, type LinkState } from "../api/events";
import type { Activity, GraphEdge, GraphNode, Status, Workspace } from "../api/types";
import { desktopConnection, isDesktop } from "../desktop";
import { formatRoute, keyInHash, parseRoute, type Route, type View } from "../lib/route";
import { toast } from "../ui/Toasts";
import { readJson, setSettings, settings, writeJson } from "./settings";

// ---- time

/** One clock for all texts such as "5 min ago". It moves each 20 s, and only while the window is in view. */
export const [now, setNow] = createSignal(Date.now());
setInterval(() => document.visibilityState === "visible" && setNow(Date.now()), 20_000);
document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && setNow(Date.now()));

// ---- route

const given = keyInHash(location.hash);
// The key must not stay in the address bar or in the history.
if (given) history.replaceState(null, "", location.pathname + location.search + "#/home");
const [route, setRoute] = createSignal<Route>(parseRoute(location.hash), { equals: (a, b) => formatRoute(a) === formatRoute(b) });
export { route };
addEventListener("popstate", () => setRoute(parseRoute(location.hash)));
addEventListener("hashchange", () => {
  const key = keyInHash(location.hash);
  if (key) {
    history.replaceState(null, "", location.pathname + location.search + "#/home");
    void connect({ base: endpoint()?.base ?? pageBase, key });
  }
  setRoute(parseRoute(location.hash));
});
export function go(view: View, id: string | null = null, params: Record<string, string | null | undefined> = {}, how: { replace?: boolean } = {}) {
  const hash = formatRoute({ view, id, params });
  if (hash !== location.hash) history[how.replace ? "replaceState" : "pushState"](null, "", hash);
  setRoute(parseRoute(hash));
}
/** Keeps the view and the item, and changes some parameters. */
export const setParams = (params: Record<string, string | null>) => go(route().view, route().id, { ...route().params, ...params }, { replace: true });
/** The view that shows an item: the prefix of the id tells the kind. */
export function hrefOf(id: string): string {
  const view: View = id.startsWith("p_") ? "knowledge" : id.startsWith("c_") ? "review" : id.startsWith("s_") ? "sessions" : "journal";
  return formatRoute({ view, id });
}
export const open = (id: string) => {
  const r = parseRoute(hrefOf(id));
  go(r.view, r.id);
};

// ---- connection

export type Phase = "start" | "connect" | "ready";
export const [phase, setPhase] = createSignal<Phase>("start");
export const [endpoint, setEndpoint] = createSignal<Endpoint | null>(null);
export const [connectError, setConnectError] = createSignal<ApiError | null>(null);
export const [link, setLink] = createSignal<LinkState>("live");
export const [status, setStatus] = createSignal<Status | null>(null);
export const [workspaces, setWorkspaces] = createSignal<Workspace[]>([]);
/** A new one for each connection. */
export const [client, setClient] = createSignal<Client | null>(null);
export const api = (): Client => client()!;

/** The last answers for some views, so that they show at once, and also while the server is away. Only in memory. */
export const remembered = new Map<string, object>();

/** The folder of this page: the server can be behind a proxy, below a path such as `https://host/memory/`. */
export const pageBase = isDesktop ? "" : location.pathname.replace(/\/[^/]*$/, "");
/** Two servers below two paths of one host have the same storage. */
const STORE = `monumentum.connection${pageBase}`;
let fetcher: Fetch | undefined;
/** True if the data is invented (development only). */
export let demo = false;

/** Desktop only: the address of the different server that a person chose. `null`: the memory of this computer. */
export const [remote, setRemote] = createSignal<string | null>(null);
/** Desktop only: that choice for the next start. The owner key of this computer is never in it: `connection` gives it. */
const SERVER = "monumentum.server";
export const savedServer = () => readJson<Endpoint>(SERVER);

let stream: ReturnType<typeof follow> | null = null;
/** The newest try wins: an older one that ends later changes nothing. */
let turn = 0;
const OLD = new ApiError("old", "A newer try replaced this one.");
/** The address of the memory that was open last. */
let openBase: string | null = null;

/** Tests the server, and only then opens it. If the test fails, all stays as it is. */
async function enter(at: Endpoint, other = false): Promise<void> {
  const mine = ++turn;
  // An address in the network that nobody has gives no answer for minutes.
  const stop = new AbortController();
  const limit = other ? setTimeout(() => stop.abort(), 8000) : 0;
  const test = createClient(at, fetcher ?? ((url, init) => fetch(url, { ...init, signal: stop.signal })));
  try {
    const [s, w] = await Promise.all([test.status(), test.workspaces()]);
    if (mine !== turn) throw OLD;
    if (s.name !== "monumentum") throw new ApiError("bad_answer", "This address does not answer as Monumentum.", "Check the address of the server.");
    stream?.stop();
    remembered.clear();
    const c = createClient(at, fetcher);
    batch(() => {
      setEndpoint(at);
      setRemote(other ? at.base : null);
      setConnectError(null);
      setLink("live");
      setFeed([]);
      setIndex(EMPTY);
      setClient(c);
      setStatus(s);
      setWorkspaces(w.items);
      if (settings.workspace && !w.items.some((x) => x.name === settings.workspace)) setSettings("workspace", null);
      // An item of one memory is not in a different one.
      if (openBase !== null && openBase !== at.base) route().view === "settings" ? go("settings", null, { connection: "1" }, { replace: true }) : go("home", null, {}, { replace: true });
      setPhase("ready");
    });
    openBase = at.base;
    stream = follow(c, {
      activity: receive,
      state(next) {
        setLink(next);
        // Also the first time: the stream can start long after the first reads.
        if (next === "live") refresh();
        if (next === "denied") leave(new ApiError("unauthorized", "The key is no longer correct.", "Someone removed it. Use a new key.", 401));
      },
    });
    void loadIndex();
  } catch (e) {
    if (mine !== turn) throw OLD;
    throw e instanceof ApiError ? e : new ApiError("internal", String(e));
  } finally {
    clearTimeout(limit);
  }
}
const tidy = (to: Endpoint): Endpoint => ({ base: to.base.trim().replace(/\/+$/, ""), key: to.key.trim() });
function showDoor(why: ApiError | null) {
  batch(() => {
    setConnectError(why);
    setPhase("connect");
  });
}
/** Opens this server. If that fails, the connect screen tells why. */
export async function connect(to: Endpoint, other = false): Promise<boolean> {
  const at = tidy(to);
  setEndpoint(at);
  try {
    await enter(at, other);
    if (!isDesktop && !demo) writeJson(STORE, at);
    return true;
  } catch (e) {
    if (e !== OLD) showDoor(e as ApiError);
    return false;
  }
}

/** Desktop: opens the memory of this computer, also at the next start. It throws if that fails, and then nothing changed. */
export async function openLocal(): Promise<void> {
  try {
    await enter(await desktopConnection());
  } catch (e) {
    if (e === OLD) return;
    throw new ApiError("local", "The memory of this computer did not open.", e instanceof ApiError ? `${e.message} ${e.hint ?? ""}` : String(e));
  }
  localStorage.removeItem(SERVER);
}
/**
 * Desktop: opens a different server, also at the next start. It throws if that fails, and then nothing changed.
 * `false`: the key is not saved, because it is the owner key of this computer, or because that is not known.
 */
export async function openServer(to: Endpoint): Promise<boolean> {
  const at = tidy(to);
  const own = await desktopConnection().catch(() => null);
  if (own && own.key === at.key && tidy(own).base === at.base) return openLocal().then(() => true);
  try {
    await enter(at, true);
  } catch (e) {
    if (e === OLD) return true;
    throw e;
  }
  const keep = own ? own.key !== at.key : status()!.actor.name !== "owner";
  writeJson(SERVER, keep ? at : { base: at.base });
  return keep;
}
/** Back to the connect screen. The key goes. */
export function leave(why: ApiError | null = null) {
  turn++;
  stream?.stop();
  stream = null;
  remembered.clear();
  if (isDesktop && remote()) writeJson(SERVER, { base: remote() });
  else if (!isDesktop && !demo) localStorage.removeItem(STORE);
  batch(() => {
    setConnectError(why);
    setEndpoint((e) => (e ? { base: e.base, key: "" } : null));
    setPhase("connect");
    setFeed([]);
    setIndex(EMPTY);
  });
}
export const retryLink = () => stream?.retry();
// The old connection can be dead without a sign, so it starts again.
addEventListener("online", () => stream?.renew());

export async function start() {
  if (import.meta.env.DEV || import.meta.env.MODE === "mock") {
    const mode = new URLSearchParams(location.search).get("mock");
    if (mode !== null) {
      fetcher = (await import("../api/mock/server")).mockFetch(mode);
      demo = true;
      return void connect({ base: pageBase, key: "mm_demo" });
    }
  }
  if (isDesktop) {
    const { base, key } = savedServer();
    if (base) {
      setRemote(base);
      return void (key ? await connect({ base, key }, true) : showDoor(null));
    }
    return void (await openLocal().catch(showDoor));
  }
  // In a browser the memory is always the server of this page: its security policy permits no other.
  const at = { base: pageBase, key: given ?? readJson<Endpoint>(STORE).key ?? "" };
  setEndpoint(at);
  if (at.key) await connect(at);
  else setPhase("connect");
}

// ---- what the actor can do

/** One place for the rules of the contract, section 2. A view hides what is not permitted. */
export function can(action: "save" | "curate" | "keys", workspace?: string): boolean {
  const a = status()?.actor;
  if (!a || a.kind !== "person" || (workspace && a.workspaces && !a.workspaces.includes(workspace))) return false;
  if (action === "keys") return a.role === "curator" && a.workspaces === null;
  return action === "save" ? a.role !== "reader" : a.role === "curator";
}

// ---- workspace in view

export const workspace = () => settings.workspace;
export const setWorkspace = (w: string | null) => setSettings("workspace", w);
/** For the parameters of the client. */
export const inView = () => settings.workspace ?? undefined;
export const lifetimesOf = (name: string) => workspaces().find((w) => w.name === name)?.lifetimes;
/** Where a new thing goes, if the person sees all workspaces. */
export const homeWorkspace = () => settings.workspace ?? workspaces().find((w) => w.name !== "shared")?.name ?? "shared";

// ---- the index: a title for each id, from one request

export interface Index {
  nodes: GraphNode[];
  edges: GraphEdge[];
  byId: Map<string, GraphNode>;
  /** `workspace:address` → page. */
  byAddress: Map<string, GraphNode>;
  ready: boolean;
}
const EMPTY: Index = { nodes: [], edges: [], byId: new Map(), byAddress: new Map(), ready: false };
export const [index, setIndex] = createSignal<Index>(EMPTY);
export const [indexError, setIndexError] = createSignal<ApiError | null>(null);
/** Counts the reads: an answer that is older than the one in view is dropped. */
let reads = 0;
let indexRead = 0;
let workspacesRead = 0;
export async function loadIndex() {
  const c = client();
  if (!c) return;
  const mine = ++reads;
  try {
    const { nodes, edges } = await c.graph();
    if (c !== client() || mine < indexRead) return;
    indexRead = mine;
    const byId = new Map(nodes.map((n) => [n.id, n]));
    batch(() => {
      setIndexError(null);
      setIndex({
        nodes, edges, byId, ready: true,
        byAddress: new Map(nodes.filter((n) => n.address).map((n) => [`${n.workspace}:${n.address}`, n])),
      });
    });
  } catch (e) {
    if (e instanceof ApiError && c === client() && mine > indexRead) setIndexError(e);
  }
}
export const nodesInView = createMemo(() => (workspace() ? index().nodes.filter((n) => n.workspace === workspace()) : index().nodes));

// ---- live

/** Goes up when the stored data changed. The queries in view then read again, without a flicker. */
export const [version, setVersion] = createSignal(0);
/** The last events, newest first. */
export const [feed, setFeed] = createSignal<Activity[]>([]);
const listeners = new Set<(a: Activity) => void>();
export function onActivity(run: (a: Activity) => void) {
  listeners.add(run);
  return () => void listeners.delete(run);
}
/** An item was deleted: its text must not stay in what is kept here. */
export function forgetItem(id: string) {
  remembered.clear();
  setFeed((l) => l.map((a) => (a.items.includes(id) ? { ...a, text: null } : a)));
}
/**
 * The purpose of a workspace that a person typed and did not save. It is here, and not in the settings, because the
 * choice of a different workspace leaves the settings.
 */
const [purposes, setPurposes] = createStore<Record<string, string | undefined>>({});
const purposeKey = (name: string) => `${endpoint()?.base ?? ""} ${name}`;
export const typedPurpose = (name: string) => purposes[purposeKey(name)];
export const typePurpose = (name: string, text: string | undefined) => setPurposes(purposeKey(name), text);

/** A workspace was deleted: no view asks for it again. `true`: it was the one in view, and now all are. */
export function forgetWorkspace(name: string): boolean {
  const inView = settings.workspace === name;
  batch(() => {
    remembered.clear();
    setWorkspaces((l) => l.filter((w) => w.name !== name));
    setFeed((l) => l.filter((a) => a.workspace !== name));
    typePurpose(name, undefined);
    if (inView) setSettings("workspace", null);
  });
  return inView;
}
const tellGone = (name: string) => toast(`The workspace ${name} was deleted. You see all workspaces now.`);

const READS = new Set(["search", "read", "context"]);
let timer = 0;
let last = 0;
function receive(a: Activity) {
  setNow(Date.now());
  if (a.action === "delete") {
    a.items.forEach(forgetItem);
    // The person who does it reads it from the dialog.
    if (!a.items.length && forgetWorkspace(a.workspace) && a.actor !== status()?.actor.name) tellGone(a.workspace);
  }
  setFeed((l) => [a, ...l.filter((x) => x.id !== a.id)].slice(0, 200));
  for (const run of listeners) run(a);
  if (READS.has(a.action)) return;
  // Many agents can write at the same time: one read for all of it, at most each 1.5 s.
  timer ||= window.setTimeout(refresh, Math.max(250, last + 1500 - Date.now()));
}
/** Reads all that is in view again: after an own change, after events, or when the server is back. */
export function refresh() {
  clearTimeout(timer);
  timer = 0;
  last = Date.now();
  setVersion((v) => v + 1);
  void loadIndex();
  const c = client();
  const mine = ++reads;
  void c?.workspaces().then((w) => {
    if (c !== client() || mine < workspacesRead) return;
    workspacesRead = mine;
    // Deleted while the connection was lost. A workspace that is new here can be missing in an old answer, so it must have been in the list.
    const chosen = settings.workspace;
    const gone = chosen && workspaces().some((x) => x.name === chosen) && !w.items.some((x) => x.name === chosen);
    setWorkspaces(w.items);
    if (gone && forgetWorkspace(chosen)) tellGone(chosen);
  }, () => {});
}
