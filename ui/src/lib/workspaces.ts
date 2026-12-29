// The list of workspaces: what each one has, in which order, what matches, and where the person goes after the choice.
import { type Activity, ENTRY_TYPES, type GraphNode, type Workspace } from "../api/types";
import { match, type Range } from "./fuzzy";
import type { Route } from "./route";

export interface WorkspaceFacts {
  /** The last time that something was written, changed or used here. `null`: never. */
  last: number | null;
  /** What is in force, by type, in the order of the cross-section. Pages are last, as the rock. */
  vein: { type: string; n: number }[];
}
const VEIN: readonly string[] = [...ENTRY_TYPES, "page"];

/** One walk over all items, for all workspaces. */
export function factsOf(nodes: readonly Pick<GraphNode, "workspace" | "kind" | "type" | "state" | "fresh_from" | "created_at">[], feed: readonly Pick<Activity, "workspace" | "at">[]): Map<string, WorkspaceFacts> {
  const last = new Map<string, number>();
  const types = new Map<string, Map<string, number>>();
  const see = (workspace: string, at: number) => at > (last.get(workspace) ?? 0) && last.set(workspace, at);
  for (const n of nodes) {
    see(n.workspace, Math.max(n.fresh_from, n.created_at));
    if (n.state !== "in_force") continue;
    const type = n.kind === "page" ? "page" : n.type;
    let own = types.get(n.workspace);
    if (!own) types.set(n.workspace, (own = new Map()));
    own.set(type, (own.get(type) ?? 0) + 1);
  }
  for (const a of feed) see(a.workspace, a.at);
  return new Map([...new Set([...last.keys(), ...types.keys()])].map((w) => [w, { last: last.get(w) ?? null, vein: VEIN.flatMap((type) => (types.get(w)?.has(type) ? [{ type, n: types.get(w)!.get(type)! }] : [])) }]));
}

export const WORKSPACE_SORTS = ["recent", "name", "size", "review"] as const;
export type WorkspaceSort = (typeof WORKSPACE_SORTS)[number];
export const sizeOf = (w: Pick<Workspace, "entries" | "pages">) => w.entries + w.pages;

const byName = (a: Workspace, b: Workspace) => a.name.localeCompare(b.name, "en", { numeric: true });
export function sortWorkspaces(list: readonly Workspace[], facts: ReadonlyMap<string, WorkspaceFacts>, sort: WorkspaceSort): Workspace[] {
  // A workspace without any item is as old as itself: a new one is near the top.
  const last = (w: Workspace) => facts.get(w.name)?.last ?? w.created_at;
  const by = {
    recent: (a: Workspace, b: Workspace) => last(b) - last(a),
    name: () => 0,
    size: (a: Workspace, b: Workspace) => sizeOf(b) - sizeOf(a),
    review: (a: Workspace, b: Workspace) => b.held - a.held || last(b) - last(a),
  }[sort];
  return [...list].sort((a, b) => by(a, b) || byName(a, b));
}

/** The workspaces that match. The start of a name is first, then all other names, then purposes. In each part the order stays. */
export function findWorkspaces(query: string, list: readonly Workspace[]): { w: Workspace; ranges: Range[] }[] {
  if (!query.trim()) return list.map((w) => ({ w, ranges: [] }));
  const parts: { w: Workspace; ranges: Range[] }[][] = [[], [], [], []];
  for (const w of list) {
    const name = match(query, w.name);
    // A score of 500 or more has the text itself, or all its words. Less has only its letters, in this order.
    if (name) parts[name.ranges[0]?.[0] === 0 && name.score > 1000 ? 0 : name.score >= 500 ? 1 : 3]!.push({ w, ranges: name.ranges });
    else if ((match(query, w.purpose)?.score ?? 0) >= 100) parts[2]!.push({ w, ranges: [] });
  }
  return parts.flat();
}

/**
 * Where the person goes after the choice of a workspace: back to where they were, if that still makes sense.
 * An item of a different workspace does not. `ownerOf` gives the workspace of an item, if it is known.
 */
export function routeAfter(from: Route | null, now: string | null, to: string | null, ownerOf: (id: string) => string | undefined): Route {
  const home: Route = { view: "home", id: null, params: {} };
  if (!from) return home;
  // The settings show the workspace in view, if the address has no name.
  if (from.view === "settings") return { ...from, id: null };
  // All workspaces have each item, and a new page is not an item yet.
  if (from.id === null || to === now || to === null || from.id === "new" || ownerOf(from.id) === to) return from;
  // "Waits for you" opens the first change by itself, so it does that again.
  if (from.view === "review" && from.params.state !== "all") return { ...from, id: null };
  return home;
}
