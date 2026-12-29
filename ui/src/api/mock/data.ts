import type { Activity, Change, Entry, EntryType, Evidence, GraphEdge, Key, LinkKind, PageStatus, Role, Side, Workspace } from "../types";
import { decayOf, HALF_LIFE, lifetimeOf } from "../../lib/clock";
import { wikiLinks } from "../../lib/links";
import { DAY, HOUR, MINUTE, toDateInput } from "../../lib/time";
import { CORRECTIONS, ENTRIES, LINKS, PAGES, TASKS, WORKSPACES } from "./content";

export type StoredEntry = Omit<Entry, "age_days" | "decay" | "usefulness" | "expires_on" | "expired" | "superseded" | "in_force" | "cited" | "candidate" | "waiting"> & {
  history: { revision: number; title: string; content: string; author: string; at: number }[];
  sessions_used: number;
  days_used: string[];
};
export interface StoredPage {
  id: string;
  workspace: string;
  address: string;
  type: string;
  title: string;
  body: string;
  status: PageStatus;
  revision: number;
  protected: boolean;
  pinned: boolean;
  verified_by: string | null;
  verified_at: number | null;
  superseded_by: string | null;
  author: string;
  author_kind: "person" | "agent";
  created_at: number;
  updated_at: number;
  for: number;
  against: number;
  used_count: number;
  misleading_count: number;
  corrected_count: number;
  sources: { kind: "entry" | "url"; ref: string; entry_revision: number | null }[];
  history: (Side & { revision: number; type: string; author: string; author_kind: "person" | "agent"; change: string | null; at: number })[];
}
export interface StoredLink {
  workspace: string;
  from: string;
  to: string;
  kind: LinkKind;
}
export interface StoredSession {
  id: string;
  workspace: string;
  agent: string;
  task: string | null;
  purpose: "work" | "maintenance";
  opened_at: number;
  closed_at: number | null;
  summary: string | null;
}
export interface Db {
  workspaces: Pick<Workspace, "name" | "purpose" | "lifetimes" | "created_at">[];
  entries: StoredEntry[];
  pages: StoredPage[];
  links: StoredLink[];
  changes: (Change & { diffs: { address: string; before: Side | null; after: Side | null }[] })[];
  sessions: StoredSession[];
  evidence: Evidence[];
  activity: Activity[];
  keys: Key[];
}

/** A fixed row of numbers, so that each start shows the same memory. */
export function random(seed: number) {
  let s = seed;
  const next = () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (n: number) => Math.floor(next() * n),
    pick: <T,>(l: readonly T[]) => l[Math.floor(next() * l.length)]!,
    chance: (p: number) => next() < p,
  };
}
export type Random = ReturnType<typeof random>;
const ABC = "0123456789abcdefghijklmnopqrstuvwxyz";
export const newId = (r: Random, prefix: string) => prefix + Array.from({ length: 10 }, () => ABC[r.int(36)]).join("");
const AGENTS = ["claude-code", "codex", "claude-code", "cursor", "night-shift"];
const PERSON = "ana";

export const emptyDb = (now: number): Db => ({
  workspaces: [{ name: "shared", purpose: "", lifetimes: {}, created_at: now }],
  entries: [], pages: [], links: [], changes: [], sessions: [], evidence: [], activity: [], keys: [],
});

export function makeEntry(r: Random, p: { workspace: string; type: EntryType; title: string; content: string; at: number; author?: string; person?: boolean }): StoredEntry {
  return {
    id: newId(r, "e_"), workspace: p.workspace, type: p.type, topic: null, title: p.title, content: p.content,
    author: p.author ?? (p.person ? PERSON : r.pick(AGENTS)), author_kind: p.person ? "person" : "agent", session: null, revision: 1,
    created_at: p.at, updated_at: p.at, fresh_from: p.at, expires_at: null, pinned: false, verified_by: null, verified_at: null,
    superseded_by: null, about: null, repeats: 0, for: 1, against: 1, used_count: 0, misleading_count: 0, corrected_count: 0, history: [], sessions_used: 0, days_used: [],
  };
}

