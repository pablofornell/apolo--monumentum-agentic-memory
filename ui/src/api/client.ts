// The typed client of the HTTP API. It knows no screen and no state.
import type * as T from "./types";

export interface Endpoint {
  /** Without a slash at the end. Empty: the origin of the page. */
  base: string;
  key: string;
}
export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** `offline` and `bad_answer` come from the client. All others come from the server. */
export class ApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly hint: string | null = null,
    readonly status = 0,
    readonly details: unknown = null,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v : null);

/** Makes one error from each possible bad answer: our JSON, the HTML of a proxy, or nothing. */
export function toError(status: number, body: string): ApiError {
  let e: Record<string, unknown> = {};
  try {
    const json = JSON.parse(body) as { error?: Record<string, unknown> } | null;
    if (json && typeof json.error === "object" && json.error) e = json.error;
  } catch {
    // Not from Monumentum. The status is all we know.
  }
  const code = text(e.code) ?? (status === 401 ? "unauthorized" : status === 403 ? "forbidden" : status === 404 ? "not_found" : "bad_answer");
  return new ApiError(code, text(e.message) ?? `The server answered with the status ${status}.`, text(e.hint), status, e.details ?? null);
}

/** Leaves out empty values. */
export function queryString(params: Record<string, string | number | boolean | null | undefined>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") q.set(k, String(v));
  const s = q.toString();
  return s && `?${s}`;
}

export type Client = ReturnType<typeof createClient>;

export function createClient(at: Endpoint, fetcher: Fetch = (u, i) => fetch(u, i)) {
  const headers = { Authorization: `Bearer ${at.key}` };

  async function call<R>(method: string, path: string, body?: unknown): Promise<R> {
    let answer: Response;
    try {
      answer = await fetcher(`${at.base}/api${path}`, {
        method,
        headers: body === undefined ? headers : { ...headers, "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
        cache: "no-store",
      });
    } catch {
      throw new ApiError("offline", "The server does not answer.", "Check that Monumentum is running.");
    }
    const raw = await answer.text().catch(() => "");
    if (!answer.ok) throw toError(answer.status, raw);
    try {
      return JSON.parse(raw) as R;
    } catch {
      throw new ApiError("bad_answer", "This address does not answer as Monumentum.", "Check the address of the server.", answer.status);
    }
  }
  const get = <R>(path: string, params: Parameters<typeof queryString>[0] = {}) => call<R>("GET", path + queryString(params));
  const id = encodeURIComponent;
  /** A whole list. The server gives 500 at a time. */
  async function whole<R>(path: string, params: Parameters<typeof queryString>[0] = {}): Promise<T.List<R>> {
    const items: R[] = [];
    for (;;) {
      const part = await get<T.List<R>>(path, { ...params, limit: 500, offset: items.length });
      items.push(...part.items);
      if (!part.items.length || items.length >= part.total) return { items, total: items.length };
    }
  }

  return {
    at,
    status: () => get<T.Status>("/status"),
    workspaces: () => whole<T.Workspace>("/workspaces"),
    createWorkspace: (name: string, purpose: string) => call<T.Workspace>("POST", "/workspaces", { name, purpose }),
    patchWorkspace: (name: string, patch: { purpose?: string; lifetimes?: Record<string, number | null | "default"> }) =>
      call<T.Workspace>("PATCH", `/workspaces/${id(name)}`, patch),
    deleteWorkspace: (name: string) => call<{ ok: true }>("DELETE", `/workspaces/${id(name)}`),
    overview: (workspace?: string) => get<T.Overview>("/overview", { workspace }),
    graph: (workspace?: string) => get<T.Graph>("/graph", { workspace }),
    entries: (p: { workspace?: string; type?: string; state?: T.EntryState; sort?: T.EntrySort; limit?: number; offset?: number }) =>
      get<T.List<T.Entry>>("/entries", p),
    entry: (e: string) => get<T.EntryDetail>(`/entries/${id(e)}`),
    saveEntry: (e: { workspace: string; type: T.EntryType; title: string; content: string; topic?: string; about?: string; pinned?: boolean; request_key?: string }) =>
      call<T.Receipt>("POST", "/entries", e),
    patchEntry: (e: string, patch: { pinned?: boolean; verified?: boolean; expires_at?: number | null }) => call<T.Entry>("PATCH", `/entries/${id(e)}`, patch),
    deleteEntry: (e: string) => call<{ ok: true }>("DELETE", `/entries/${id(e)}`),
    pages: (p: { workspace?: string; status?: T.PageStatus }) => whole<T.PageRow>("/pages", p),
    page: (p: string) => get<T.PageDetail>(`/pages/${id(p)}`),
    pageRevision: (p: string, n: number) => get<T.PageRevision>(`/pages/${id(p)}/revisions/${n}`),
    patchPage: (p: string, patch: { protected?: boolean; pinned?: boolean; verified?: boolean }) => call<T.PageRow>("PATCH", `/pages/${id(p)}`, patch),
    deletePage: (p: string) => call<{ ok: true }>("DELETE", `/pages/${id(p)}`),
    changes: (p: { workspace?: string; state?: T.ChangeState; limit?: number; offset?: number }) => get<T.List<T.Change>>("/changes", p),
    change: (c: string) => get<T.ChangeDetail>(`/changes/${id(c)}`),
    createChange: (workspace: string, note: string, operations: T.Operation[]) => call<T.Change>("POST", "/changes", { workspace, note, operations }),
    approve: (c: string, fingerprint: string) => call<T.Change>("POST", `/changes/${id(c)}/approve`, { fingerprint }),
    reject: (c: string, comment: string) => call<T.Change>("POST", `/changes/${id(c)}/reject`, { comment }),
    undo: (c: string, comment: string) => call<T.Change>("POST", `/changes/${id(c)}/undo`, { comment }),
    search: (p: { q: string; workspace?: string; include_hidden?: boolean; limit?: number }) => get<T.SearchResult>("/search", p),
    sessions: (p: { workspace?: string; limit?: number; offset?: number }) => get<T.List<T.Session>>("/sessions", p),
    session: (s: string) => get<T.SessionDetail>(`/sessions/${id(s)}`),
    health: (workspace?: string) => get<T.Health>("/health", { workspace }),
    activity: (p: { workspace?: string; before?: number; limit?: number }) => get<T.List<T.Activity>>("/activity", p),
    keys: () => whole<T.Key>("/keys"),
    createKey: (k: { name: string; kind: T.ActorKind; role: T.Role; workspaces: string[] | null }) => call<T.Key & { secret: string }>("POST", "/keys", k),
    removeKey: (k: string) => call<{ ok: true }>("DELETE", `/keys/${id(k)}`),
    /** The open stream of the live events. `follow` in `events.ts` reads it. */
    async events(signal: AbortSignal): Promise<ReadableStream<Uint8Array>> {
      let answer: Response;
      try {
        answer = await fetcher(`${at.base}/api/events`, { headers: { ...headers, Accept: "text/event-stream" }, signal, cache: "no-store" });
      } catch {
        throw new ApiError("offline", "The server does not answer.");
      }
      if (!answer.ok || !answer.body) throw toError(answer.status, await answer.text().catch(() => ""));
      return answer.body;
    },
  };
}
