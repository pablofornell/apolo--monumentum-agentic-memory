// A small server in the page: it answers the requests of the client with the data of `data.ts`.
// It follows the contract, so the interface runs the same code as with the real server.
import type { Fetch } from "../client";
import type { Activity, EntryState, Finding, GraphNode, Health, Hit, Key, Operation, PageLink, Receipt, Side } from "../types";
import { fold } from "../../lib/fuzzy";
import { wikiLinks } from "../../lib/links";
import { excerpt } from "../../lib/markdown-text";
import { DAY, toDateInput } from "../../lib/time";
import { cites, type Db, emptyDb, graphEdges, makeDb, makeEntry, makeLargeDb, makeManyDb, newId, random, readEntry, sourceCorrections, type StoredEntry, type StoredPage, usefulness } from "./data";

class Refuse extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly hint: string, readonly details: unknown = null) {
    super(message);
  }
}
const CONFIDENCE: Record<string, number> = { note: 0.8, attempt: 0.7, summary: 0.7, step: 0.5 };

interface Control {
  db: Db;
  act(a: Partial<Activity> & Pick<Activity, "workspace" | "action">): void;
  /** How long an answer waits on its way, after the server made it. */
  delay?(path: string): number;
  /** The stream of events fails this many times. */
  failEvents?: number;
  /** So many of the next answers are `busy`. */
  busy?: number;
}
export function mockFetch(mode: string): Fetch {
  const start = Date.now();
  const db: Db = mode === "empty" ? emptyDb(start) : mode === "large" ? makeLargeDb(start) : mode === "many" ? makeManyDb(start) : makeDb(start);
  const r = random(start % 100_000);
  const listeners = new Set<(a: Activity) => void>();
  let secretOf = "";
  /** request key → the text and the receipt of the first save. */
  const receipts = new Map<string, { text: string; receipt: Receipt }>();

  const act = (a: Partial<Activity> & Pick<Activity, "workspace" | "action">) => {
    const full: Activity = { id: (db.activity.at(-1)?.id ?? 0) + 1, at: Date.now(), actor: "ana", actor_kind: "person", session: null, items: [], text: null, ...a };
    db.activity.push(full);
    for (const l of listeners) l(full);
  };
  // The checks can change the data behind the interface, tell it or not, and make the answers slow or late: `mock` in the page.
  const control = ((globalThis as { mock?: Partial<Control> }).mock ??= {});
  Object.assign(control, { db, act });
  if (mode === "busy") control.busy = Infinity;
  const findEntry = (id: string) => db.entries.find((e) => e.id === id) ?? no("entry", id);
  const findPage = (id: string) => db.pages.find((p) => p.id === id) ?? no("page", id);
  const pageAt = (workspace: string, address: string) => db.pages.find((p) => p.workspace === workspace && p.address === address);
  const no = (what: string, id: string): never => {
    throw new Refuse(404, "not_found", `There is no ${what} ${id}.`, "Search for it, it can have a new name.");
  };

  const pageRow = (p: StoredPage) => {
    const { body: _b, sources: _s, history: _h, ...row } = p;
    return { ...row, usefulness: usefulness(p), in_force: p.status !== "deprecated" && !p.superseded_by, outdated: sourceCorrections(db, p, Date.now()).length > 0 };
  };
  const correctionsOf = (id: string) => db.entries.filter((e) => e.about === id && e.type === "correction").map((e) => readEntry(db, e, Date.now()));

  function pageDetail(p: StoredPage) {
    const link = (address: string, kind: PageLink["kind"], workspace = p.workspace): PageLink => {
      const to = pageAt(workspace, address);
      return { kind, id: to?.id ?? null, address, title: to?.title ?? null };
    };
    const cited = cites(db);
    const corrections = sourceCorrections(db, p, Date.now());
    return {
      ...pageRow(p),
      body: p.body,
      sources: p.sources.map((s) => {
        if (s.kind === "url") return { ...s, title: null, current_revision: null, state: "ok" };
        const e = db.entries.find((x) => x.id === s.ref);
        const now = e && readEntry(db, e, Date.now(), cited);
        return { ...s, title: e?.title ?? null, current_revision: e?.revision ?? null, state: !e ? "deleted" : corrections.some((c) => c.about === e.id) ? "corrected" : now?.superseded ? "superseded" : now?.expired ? "expired" : s.entry_revision! < e.revision ? "revised" : "ok" };
      }),
      links_out: db.links.filter((l) => l.workspace === p.workspace && l.from === p.address).map((l) => link(l.to, l.kind)),
      links_in: db.links.filter((l) => l.workspace === p.workspace && l.to === p.address).map((l) => link(l.from, l.kind)),
      corrections: correctionsOf(p.id),
      source_corrections: corrections,
      revisions: p.history.map(({ body: _, status: _s, type: _t, ...h }) => h).reverse(),
    };
  }

  /** Checks all first: a change applies as a whole or not at all. */
  function check(workspace: string, operations: Operation[]) {
    for (const o of operations) {
      if ((o.op === "create_page" || o.op === "update_page") && o.type === "correction") throw new Refuse(400, "invalid", "A page cannot have the type `correction`.", "Only a person makes a correction, and it is an entry.");
      if (o.op === "create_page" && pageAt(workspace, o.address)) throw new Refuse(409, "exists", `The address ${o.address} is in use.`, "Update that page, or use a different address.");
      if (o.op === "update_page" || o.op === "retire_page") {
        const p = pageAt(workspace, o.address) ?? no("page", o.address);
        if (p.revision !== o.base_revision) throw new Refuse(409, "stale_revision", `The page has the revision ${p.revision}, not ${o.base_revision}.`, "Read the page again and repeat your change on the new text.", { id: p.id, address: p.address, revision: p.revision, title: p.title, body: p.body });
      }
    }
  }
  function apply(workspace: string, operations: Operation[], change: string): void {
    check(workspace, operations);
    for (const o of operations) {
      const now = Date.now();
      if (o.op === "create_page") {
        const p: StoredPage = {
          id: newId(r, "p_"), workspace, address: o.address, type: o.type, title: o.title, body: o.body, status: o.status ?? "stable", revision: 1, protected: false, pinned: false, verified_by: null, verified_at: null, superseded_by: null,
          author: "ana", author_kind: "person", created_at: now, updated_at: now, for: 1, against: 1, used_count: 0, misleading_count: 0, corrected_count: 0,
          sources: o.sources.map((s) => ({ kind: s.startsWith("e_") ? "entry" : "url", ref: s, entry_revision: s.startsWith("e_") ? findEntry(s).revision : null })), history: [],
        };
        p.history.push({ revision: 1, title: p.title, type: p.type, status: p.status, body: p.body, author: "ana", author_kind: "person", change, at: now });
        db.pages.push(p);
        mention(p);
      } else if (o.op === "update_page") {
        const p = pageAt(workspace, o.address)!;
        write(p, { title: o.title ?? p.title, body: o.body ?? p.body, status: o.status ?? p.status }, change, o.type);
        p.sources = p.sources.filter((s) => !o.remove_sources?.includes(s.ref));
        for (const s of o.add_sources ?? []) {
          p.sources = p.sources.filter((x) => x.ref !== s);
          p.sources.push({ kind: s.startsWith("e_") ? "entry" : "url", ref: s, entry_revision: s.startsWith("e_") ? findEntry(s).revision : null });
        }
      } else if (o.op === "retire_page") {
        const p = pageAt(workspace, o.address)!;
        write(p, { title: p.title, body: p.body, status: "deprecated" }, change);
        p.superseded_by = o.replaced_by ? (pageAt(workspace, o.replaced_by)?.id ?? null) : null;
      } else if (o.op === "link") db.links.push({ workspace, from: o.from, to: o.to, kind: o.kind });
      else if (o.op === "unlink") db.links = db.links.filter((l) => !(l.workspace === workspace && l.from === o.from && l.to === o.to && l.kind === o.kind));
      else if (o.op === "supersede") findEntry(o.entry).superseded_by = o.by;
    }
  }
  function write(p: StoredPage, to: Side, change: string | null, type = p.type) {
    Object.assign(p, to, { type, revision: p.revision + 1, updated_at: Date.now(), author: "ana", author_kind: "person" });
    p.history.push({ revision: p.revision, ...to, type, author: "ana", author_kind: "person", change, at: Date.now() });
    mention(p);
  }
  /** Another agent saves the page, one time. */
  function rival(p: StoredPage) {
    if (p.body.endsWith("(codex)")) return;
    write(p, { title: p.title, body: `${p.body}\n\nA line that another agent added. (codex)`, status: p.status }, null);
    Object.assign(p, { author: "codex", author_kind: "agent" });
  }
  function mention(p: StoredPage) {
    db.links = db.links.filter((l) => !(l.workspace === p.workspace && l.from === p.address && l.kind === "mentions"));
    for (const to of new Set(wikiLinks(p.body).map((l) => l.address))) db.links.push({ workspace: p.workspace, from: p.address, to, kind: "mentions" });
  }
  /** Takes an item and its part of all other things away. */
  function erase(x: StoredEntry | StoredPage) {
    const page = "address" in x ? x : null;
    const touches = (o: Operation) =>
      page
        ? ("address" in o && o.address === page.address) || ("from" in o && (o.from === page.address || o.to === page.address))
        : (o.op === "supersede" && (o.entry === x.id || o.by === x.id)) || (o.op === "skip" && o.entries.includes(x.id));
    for (const c of db.changes.filter((y) => y.workspace === x.workspace)) {
      const operations = c.operations.flatMap((o) => (!touches(o) ? [o] : o.op === "skip" && o.entries.length > 1 ? [{ ...o, entries: o.entries.filter((e) => e !== x.id) }] : []));
      const diffs = c.diffs.filter((d) => d.address !== (page?.address ?? x.id));
      if (operations.length === c.operations.length && diffs.length === c.diffs.length && !c.operations.some(touches)) continue;
      Object.assign(c, { operations, diffs, erased: true, ...(c.state === "held" && { state: "rejected" }) });
    }
    db.evidence = db.evidence.filter((e) => e.item !== x.id);
    for (const a of db.activity) if (a.items.includes(x.id)) a.text = null;
    for (const e of db.entries) {
      // A correction keeps the id in `about`: the pages that cite the entry stay outdated.
      if (e.superseded_by === x.id) x.superseded_by ? (e.superseded_by = x.superseded_by) : Object.assign(e, { superseded_by: null, expires_at: Date.now() });
    }
    db.entries = db.entries.filter((e) => e !== x);
    for (const p of db.pages) if (p.superseded_by === x.id) p.superseded_by = x.superseded_by;
    db.pages = db.pages.filter((p) => p !== x);
    if (page) db.links = db.links.filter((l) => !(l.workspace === page.workspace && (l.from === page.address || (l.to === page.address && l.kind !== "mentions"))));
  }
  const sideOf = (p: StoredPage | undefined): Side | null => (p ? { title: p.title, body: p.body, status: p.status } : null);

  function health(ws?: string): Health {
    const now = Date.now();
    const cited = cites(db);
    const pages = db.pages.filter((p) => (!ws || p.workspace === ws) && p.status !== "deprecated");
    const entries = db.entries.filter((e) => !ws || e.workspace === ws).map((e) => readEntry(db, e, now, cited));
    const row = (e: { id: string; title: string }, detail: string): Finding => ({ ids: [e.id], title: e.title, detail });
    const links = db.links.filter((l) => !ws || l.workspace === ws);
    const seen = new Map<string, string>();
    const duplicates: Finding[] = [];
    for (const e of entries.filter((x) => x.in_force && x.type === "note")) {
      const k = e.workspace + e.title.replace(/ \(.*/, "");
      if (seen.has(k) && duplicates.length < 4) duplicates.push({ ids: [seen.get(k)!, e.id], title: e.title, detail: "Two entries say almost the same." });
      seen.set(k, e.id);
    }
    return {
      duplicates,
      broken_links: links.filter((l) => pageAt(l.workspace, l.from) && !pageAt(l.workspace, l.to)).map((l) => row(pageAt(l.workspace, l.from)!, `It has a link to ${l.to}, but there is no page.`)),
      orphan_pages: pages.filter((p) => !links.some((l) => l.workspace === p.workspace && (l.from === p.address || l.to === p.address))).map((p) => row(p, "No link goes to it, and no link comes from it.")),
      stale_sources: pages.flatMap((p) => pageDetail(p).sources.filter((s) => s.state !== "ok" && s.state !== "expired").map((s): Finding => ({
        ids: s.state === "deleted" ? [p.id] : [p.id, s.ref], title: p.title,
        detail: s.state === "deleted" ? "One of its sources was deleted." : s.state === "corrected" ? `A person corrected "${s.title}".` : `It uses the revision ${s.entry_revision} of "${s.title}". The present one is ${s.current_revision}.`,
      }))),
      contradictions: links.filter((l) => l.kind === "contradicts").flatMap((l) => {
        const [a, b] = [pageAt(l.workspace, l.from), pageAt(l.workspace, l.to)];
        return a && b ? [{ ids: [a.id, b.id], title: a.title, detail: `It says the opposite of "${b.title}".` }] : [];
      }),
      candidates: entries.filter((e) => e.candidate).map((e) => row(e, `Useful in ${e.used_count} sessions. It can become a page.`)),
      waiting: entries.filter((e) => e.waiting).map((e) => row(e, `It waits since ${Math.max(1, Math.round((now - e.created_at) / DAY))} days.`)),
      drafts: pages.filter((p) => p.status === "draft").map((p) => row(p, "It is still a draft.")),
    };
  }

  function search(q: string, ws: string | undefined, hiddenToo: boolean, limit: number) {
    const now = Date.now();
    const cited = cites(db);
    const words = fold(q).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    const inside = (w: string) => !ws || w === ws || w === "shared";
    const hits: Hit[] = [];
    const hidden = { expired: 0, superseded: 0, retired: 0 };
    const mark = (text: string) => {
      const plain = excerpt(text, 2000);
      const at = Math.max(0, Math.min(...words.map((w) => fold(plain).indexOf(w)).filter((i) => i >= 0), plain.length) - 40);
      const cut = (at > 0 ? "… " : "") + plain.slice(at === plain.length - 40 ? 0 : at, at + 180);
      return cut.replace(new RegExp(`(${words.map((w) => w.replace(/[^\p{L}\p{N}]/gu, "")).join("|")})`, "giu"), "\u0002$1\u0003");
    };
    const rank = (title: string, text: string) => {
      const [t, b] = [fold(title), fold(text)];
      const part = words.reduce((n, w) => n + (t.includes(w) ? 1 : b.includes(w) ? 0.6 : 0), 0) / words.length;
      return part;
    };
    if (words.length) {
      for (const p of db.pages) {
        const relevance = inside(p.workspace) ? rank(p.title, `${p.address} ${p.body}`) : 0;
        if (relevance < 0.3) continue;
        const state = pageRow(p).in_force ? "in_force" : "retired";
        if (state === "retired") hidden.retired++;
        const factors = { relevance, decay: 1, confidence: pageRow(p).outdated ? 0.5 : 1.5, usefulness: usefulness(p), pinned: p.pinned ? 1.5 : 1 };
        hits.push({ kind: "page", id: p.id, workspace: p.workspace, type: p.type, address: p.address, title: p.title, snippet: mark(p.body), factors, score: Object.values(factors).reduce((a, b) => a * b), state });
      }
      for (const s of db.entries) {
        const relevance = inside(s.workspace) ? rank(s.title, s.content) : 0;
        if (relevance < 0.3) continue;
        const e = readEntry(db, s, now, cited);
        const state = e.superseded ? "superseded" : e.expired ? "expired" : "in_force";
        if (state !== "in_force") hidden[state]++;
        const factors = { relevance, decay: e.decay, confidence: CONFIDENCE[e.type] ?? 1, usefulness: e.usefulness, pinned: e.pinned ? 1.5 : 1 };
        hits.push({ kind: "entry", id: e.id, workspace: e.workspace, type: e.type, address: null, title: e.title, snippet: mark(e.content), factors, score: Object.values(factors).reduce((a, b) => a * b), state });
      }
    }
    const n = hidden.expired + hidden.superseded + hidden.retired;
    return { hits: hits.filter((h) => hiddenToo || h.state === "in_force").sort((a, b) => b.score - a.score).slice(0, limit), hidden, hint: n && !hiddenToo ? `${n} hidden items also match. Use include_hidden to see them.` : null };
  }

  function overview(ws?: string) {
    const now = Date.now();
    const cited = cites(db);
    const entries = db.entries.filter((e) => !ws || e.workspace === ws).map((e) => readEntry(db, e, now, cited));
    const n = (f: (e: (typeof entries)[number]) => boolean) => entries.filter(f).length;
    const activity = db.activity.filter((a) => !ws || a.workspace === ws);
    const days = Array.from({ length: 30 }, (_, i) => ({ day: toDateInput(now - (29 - i) * DAY), saved: 0, used: 0, shown: 0, changed: 0 }));
    const byDay = new Map(days.map((d) => [d.day, d]));
    for (const e of entries) byDay.get(toDateInput(e.created_at)) && byDay.get(toDateInput(e.created_at))!.saved++;
    for (const a of activity) {
      const d = byDay.get(toDateInput(a.at));
      if (!d) continue;
      if (a.action === "close") d.used += a.items.length;
      else if (["search", "context", "read"].includes(a.action)) d.shown += a.items.length;
      else if (["change", "approve", "undo"].includes(a.action)) d.changed++;
    }
    return {
      counts: {
        entries: entries.length, in_force: n((e) => e.in_force), expired: n((e) => e.expired && !e.superseded), superseded: n((e) => e.superseded), pages: db.pages.filter((p) => (!ws || p.workspace === ws) && p.status !== "deprecated").length,
        corrections: n((e) => e.type === "correction" && e.in_force), waiting: n((e) => e.waiting), held: db.changes.filter((c) => c.state === "held" && (!ws || c.workspace === ws)).length,
        candidates: n((e) => e.candidate), sessions_open: db.sessions.filter((s) => !s.closed_at && (!ws || s.workspace === ws)).length,
      },
      by_type: Object.fromEntries([...new Set(entries.map((e) => e.type))].map((t) => [t, n((e) => e.type === t && e.in_force)])),
      days,
      activity: activity.slice(-30).reverse(),
    };
  }

  function graph(ws?: string) {
    const now = Date.now();
    const cited = cites(db);
    const nodes: GraphNode[] = db.pages.map((p) => ({
      id: p.id, kind: "page", workspace: p.workspace, type: p.type, title: p.title, address: p.address, state: pageRow(p).in_force ? "in_force" : "retired",
      weight: pageRow(p).in_force ? Math.min(1, 0.5 + (usefulness(p) - 1) * 0.5) : 0, fresh_from: p.updated_at, created_at: p.created_at, pinned: p.pinned, protected: p.protected, candidate: false, waiting: false, cited: false, expires_on: null,
    }));
    for (const s of db.entries) {
      const e = readEntry(db, s, now, cited);
      nodes.push({
        id: e.id, kind: "entry", workspace: e.workspace, type: e.type, title: e.title, address: null, state: e.superseded ? "superseded" : e.expired ? "expired" : "in_force",
        weight: !e.in_force ? 0 : Math.min(1, (e.decay * (CONFIDENCE[e.type] ?? 1) * e.usefulness * (e.pinned ? 1.5 : 1)) / 2), fresh_from: e.fresh_from, created_at: e.created_at, pinned: e.pinned, protected: false, candidate: e.candidate, waiting: e.waiting, cited: e.cited, expires_on: e.expires_on,
      });
    }
    const keep = nodes.filter((n) => !ws || n.workspace === ws);
    const ids = new Set(keep.map((n) => n.id));
    return { nodes: keep, edges: graphEdges(db).filter((e) => ids.has(e.from) && ids.has(e.to)) };
  }

  const list = <T>(items: T[], q: URLSearchParams) => {
    const offset = Number(q.get("offset") ?? 0);
    return { items: items.slice(offset, offset + Math.min(500, Number(q.get("limit") ?? 100))), total: items.length };
  };

  function route(method: string, path: string, q: URLSearchParams, body: Record<string, any>): unknown {
    const ws = q.get("workspace") ?? undefined;
    const [what, id, more, n] = path.split("/").filter(Boolean).map(decodeURIComponent);
    const now = Date.now();
    const at = `${method} ${what}${id ? "/:id" : ""}${more ? `/${more}` : ""}`;
    switch (at) {
      case "GET status":
        return { name: "monumentum", version: "0.2.0", actor: { name: "ana", kind: "person", role: mode === "reader" ? "reader" : "curator", workspaces: null }, data_dir: "/home/ana/.local/share/monumentum", mcp_url: "http://127.0.0.1:4748/mcp", stdio_command: "monumentum mcp" };
      case "GET workspaces":
        return list(
          db.workspaces.map((w) => {
            const o = overview(w.name).counts;
            return { ...w, entries: o.entries, pages: o.pages, waiting: o.waiting, held: o.held };
          }),
          q,
        );
      case "POST workspaces": {
        if (db.workspaces.some((w) => w.name === body.name)) throw new Refuse(409, "exists", `The workspace ${body.name} exists.`, "Use a different name.");
        const w = { name: body.name, purpose: body.purpose, lifetimes: {}, created_at: now };
        db.workspaces.push(w);
        return { ...w, entries: 0, pages: 0, waiting: 0, held: 0 };
      }
      case "PATCH workspaces/:id": {
        const w = db.workspaces.find((x) => x.name === id) ?? no("workspace", id!);
        if (body.purpose !== undefined) w.purpose = body.purpose;
        const own: Record<string, number | null> = { ...(w.lifetimes as Record<string, number | null>) };
        for (const [k, v] of Object.entries(body.lifetimes ?? {})) v === "default" ? delete own[k] : (own[k] = v as number | null);
        w.lifetimes = own;
        const o = overview(w.name).counts;
        return { ...w, entries: o.entries, pages: o.pages, waiting: o.waiting, held: o.held };
      }
      case "GET overview":
        return overview(ws);
      case "GET graph":
        return graph(ws);
      case "GET entries": {
        const state = (q.get("state") ?? "in_force") as EntryState;
        const cited = cites(db);
        const ok = { in_force: "in_force", expired: "expired", superseded: "superseded", waiting: "waiting", candidate: "candidate" } as const;
        const rows = db.entries
          .filter((e) => (!ws || e.workspace === ws) && (!q.get("type") || e.type === q.get("type")))
          .map((e) => readEntry(db, e, now, cited))
          .filter((e) => state === "all" || e[ok[state]]);
        const sort = q.get("sort") ?? "recent";
        rows.sort((a, b) => (sort === "useful" ? b.usefulness * b.decay - a.usefulness * a.decay : sort === "expiring" ? (a.expires_on ?? Infinity) - (b.expires_on ?? Infinity) || 0 : b.updated_at - a.updated_at));
        return list(rows, q);
      }
      case "POST entries": {
        const text = JSON.stringify([body.type, body.title, body.content, body.topic]);
        const first = receipts.get(`${body.workspace} ${body.request_key}`);
        if (first) return { ...first.receipt, outcome: "retried", ...(first.text !== text && { note: "The text is different from the first one, so nothing was saved. Save it again with a new request key." }) };
        const e = makeEntry(r, { workspace: body.workspace, type: body.type, title: body.title, content: body.content, at: now, person: true });
        const clean = String(body.content).replace(/(password|token|secret)\s*[=:]\s*\S+/gi, "$1=[redacted]");
        const redacted = clean === body.content ? 0 : 1;
        Object.assign(e, { content: clean, topic: body.topic ?? null, about: body.about ?? null, pinned: !!body.pinned });
        db.entries.push(e);
        const about = db.entries.find((x) => x.id === body.about) ?? db.pages.find((x) => x.id === body.about);
        if (about) (about.corrected_count++, about.against++, db.evidence.push({ item: about.id, session: null, fact: "corrected", weight: 1, day: toDateInput(now) }));
        act({ workspace: e.workspace, action: body.type === "correction" ? "correct" : "save", items: [e.id] });
        const receipt: Receipt = { id: e.id, outcome: "created", revision: 1, redacted, similar: [] };
        if (body.request_key) receipts.set(`${body.workspace} ${body.request_key}`, { text, receipt });
        return receipt;
      }
      case "GET entries/:id": {
        const e = findEntry(id!);
        const cited = db.pages.filter((p) => p.sources.some((s) => s.ref === id));
        return {
          ...readEntry(db, e, now), revisions: [...e.history, { revision: e.revision, title: e.title, content: e.content, author: e.author, at: e.updated_at }].reverse(),
          cited_by: cited.map((p) => ({ id: p.id, address: p.address, title: p.title })), corrections: correctionsOf(e.id), evidence: db.evidence.filter((x) => x.item === id).reverse(),
        };
      }
      case "PATCH entries/:id":
      case "PATCH pages/:id": {
        const x: StoredEntry | StoredPage = what === "pages" ? findPage(id!) : findEntry(id!);
        if (body.pinned !== undefined) x.pinned = body.pinned;
        if (body.verified !== undefined) Object.assign(x, { verified_by: body.verified ? "ana" : null, verified_at: body.verified ? now : null });
        if (body.expires_at !== undefined) (x as StoredEntry).expires_at = body.expires_at;
        if (body.protected !== undefined) (x as StoredPage).protected = body.protected;
        act({ workspace: x.workspace, action: "mark", items: [x.id], text: Object.keys(body)[0] ?? null });
        return what === "pages" ? pageRow(x as StoredPage) : readEntry(db, x as StoredEntry, now);
      }
      case "DELETE entries/:id":
      case "DELETE pages/:id": {
        const x = what === "pages" ? findPage(id!) : findEntry(id!);
        erase(x);
        act({ workspace: x.workspace, action: "delete", items: [x.id] });
        return { ok: true };
      }
      case "DELETE workspaces/:id": {
        if (id === "shared") throw new Refuse(400, "invalid", "The workspace `shared` cannot be deleted.", "Delete its entries and pages one by one.");
        if (!db.workspaces.some((w) => w.name === id)) no("workspace", id!);
        const others = <T extends { workspace: string }>(l: T[]) => l.filter((x) => x.workspace !== id);
        db.workspaces = db.workspaces.filter((w) => w.name !== id);
        db.entries = others(db.entries);
        db.pages = others(db.pages);
        db.links = others(db.links);
        db.changes = others(db.changes);
        db.sessions = others(db.sessions);
        db.activity = others(db.activity);
        act({ workspace: id!, action: "delete" });
        return { ok: true };
      }
      case "GET pages":
        return list(db.pages.filter((p) => (!ws || p.workspace === ws) && (!q.get("status") || p.status === q.get("status"))).map(pageRow), q);
      case "GET pages/:id":
        return pageDetail(findPage(id!));
      case "GET pages/:id/revisions": {
        const h = findPage(id!).history.find((x) => x.revision === Number(n)) ?? no("revision", n!);
        return { ...h, sources: [] };
      }
      case "GET changes":
        return list(db.changes.filter((c) => (!ws || c.workspace === ws) && (!q.get("state") || c.state === q.get("state"))).map(({ diffs: _, ...c }) => c), q);
      case "GET changes/:id":
        return db.changes.find((c) => c.id === id) ?? no("change", id!);
      case "POST changes": {
        const operations = body.operations as Operation[];
        const cid = newId(r, "c_");
        const addresses = [...new Set(operations.flatMap((o) => ("address" in o ? [o.address] : [])))];
        const before = addresses.map((a) => sideOf(pageAt(body.workspace, a)));
        // `?mock=rival`: another agent saves the page just before the first edit of the person arrives.
        const first = operations.find((o) => o.op === "update_page");
        const target = mode === "rival" && first?.op === "update_page" ? pageAt(body.workspace, first.address) : undefined;
        if (target) rival(target);
        apply(body.workspace, operations, cid);
        const diffs = addresses.map((address, i) => ({ address, before: before[i]!, after: sideOf(pageAt(body.workspace, address)) }));
        const c = { id: cid, workspace: body.workspace, author: "ana", author_kind: "person" as const, session: null, note: body.note, created_at: now, state: "applied" as const, held_because: [], operations, fingerprint: cid.repeat(5), decided_by: null, decided_at: null, comment: null, erased: false, diffs };
        db.changes.unshift(c);
        act({ workspace: body.workspace, action: "change", items: addresses.flatMap((a) => pageAt(body.workspace, a)?.id ?? []), text: body.note });
        const { diffs: _, ...row } = c;
        return row;
      }
      case "POST changes/:id/approve":
      case "POST changes/:id/reject":
      case "POST changes/:id/undo": {
        const c = db.changes.find((x) => x.id === id) ?? no("change", id!);
        if (more === "undo" && c.erased) throw new Refuse(409, "wrong_state", "A part of this change was deleted for ever.", "It cannot be undone. Make a new change.");
        if (more === "undo" ? c.state !== "applied" : c.state !== "held") throw new Refuse(409, "wrong_state", `This change is ${c.state}.`, "Read the list again.");
        const pages = c.diffs.flatMap((d) => pageAt(c.workspace, d.address) ?? []);
        if (more === "approve") {
          if (body.fingerprint !== c.fingerprint) throw new Refuse(409, "changed_since", "The change is different now.", "Read it again before you approve it.");
          const first = c.diffs[0] && pageAt(c.workspace, c.diffs[0].address);
          if (mode === "rival" && first) rival(first);
          check(c.workspace, c.operations.filter((o) => o.op !== "create_page"));
          c.diffs.forEach((d) => d.after && pageAt(c.workspace, d.address) && write(pageAt(c.workspace, d.address)!, d.after, c.id));
          for (const o of c.operations) if (o.op === "supersede") findEntry(o.entry).superseded_by = o.by;
        }
        if (more === "undo") {
          const linked = (from: string, to: string, kind: string) => db.links.some((l) => l.workspace === c.workspace && l.from === from && l.to === to && l.kind === kind);
          const differences = [
            ...pages.flatMap((p) => {
              const after = c.diffs.find((d) => d.address === p.address)!.after!;
              return p.body === after.body && p.title === after.title && p.status === after.status ? [] : [{ id: p.id, address: p.address, expected_revision: p.revision - 1, revision: p.revision, title: p.title, body: p.body, change: p.history.at(-1)!.change }];
            }),
            ...c.operations.flatMap((o): object[] => {
              if (o.op === "link" || o.op === "unlink") return linked(o.from, o.to, o.kind) === (o.op === "link") ? [] : [{ id: pageAt(c.workspace, o.from)?.id, link: { to: o.to, kind: o.kind }, now: o.op === "link" ? "removed" : "added again" }];
              if (o.op === "supersede" && findEntry(o.entry).superseded_by !== o.by) return [{ id: o.entry, superseded_by: findEntry(o.entry).superseded_by, expected: o.by }];
              return [];
            }),
          ];
          if (differences.length) throw new Refuse(409, "conflict", "Something changed after this change.", "Look at the differences.", { differences });
          for (const o of c.operations) {
            if (o.op === "link") db.links = db.links.filter((l) => !(l.workspace === c.workspace && l.from === o.from && l.to === o.to && l.kind === o.kind));
            else if (o.op === "unlink") db.links.push({ workspace: c.workspace, from: o.from, to: o.to, kind: o.kind });
            else if (o.op === "supersede") findEntry(o.entry).superseded_by = null;
          }
          c.diffs.forEach((d) => {
            const p = pageAt(c.workspace, d.address);
            if (p) write(p, d.before ?? { ...sideOf(p)!, status: "deprecated" }, c.id);
          });
          if (body.comment) {
            const e = makeEntry(r, { workspace: c.workspace, type: "correction", title: body.comment.slice(0, 70), content: body.comment, at: now, person: true });
            e.about = pages[0]?.id ?? null;
            db.entries.push(e);
          }
        }
        Object.assign(c, { state: { approve: "applied", reject: "rejected", undo: "undone" }[more!], decided_by: "ana", decided_at: now, comment: body.comment || null });
        act({ workspace: c.workspace, action: more as "approve", items: pages.map((p) => p.id), text: c.note });
        const { diffs: _, ...row } = c;
        return row;
      }
      case "GET search":
        return search(q.get("q") ?? "", ws, q.get("include_hidden") === "true", Number(q.get("limit") ?? 100));
      case "GET sessions":
        return list(
          db.sessions.filter((s) => !ws || s.workspace === ws).sort((a, b) => b.opened_at - a.opened_at).map((s) => ({
            ...s, saved: db.activity.filter((a) => a.session === s.id && (a.action === "save" || a.action === "revise")).length,
            used: db.evidence.filter((e) => e.session === s.id && e.fact === "used").length, misleading: db.evidence.filter((e) => e.session === s.id && e.fact === "misleading").length,
          })),
          q,
        );
      case "GET sessions/:id": {
        const s = db.sessions.find((x) => x.id === id) ?? no("session", id!);
        return { ...s, activity: db.activity.filter((a) => a.session === id), evidence: db.evidence.filter((e) => e.session === id) };
      }
      case "GET health":
        return health(ws);
      case "GET activity": {
        const before = Number(q.get("before") ?? Infinity);
        return list(db.activity.filter((a) => a.id < before && (!ws || a.workspace === ws)).reverse(), q);
      }
      case "GET keys":
        return list(db.keys, q);
      case "POST keys": {
        secretOf = `mm_${Array.from({ length: 40 }, () => "0123456789abcdefghijklmnopqrstuvwxyz"[r.int(36)]).join("")}`;
        const k: Key = { id: newId(r, "k_"), name: body.name, kind: body.kind, role: body.role, workspaces: body.workspaces, created_at: now, last_used_at: null };
        db.keys.push(k);
        return { ...k, secret: secretOf };
      }
      case "DELETE keys/:id":
        db.keys = db.keys.filter((k) => k.id !== id);
        return { ok: true };
    }
    throw new Refuse(404, "not_found", `No route ${method} ${path}.`, "Look at the contract.");
  }

  // An agent at work: something happens each few seconds.
  let turn = 0;
  function live() {
    const s = db.sessions.find((x) => !x.closed_at);
    if (!s || !listeners.size) return;
    const own = db.entries.filter((e) => e.workspace === s.workspace);
    const some = (n: number) => Array.from({ length: n }, () => r.pick(own).id);
    const pages = db.pages.filter((p) => p.workspace === s.workspace && p.status !== "deprecated");
    const step = turn++ % 4;
    if (step === 3) {
      const e = makeEntry(r, { workspace: s.workspace, type: r.pick(["note", "step", "lesson"]), title: r.pick(["The retry waits 50 ms at first", "Added a test for the empty list", "The cache was cold after the deploy", "Moved the check before the write"]), content: "Written by an agent a moment ago.", at: Date.now(), author: s.agent });
      e.session = s.id;
      db.entries.push(e);
      act({ workspace: s.workspace, action: "save", items: [e.id], actor: s.agent, actor_kind: "agent", session: s.id });
    } else act({ workspace: s.workspace, action: step === 1 ? "read" : "search", items: [...some(2), r.pick(pages).id], text: step === 1 ? null : r.pick(["pool timeout", "retry", "backup size", "slow list"]), actor: s.agent, actor_kind: "agent", session: s.id });
  }

  return async (url, init = {}) => {
    const u = new URL(url, "http://mock");
    const path = u.pathname.replace(/^.*\/api/, "");
    if (init.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    if (mode === "offline") throw new TypeError("Failed to fetch");
    if (path === "/events") {
      if (control.failEvents && control.failEvents-- > 0) throw new TypeError("Failed to fetch");
      const text = new TextEncoder();
      let beat: ReturnType<typeof setInterval>;
      let timer: ReturnType<typeof setInterval>;
      let listen: (a: Activity) => void;
      const close = () => (clearInterval(timer), clearInterval(beat), listeners.delete(listen));
      return new Response(
        new ReadableStream<Uint8Array>({
          start(c) {
            listen = (a) => c.enqueue(text.encode(`event: activity\ndata: ${JSON.stringify(a)}\n\n`));
            listeners.add(listen);
            beat = setInterval(() => c.enqueue(text.encode(": heartbeat\n\n")), 15_000);
            if (mode !== "still" && mode !== "many") timer = setInterval(live, 4000);
            init.signal?.addEventListener("abort", () => (close(), c.error(new DOMException("Aborted", "AbortError"))));
          },
          cancel: () => void close(),
        }),
      );
    }
    await new Promise((done) => setTimeout(done, 30));
    const json = (status: number, v: unknown) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
    try {
      if (mode === "denied") throw new Refuse(401, "unauthorized", "The key is not correct.", "Use the key from `monumentum serve`.");
      if (mode === "error" && !["/status", "/workspaces"].includes(path)) throw new Refuse(500, "internal", "The database is not readable.", "Look at the log of the server, then try again.");
      if (control.busy && !["/status", "/workspaces"].includes(path)) {
        control.busy--;
        throw new Refuse(503, "busy", "Other processes write to the memory without a pause.", "Nothing was written. Send the same call again.");
      }
      const answer = json(200, route(init.method ?? "GET", path, u.searchParams, init.body ? JSON.parse(String(init.body)) : {}));
      const late = control.delay?.(path + u.search) ?? 0;
      if (late) await new Promise((done) => setTimeout(done, late));
      return answer;
    } catch (e) {
      if (!(e instanceof Refuse)) throw e;
      return json(e.status, { error: { code: e.code, message: e.message, hint: e.hint, details: e.details } });
    }
  };
}