export function makeDb(now: number): Db {
  const r = random(42);
  const db = emptyDb(now);
  db.workspaces = WORKSPACES.map((w, i) => ({ ...w, created_at: now - (160 - i * 22) * DAY }));

  for (const p of PAGES) {
    const person = r.chance(0.2);
    const revision = 1 + r.int(4);
    const updated = now - p.age * DAY - r.int(20) * HOUR;
    const page: StoredPage = {
      id: newId(r, "p_"), workspace: p.ws, address: p.address, type: p.type, title: p.title, body: p.body, status: p.status ?? "stable", revision,
      protected: !!p.protected, pinned: !!p.pinned, verified_by: p.verified ? PERSON : null, verified_at: p.verified ? updated + 3 * HOUR : null, superseded_by: null,
      author: person ? PERSON : r.pick(AGENTS), author_kind: person ? "person" : "agent", created_at: updated - revision * 9 * DAY, updated_at: updated,
      for: 1 + r.int(16) / 2, against: 1 + r.int(4) / 4, used_count: 0, misleading_count: 0, corrected_count: 0, sources: [], history: [],
    };
    page.used_count = Math.round((page.for - 1) * 2);
    const paragraphs = p.body.trimEnd().split("\n\n");
    for (let v = 1; v <= revision; v++) {
      // Older revisions had less text.
      const body = v === revision ? p.body : `${paragraphs.slice(0, Math.max(1, Math.ceil((paragraphs.length * v) / revision))).join("\n\n").replace("must", "should")}\n`;
      page.history.push({ revision: v, title: p.title, type: p.type, status: v === 1 && revision > 1 ? "draft" : page.status, body, author: v === revision ? page.author : r.pick(AGENTS), author_kind: v === revision ? page.author_kind : "agent", change: null, at: updated - (revision - v) * 9 * DAY });
    }
    db.pages.push(page);
  }
  const old = db.pages.find((p) => p.address === "http/versioning")!;
  old.superseded_by = db.pages.find((p) => p.address === "http/errors")!.id;
  for (const p of db.pages) for (const l of wikiLinks(p.body)) if (!db.links.some((x) => x.workspace === p.workspace && x.from === p.address && x.to === l.address)) db.links.push({ workspace: p.workspace, from: p.address, to: l.address, kind: "mentions" });
  for (const [workspace, from, to, kind] of LINKS) db.links.push({ workspace, from, to, kind });
  db.links.push({ workspace: "atlas-api", from: "http/pagination", to: "http/rate-limits", kind: "contradicts" });

  // Fresh things are more frequent than old ones, as in a memory that is in use.
  const age = (type: EntryType) => {
    const reach = HALF_LIFE[type] === null ? 95 : { step: 13, attempt: 50, summary: 40, note: 46, lesson: 74 }[type as "step"];
    return now - (r.next() ** 1.7 * reach * DAY + r.int(50) * MINUTE);
  };
  const TIMES: Partial<Record<EntryType, number>> = { note: 3, step: 4, attempt: 3, lesson: 2 };
  const where: Record<string, string[]> = { "atlas-api": ["billing", "search", "export", "webhooks", "reports"], "harbor-infra": ["node-1", "node-2", "the NAS", "the tunnel"], "lumen-web": ["the invoice view", "the chart view", "settings", "the editor"], shared: ["all projects"] };
  for (const [workspace, types] of Object.entries(ENTRIES))
    for (const [type, texts] of Object.entries(types) as [EntryType, [string, string][]][])
      for (let n = 0; n < (TIMES[type] ?? 1); n++)
        for (const [title, content] of texts) {
          const place = where[workspace]![(n + title.length) % where[workspace]!.length]!;
          const e = makeEntry(r, { workspace, type, title: n ? `${title} (${place})` : title, content: n ? `${content}\n\nSeen again in ${place}.` : content, at: age(type), person: type === "preference" || (type === "decision" && r.chance(0.4)) });
          e.created_at -= r.int(12) * DAY;
          if (type === "fact" || type === "decision" || r.chance(0.2)) e.topic = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").split("-").slice(0, 3).join("-");
          if (r.chance(0.18)) {
            e.history.push({ revision: 1, title, content: content.split(". ")[0]! + ".", author: e.author, at: e.created_at });
            e.revision = 2;
          }
          if (r.chance(0.1)) e.repeats = 1 + r.int(3);
          db.entries.push(e);
        }
  const entry = (title: string) => db.entries.find((e) => e.title === title)!;
  const page = (address: string) => db.pages.find((p) => p.address === address)!;

  for (const c of CORRECTIONS) {
    const e = makeEntry(r, { workspace: c.ws, type: "correction", title: c.title, content: c.content, at: now - (1 + r.int(40)) * DAY, person: true });
    const about = c.about.address ? page(c.about.address) : c.about.title ? entry(c.about.title) : null;
    if (about) {
      e.about = about.id;
      about.corrected_count++;
      about.against++;
      db.evidence.push({ item: about.id, session: null, fact: "corrected", weight: 1, day: toDateInput(e.created_at) });
    }
    db.entries.push(e);
  }

  // Sessions: the days get their activity from them.
  const say = (at: number, s: StoredSession, action: Activity["action"], items: string[], text: string | null = null) =>
    db.activity.push({ id: 0, at, actor: s.agent, actor_kind: "agent", workspace: s.workspace, session: s.id, action, items, text });
  for (let i = 0; i < 64; i++) {
    const workspace = r.pick(["atlas-api", "atlas-api", "harbor-infra", "lumen-web", "lumen-web", "atlas-api", "shared"]);
    const start = i < 2 ? now - (8 + i * 21) * MINUTE : now - r.next() ** 1.3 * 30 * DAY - 2 * HOUR;
    const upkeep = i > 2 && r.chance(0.14);
    const s: StoredSession = { id: newId(r, "s_"), workspace, agent: upkeep ? "night-shift" : r.pick(AGENTS), task: upkeep ? null : r.pick(TASKS[workspace]!), purpose: upkeep ? "maintenance" : "work", opened_at: start, closed_at: null, summary: null };
    db.sessions.push(s);
    const own = db.entries.filter((e) => e.workspace === workspace && e.type !== "correction");
    const pages = db.pages.filter((p) => p.workspace === workspace && p.status !== "deprecated");
    const some = <T extends { id: string }>(l: T[], n: number) => [...new Set(Array.from({ length: n }, () => r.pick(l).id))];
    let at = start;
    const later = (m: number) => (at += (1 + r.int(m)) * MINUTE);
    say(at, s, "open", [], s.task);
    say(at + 900, s, "context", [...some(pages, 3), ...some(own, 4)]);
    const shown = some(pages, 2).concat(some(own, 4));
    say(later(i < 2 ? 1 : 6), s, "search", shown, s.task ? s.task.toLowerCase().split(" ").slice(-3).join(" ") : "waiting");
    say(later(i < 2 ? 1 : 4), s, "read", shown.slice(0, 2));
    for (let n = 1 + r.int(i < 2 ? 2 : 4); n--; ) {
      const e = r.pick(own);
      e.session = s.id;
      e.author = s.agent;
      say(later(i < 2 ? 1 : 25), s, r.chance(0.8) ? "save" : "revise", [e.id], null);
    }
    if (i < 2) continue;
    s.closed_at = later(20);
    s.summary = upkeep ? "Joined two entries that were almost equal, and linked three pages." : `${s.task}: done. The tests pass, and the reason is in the journal.`;
    const day = toDateInput(s.closed_at);
    const used = shown.filter(() => r.chance(0.55));
    for (const item of upkeep ? [] : shown) {
      const x = db.entries.find((e) => e.id === item) ?? db.pages.find((p) => p.id === item)!;
      const fact = used.includes(item) ? "used" : r.chance(0.09) ? "misleading" : "unused";
      db.evidence.push({ item, session: s.id, fact, weight: { used: 0.5, unused: 0.25, misleading: 1 }[fact], day });
      if (fact === "used") {
        x.for += 0.5;
        x.used_count++;
        if ("sessions_used" in x) {
          x.sessions_used++;
          x.days_used = [...new Set([...x.days_used, day])];
          x.fresh_from = Math.max(x.fresh_from, s.closed_at);
        }
      } else {
        x.against += fact === "unused" ? 0.25 : 1;
        if (fact === "misleading") x.misleading_count++;
      }
    }
    if (!upkeep) {
      const sum = makeEntry(r, { workspace, type: "summary", title: s.task!, content: s.summary, at: s.closed_at, author: s.agent });
      sum.session = s.id;
      db.entries.push(sum);
    }
    say(s.closed_at, s, "close", used, s.summary);
  }

  // Sources: each page cites entries that are near to it.
  const cite = (p: StoredPage, e: StoredEntry, revision = e.revision) => {
    if (!p.sources.some((s) => s.ref === e.id)) p.sources.push({ kind: "entry", ref: e.id, entry_revision: revision });
  };
  const KNOWN: [string, string[]][] = [
    ["database/connection-pool", ["Use 17 connections for each replica", "A pool of 100 is slower than a pool of 17", "`max_connections` of the database is 100", "The proxy closes idle connections after 15 minutes"]],
    ["database/migrations", ["Set `lock_timeout` before each `ALTER TABLE`", "Tried to fill the new column in one statement"]],
    ["database/transactions", ["Do not call the storage service in a transaction", "Only one crate can open a transaction", "Tried `SERIALIZABLE` for all transactions"]],
    ["http/errors", ["Errors always have a code and a hint", "All projects use the same error format"]],
    ["http/pagination", ["Cursors, not offsets, for all lists"]],
    ["decisions/no-redis", ["The API has no Redis for now"]],
    ["incidents/pool-exhaustion", ["Do not call the storage service in a transaction", "Moved the storage call before the transaction"]],
    ["build/ci", ["The linker was the slow part of CI", "Tried to split the tests into 6 parts"]],
    ["backups/restore", ["Restore beside the data, never on top of it", "Check the size of a backup, not only its exit code"]],
    ["backups/schedule", ["The NAS runs its own jobs at 03:00", "Moved the full backup to 03:10"]],
    ["dns/split-horizon", ["Phones with private DNS see the outside address", "The proxy is at 10.0.0.2"]],
    ["proxy/certificates", ["One wildcard certificate for all services", "Tried to renew the certificate with the HTTP challenge", "The DNS token ends after one year"]],
    ["secrets/rotation", ["Restart the proxy after a new token", "Tried to restart the proxy without a pause"]],
    ["state/stores", ["`hasOwnProperty` on a store is not tracked", "The server is the truth, the store is a copy"]],
    ["rendering/lists", ["Fixed heights make long lists simple", "Tried `content-visibility` for the table", "Read all sizes first, then write all styles"]],
    ["design/colour", ["Fixed order of the colours"]],
    ["testing/end-to-end", ["Never wait for a time in a browser test", "High contrast mode removes shadows"]],
    ["writing/style", ["Answer in short sentences", "Use British spelling in the text of the app"]],
  ];
  for (const [address, titles] of KNOWN) for (const t of titles) cite(page(address), entry(t));
  page("http/rate-limits").sources.push({ kind: "url", ref: "https://www.rfc-editor.org/rfc/rfc9110", entry_revision: null });
  const changed = entry("The DNS token ends after one year");
  changed.revision = 3;
  changed.history = [
    { revision: 1, title: changed.title, content: "The next end is in January.", author: "codex", at: now - 70 * DAY },
    { revision: 2, title: changed.title, content: "The next end is on 3 February.", author: "codex", at: now - 50 * DAY },
  ];
  page("proxy/certificates").sources.find((s) => s.ref === changed.id)!.entry_revision = 2;

  const replace = (a: string, b: string) => (entry(a).superseded_by = entry(b).id);
  replace("Changed `acquire_timeout` from 30 s to 3 s", "Use 17 connections for each replica");
  replace("The alert for the disk fires at 90%", "The disk of the second server is at 71%");
  replace("Tried `jemalloc`", "The export needs 1.2 GB for the largest customer");
  for (const t of ["Retry only what is safe to repeat", "Old images fill the disk in about 6 weeks", "Test the empty table"]) {
    const e = entry(t);
    Object.assign(e, { sessions_used: 4, days_used: [toDateInput(now - 9 * DAY), toDateInput(now - 2 * DAY)], used_count: 5, for: 3.5, against: 1, fresh_from: now - (2 + t.length / 9) * DAY });
  }
  entry("The ledger table has 41 M rows").pinned = true;
  Object.assign(entry("Ask before you delete data"), { pinned: true, verified_by: PERSON, verified_at: now - 12 * DAY });
  Object.assign(entry("The offsite is in the second week of March"), { expires_at: now + 78 * DAY });
  Object.assign(entry("The staging database is a copy from each Monday"), { verified_by: PERSON, verified_at: now - 5 * DAY });

  // Changes.
  const side = (p: StoredPage, body = p.body): Side => ({ title: p.title, body, status: p.status });
  const change = (c: Partial<Change> & Pick<Change, "workspace" | "note" | "operations" | "state">, diffs: Db["changes"][number]["diffs"], hours: number) => {
    const id = newId(r, "c_");
    const session = db.sessions.find((s) => s.workspace === c.workspace && s.closed_at);
    db.changes.push({ id, author: "claude-code", author_kind: "agent", session: session?.id ?? null, created_at: now - hours * HOUR, held_because: [], fingerprint: Array.from({ length: 64 }, () => "0123456789abcdef"[r.int(16)]).join(""), decided_by: null, decided_at: null, comment: null, erased: false, ...c, diffs });
    return id;
  };
  const pool = page("database/connection-pool");
  change(
    { workspace: "atlas-api", note: "Raise the pool for the new machines with 16 cores", state: "held", held_because: ["protected"], operations: [{ op: "update_page", address: pool.address, base_revision: pool.revision, body: "", add_sources: [entry("The health check opens a connection each second").id] }] },
    [{ address: pool.address, before: side(pool), after: side(pool, pool.body.replace("With 4 replicas on 8 cores, that is 17 connections each and 68 in total.", "With 2 replicas on 16 cores, that is 33 connections each and 66 in total.").replace("| `max_connections` (pool) | 17 |", "| `max_connections` (pool) | 33 |").replace("- [ ] The dashboard shows", "- [x] The dashboard shows")) }],
    3,
  );
  const limits = page("http/rate-limits");
  change(
    { workspace: "atlas-api", author: "codex", note: "Describe the bucket with the numbers of the load test", state: "held", held_because: ["correction"], operations: [{ op: "update_page", address: limits.address, base_revision: limits.revision, body: "" }] },
    [{ address: limits.address, before: side(limits), after: side(limits, limits.body.replace("a bucket of 600 requests, and it fills with 10 for each second", "a bucket of 1000 requests, and it fills with 20 for each second")) }],
    9,
  );
  const slower = entry("A pool of 100 is slower than a pool of 17");
  const seventeen = entry("Use 17 connections for each replica");
  Object.assign(slower, { verified_by: PERSON, verified_at: now - 20 * DAY });
  const textOf = (e: StoredEntry): Side => ({ title: e.title, body: e.content, status: "stable" });
  change(
    { workspace: "atlas-api", author: "codex", note: "The decision has the same measurement", state: "held", held_because: ["verified"], operations: [{ op: "supersede", entry: slower.id, by: seventeen.id }] },
    [{ address: slower.id, before: textOf(slower), after: textOf(seventeen) }],
    30,
  );
  const cert = page("proxy/certificates");
  change(
    { workspace: "harbor-infra", author: "night-shift", note: "Retire the page: the secrets guide says the same", state: "held", held_because: ["verified"], operations: [{ op: "retire_page", address: cert.address, base_revision: cert.revision, replaced_by: "secrets/rotation" }] },
    [{ address: cert.address, before: side(cert), after: { ...side(cert), status: "deprecated" } }],
    26,
  );
  const ci = page("build/ci");
  change({ workspace: "atlas-api", note: "Write down why CI is fast now", state: "applied", operations: [{ op: "create_page", address: ci.address, type: "guide", title: ci.title, body: ci.body, sources: ci.sources.map((s) => s.ref) }, { op: "link", from: ci.address, to: "database/migrations", kind: "depends_on" }] }, [{ address: ci.address, before: null, after: side(ci) }], 124);
  for (const [address, note, hours] of [["state/stores", "Add the rule about `hasOwnProperty`", 160], ["rendering/lists", "Compile four entries about long lists", 330], ["backups/schedule", "The full backup moved to 03:10", 300], ["testing/end-to-end", "Collect the rules for browser tests", 240], ["secrets/rotation", "First version from three attempts", 98]] as const) {
    const p = page(address);
    const parts = p.body.trimEnd().split("\n\n");
    const c = change({ workspace: p.workspace, author: r.pick(AGENTS), note, state: "applied", operations: [{ op: "update_page", address, base_revision: Math.max(1, p.revision - 1), body: p.body, add_sources: p.sources.map((s) => s.ref).slice(0, 2) }] }, [{ address, before: side(p, `${parts.slice(0, -1).join("\n\n")}\n`), after: side(p) }], hours);
    p.history.at(-1)!.change = c;
  }
  const errs = page("http/errors");
  change({ workspace: "atlas-api", author: "cursor", note: "Clients can read the message", state: "undone", decided_by: PERSON, decided_at: now - 9 * DAY, comment: "The message can change. Clients must read the code only.", operations: [{ op: "update_page", address: errs.address, base_revision: errs.revision, body: "" }] }, [{ address: errs.address, before: side(errs), after: side(errs, errs.body.replace("A client must use the code. The message is for people and can change.", "A client can use the code or the message.")) }], 220);
  const redis = page("decisions/no-redis");
  change({ workspace: "atlas-api", author: "codex", note: "Plan Redis for the limits", state: "rejected", held_because: ["verified"], decided_by: PERSON, decided_at: now - 14 * DAY, comment: "We have 4 replicas. The limit to look again is 8.", operations: [{ op: "update_page", address: redis.address, base_revision: redis.revision, body: "" }] }, [{ address: redis.address, before: side(redis), after: side(redis, redis.body.replace("the API has no Redis", "the API gets Redis in January")) }], 350);
  db.changes.push({ id: newId(r, "c_"), workspace: "lumen-web", author: "night-shift", author_kind: "agent", session: null, note: "Take three finished steps out of the queue", created_at: now - 50 * HOUR, state: "applied", held_because: [], operations: [{ op: "skip", entries: ["Tried WebGL for the small charts", "Tried `content-visibility` for the table", "The date picker does not work with a screen reader"].map((t) => entry(t).id), reason: "Already in the page about charts" }, { op: "link", from: "testing/end-to-end", to: "design/colour", kind: "related" }], fingerprint: "0".repeat(64), decided_by: null, decided_at: null, comment: null, erased: false, diffs: [] });
  // Its page had a password in it, and a person deleted that page for ever.
  const erased = random(11);
  db.changes.push({ id: newId(erased, "c_"), workspace: "harbor-infra", author: "codex", author_kind: "agent", session: null, note: "Write down how to reach the second server", created_at: now - 74 * HOUR, state: "applied", held_because: [], operations: [], fingerprint: "1".repeat(64), decided_by: null, decided_at: null, comment: null, erased: true, diffs: [] });
  db.changes.sort((a, b) => b.created_at - a.created_at);

  for (const c of db.changes) db.activity.push({ id: 0, at: c.created_at, actor: c.author, actor_kind: "agent", workspace: c.workspace, session: c.session, action: c.state === "held" ? "hold" : "change", items: c.diffs.flatMap((d) => db.pages.find((p) => p.workspace === c.workspace && p.address === d.address)?.id ?? []), text: c.note });
  db.activity.push({ id: 0, at: now - 5 * DAY, actor: PERSON, actor_kind: "person", workspace: "atlas-api", session: null, action: "mark", items: [entry("The staging database is a copy from each Monday").id], text: "verified" });
  for (const id of [newId(erased, "p_"), newId(erased, "e_")]) db.activity.push({ id: 0, at: now - 70 * HOUR, actor: PERSON, actor_kind: "person", workspace: "harbor-infra", session: null, action: "delete", items: [id], text: null });
  // One source of a page is gone, and a person corrected one source of another page.
  page("secrets/rotation").sources.push({ kind: "entry", ref: db.activity.at(-1)!.items[0]!, entry_revision: 1 });
  const late = makeEntry(erased, { workspace: "harbor-infra", type: "correction", title: "The NAS starts its own jobs at 04:00", content: "It was 03:00 until the update of December. The full backup can stay at 03:10, but it must end before 04:00.", at: now - 20 * HOUR, person: true });
  const nas = entry("The NAS runs its own jobs at 03:00");
  late.about = nas.id;
  nas.corrected_count++;
  nas.against++;
  db.entries.push(late);
  db.evidence.push({ item: nas.id, session: null, fact: "corrected", weight: 1, day: toDateInput(late.created_at) });
  db.activity.sort((a, b) => a.at - b.at).forEach((a, i) => (a.id = i + 1));

  const key = (name: string, kind: "agent" | "person", role: Role, workspaces: string[] | null, days: number, used: number | null) =>
    db.keys.push({ id: newId(r, "k_"), name, kind, role, workspaces, created_at: now - days * DAY, last_used_at: used === null ? null : now - used });
  key("claude-code on the laptop", "agent", "curator", null, 120, 8 * MINUTE);
  key("codex", "agent", "contributor", ["atlas-api", "harbor-infra"], 74, 5 * HOUR);
  key("night-shift", "agent", "curator", null, 60, 11 * HOUR);
  key("phone of Ana", "person", "curator", null, 31, 2 * DAY);
  key("status page", "agent", "reader", ["harbor-infra"], 12, null);
  return db;
}

