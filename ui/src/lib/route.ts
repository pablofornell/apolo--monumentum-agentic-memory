// The address of a view: `#/journal/e_abc?type=note`. The key of the owner can also come in the hash, one time.
export const VIEWS = ["home", "graph", "knowledge", "journal", "search", "review", "sessions", "health", "agents", "settings", "workspaces"] as const;
export type View = (typeof VIEWS)[number];
export interface Route {
  view: View;
  id: string | null;
  params: Record<string, string>;
}

const decode = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};
export function parseRoute(hash: string): Route {
  const [path = "", query = ""] = hash.replace(/^#?\/?/, "").split("?", 2);
  const [view = "", ...rest] = path.split("/");
  const known = (VIEWS as readonly string[]).includes(view);
  const id = known ? decode(rest.join("/")) || null : null;
  return { view: known ? (view as View) : "home", id, params: Object.fromEntries(new URLSearchParams(query)) };
}
export function formatRoute(r: { view: View; id?: string | null; params?: Record<string, string | null | undefined> }): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(r.params ?? {})) if (v) q.set(k, v);
  const s = q.toString();
  return `#/${r.view}${r.id ? `/${encodeURIComponent(r.id)}` : ""}${s && `?${s}`}`;
}
/** `#key=mm_…` → the key. `null` for all other hashes. */
export function keyInHash(hash: string): string | null {
  const m = /^#key=([^&]+)/.exec(hash);
  return m ? decode(m[1]!).trim() || null : null;
}