/** About 5000 nodes, to see that nothing is slow. */
export function makeLargeDb(now: number): Db {
  const r = random(7);
  const db = makeDb(now);
  const areas = ["core", "network", "storage", "ui", "security", "billing", "search", "deploy", "metrics", "docs"];
  const things = ["cache", "queue", "index", "parser", "router", "worker", "schema", "budget", "limit", "retry", "token", "layout", "cursor", "backup", "lease"];
  const verbs = ["Limits of", "Order of", "How to change", "Failures of", "Size of", "Tests for", "Clock of", "Owner of"];
  const names = ["atlas-api", "harbor-infra", "lumen-web", "shared", "orbit-cli", "quarry-etl", "fable-mobile"];
  const purposes = ["The command line of Orbit.", "Imports and reports of Quarry.", "The phone app of Fable."];
  names.slice(4).forEach((name, i) => db.workspaces.push({ name, purpose: purposes[i]!, lifetimes: {}, created_at: now - 90 * DAY }));
  const made: StoredPage[] = [];
  for (let i = 0; i < 700; i++) {
    const workspace = r.pick(names);
    const area = r.pick(areas);
    const thing = r.pick(things);
    const at = now - r.next() ** 1.5 * 120 * DAY;
    const title = `${r.pick(verbs)} the ${area} ${thing}`;
    const mates = made.filter((p) => p.workspace === workspace && p.address.startsWith(area));
    const targets = Array.from({ length: r.int(4) }, () => (mates.length && r.chance(0.8) ? r.pick(mates) : made.length ? r.pick(made) : null)).filter((p) => p?.workspace === workspace) as StoredPage[];
    const p: StoredPage = {
      id: newId(r, "p_"), workspace, address: `${area}/${thing}-${i}`, type: r.pick(["concept", "guide", "reference", "decision"]), title, body: `${title}.\n\n${targets.map((t) => `See [[${t.address}]].`).join("\n")}\n`, status: r.chance(0.1) ? "draft" : "stable", revision: 1,
      protected: r.chance(0.05), pinned: false, verified_by: null, verified_at: null, superseded_by: null, author: r.pick(AGENTS), author_kind: "agent", created_at: at, updated_at: at, for: 1 + r.int(10) / 2, against: 1, used_count: r.int(8), misleading_count: 0, corrected_count: 0, sources: [], history: [],
    };
    p.history.push({ revision: 1, title, type: p.type, status: p.status, body: p.body, author: p.author, author_kind: "agent", change: null, at });
    for (const t of targets) db.links.push({ workspace, from: p.address, to: t.address, kind: "mentions" });
    made.push(p);
  }
  db.pages.push(...made);
  const types: [EntryType, number][] = [["step", 12], ["note", 60], ["attempt", 25], ["lesson", 90], ["fact", 140], ["decision", 140], ["summary", 45], ["preference", 140]];
  while (db.pages.length + db.entries.length < 5000) {
    const [type, reach] = r.pick([...types, types[0]!, types[1]!, types[1]!, types[3]!]);
    const workspace = r.pick(names);
    const e = makeEntry(r, { workspace, type, title: `The ${r.pick(areas)} ${r.pick(things)} ${r.pick(["needs a limit", "was slow", "has no test", "changed", "is stable now", "failed at night"])}`, content: "Invented text for a large memory.", at: now - r.next() ** 1.4 * reach * DAY });
    if (r.chance(0.35)) {
      const own = made[r.int(made.length)]!;
      if (own.workspace === workspace) own.sources.push({ kind: "entry", ref: e.id, entry_revision: 1 });
    }
    e.used_count = r.int(4);
    e.for = 1 + e.used_count / 2;
    db.entries.push(e);
  }
  return db;
}

/**
 * What a person has after a year with agents: about 120 workspaces, most of them quiet, some with long names. The log
 * has long texts, so that nothing in the interface depends on short ones.
 */
export function makeManyDb(now: number): Db {
  const r = random(19);
  const db = makeDb(now);
  const whose = ["apolo", "borealis", "cobalt", "delta", "ember", "fjord", "gemini", "helios", "iris", "juno", "kestrel", "lyra"];
  const what = ["api", "web", "infra", "mobile", "cli", "etl", "docs", "worker", "reports", "auth"];
  const does = ["The public API", "The web app", "Servers, DNS and backups", "The app for phones", "The command line", "Imports for the night", "The manual for customers", "Jobs in the background", "Reports for the end of the month", "Sign-in and keys"];
  const verbs = ["Limits of", "Order of", "Why we changed", "Failures of", "Size of", "Tests for", "Owner of"];
  const things = ["the queue", "the cache", "the retry", "the schema", "the deploy", "the token", "the index", "the backup", "the parser"];
  const types: EntryType[] = ["decision", "fact", "note", "note", "note", "step", "step", "lesson", "attempt", "summary", "preference"];
  for (const [a, own] of whose.entries())
    for (const [b, part] of what.entries()) {
      const name = a === 3 && b === 1 ? "delta--customer-portal-and-invoice-archive-for-the-north-region" : `${own}-${part}`;
      const quiet = r.next() ** 2 * 200;
      db.workspaces.push({ name, purpose: r.chance(0.15) ? "" : `${does[b]!} of ${own[0]!.toUpperCase()}${own.slice(1)}.${r.chance(0.2) ? " A change on production needs a person, and each release has a list of steps that the agents must follow in the same order." : ""}`, lifetimes: {}, created_at: now - (quiet + 5 + r.int(200)) * DAY });
      // Some are new and empty, some are very large.
      const size = r.chance(0.08) ? 0 : 2 + Math.floor(r.next() ** 4 * 90);
      for (let i = 0; i < size; i++) {
        const e = makeEntry(r, { workspace: name, type: r.pick(types), title: `${r.pick(verbs)} ${r.pick(things)}`, content: "Invented text for a memory with many workspaces.", at: now - (quiet + r.next() * 60) * DAY });
        db.entries.push(e);
      }
      for (let i = 0; i < Math.floor(size / 7); i++) {
        const at = now - (quiet + r.next() * 60) * DAY;
        const title = `${r.pick(verbs)} ${r.pick(things)}`;
        const p: StoredPage = { id: newId(r, "p_"), workspace: name, address: `notes/page-${i + 1}`, type: "guide", title, body: `${title}.\n`, status: "stable", revision: 1, protected: false, pinned: false, verified_by: null, verified_at: null, superseded_by: null, author: r.pick(AGENTS), author_kind: "agent", created_at: at, updated_at: at, for: 1, against: 1, used_count: r.int(4), misleading_count: 0, corrected_count: 0, sources: [], history: [] };
        p.history.push({ revision: 1, title, type: p.type, status: p.status, body: p.body, author: p.author, author_kind: "agent", change: null, at });
        db.pages.push(p);
        if (r.chance(0.12)) db.changes.push({ id: newId(r, "c_"), workspace: name, author: r.pick(AGENTS), author_kind: "agent", session: null, note: `Retire the page about ${r.pick(things)}, because the guide of the project says the same with more numbers and with the reasons`, created_at: at, state: "held", held_because: ["protected"], operations: [{ op: "retire_page", address: p.address, base_revision: 1 }], fingerprint: p.id.repeat(5).slice(0, 64), decided_by: null, decided_at: null, comment: null, erased: false, diffs: [{ address: p.address, before: { title, body: p.body, status: "stable" }, after: { title, body: p.body, status: "deprecated" } }] });
      }
    }
  db.changes.sort((a, b) => b.created_at - a.created_at);
  // The newest events: a long name of an agent, of a workspace and of a search, and a proposal that waits.
  const long = db.workspaces.find((w) => w.name.startsWith("delta--"))!.name;
  const wide = makeEntry(r, { workspace: long, type: "lesson", title: "The import of the invoices from the north region stops without a message when one line has a comma in the name of the customer", content: "Put the name between quotes.", at: now - 3 * MINUTE });
  db.entries.push(wide);
  const held = db.changes.find((c) => c.state === "held")!;
  const page = db.pages.find((p) => p.workspace === "atlas-api")!;
  const log = (minutes: number, actor: string, workspace: string, action: Activity["action"], items: string[], text: string | null) => db.activity.push({ id: 0, at: now - minutes * MINUTE, actor, actor_kind: "agent", workspace, session: null, action, items, text });
  log(1, "claude-code on the build server of the north region", long, "save", [wide.id], wide.title);
  log(2, "codex", long, "search", [wide.id, page.id], "why does the import of the invoices stop without a message after the update of the parser in December");
  log(3, "night-shift", held.workspace, "hold", [], held.note);
  log(4, "claude-code", "atlas-api", "change", [page.id], "Write down the order of the steps for a release on production, with the numbers of the last three load tests");
  db.activity.sort((a, b) => a.at - b.at).forEach((a, i) => (a.id = i + 1));
  return db;
}

// ---- What the engine calculates on read.

export const cites = (db: Db) => new Set(db.pages.filter((p) => p.status !== "deprecated" && !p.superseded_by).flatMap((p) => p.sources.filter((s) => s.kind === "entry").map((s) => s.ref)));
const useful = (x: { for: number; against: number; corrected_count: number; misleading_count: number; used_count: number }) => {
  const v = (2 * x.for) / (x.for + x.against);
  return x.for >= x.against ? Math.min(2, v) : x.corrected_count > 0 || x.misleading_count > x.used_count ? Math.max(0.5, v) : 1;
};
export const usefulness = useful;

export function readEntry(db: Db, e: StoredEntry, now: number, cited = cites(db)): Entry {
  const { history: _, sessions_used, days_used, ...row } = e;
  const age = (now - e.fresh_from) / DAY;
  const usefulness = useful(e);
  const candidate = usefulness >= 1.5 && sessions_used >= 3 && days_used.length >= 2 && !cited.has(e.id) && !e.superseded_by;
  const days = lifetimeOf(e.type, db.workspaces.find((w) => w.name === e.workspace)?.lifetimes);
  const stays = e.pinned || cited.has(e.id) || candidate;
  const expires_on = e.expires_at ?? (stays || days === null ? null : e.fresh_from + days * DAY);
  const expired = expires_on !== null && expires_on < now;
  const superseded = e.superseded_by !== null;
  const in_force = !expired && !superseded;
  return { ...row, age_days: age, decay: decayOf(e.type, e.fresh_from, now), usefulness, expires_on, expired, superseded, in_force, cited: cited.has(e.id), candidate, waiting: in_force && !cited.has(e.id) && !["step", "summary", "correction"].includes(e.type) };
}

/** The corrections of the sources that the page does not know: it does not cite them, and no person verified it after them. */
export function sourceCorrections(db: Db, p: StoredPage, now: number): Entry[] {
  if (p.status === "deprecated" || p.superseded_by) return [];
  const sources = new Set(p.sources.map((s) => s.ref));
  return db.entries
    .filter((e) => e.type === "correction" && e.about !== null && sources.has(e.about) && !p.sources.some((s) => s.ref === e.id && s.entry_revision === e.revision) && !(p.verified_at !== null && p.verified_at >= e.updated_at))
    .map((e) => readEntry(db, e, now))
    .filter((e) => e.in_force);
}

export function graphEdges(db: Db): GraphEdge[] {
  const there = new Set([...db.entries, ...db.pages].map((x) => x.id));
  const ids = new Map(db.pages.map((p) => [`${p.workspace}:${p.address}`, p.id]));
  const out: GraphEdge[] = [];
  for (const l of db.links) {
    const [from, to] = [ids.get(`${l.workspace}:${l.from}`), ids.get(`${l.workspace}:${l.to}`)];
    if (from && to) out.push({ from, to, kind: l.kind });
  }
  for (const p of db.pages) {
    for (const s of p.sources) if (s.kind === "entry") out.push({ from: p.id, to: s.ref, kind: "source" });
    if (p.superseded_by) out.push({ from: p.id, to: p.superseded_by, kind: "superseded" });
  }
  for (const e of db.entries) {
    if (e.superseded_by) out.push({ from: e.id, to: e.superseded_by, kind: "superseded" });
    if (e.about && there.has(e.about)) out.push({ from: e.id, to: e.about, kind: "about" });
  }
  return out;
}
