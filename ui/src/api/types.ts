// The data of docs/CONTRACT.md, and nothing else. Times are milliseconds since the epoch.

export type ActorKind = "person" | "agent";
export type Role = "reader" | "contributor" | "curator";
export interface Actor {
  name: string;
  kind: ActorKind;
  role: Role;
  workspaces: string[] | null;
}

export interface Status {
  name: string;
  version: string;
  actor: Actor;
  data_dir: string;
  mcp_url: string;
  stdio_command: string;
}

export const ENTRY_TYPES = ["decision", "fact", "preference", "correction", "lesson", "note", "attempt", "summary", "step"] as const;
export type EntryType = (typeof ENTRY_TYPES)[number];
export const PAGE_TYPES = ["concept", "guide", "reference", "decision", "project", "incident"] as const;
export type PageStatus = "draft" | "stable" | "deprecated";

export type Lifetimes = Partial<Record<string, number | null>>;
export interface Workspace {
  name: string;
  purpose: string;
  lifetimes: Lifetimes;
  created_at: number;
  /** All entries, also expired and replaced ones. */
  entries: number;
  /** Only pages in force. */
  pages: number;
  waiting: number;
  held: number;
}

export interface Entry {
  id: string;
  workspace: string;
  type: EntryType;
  topic: string | null;
  title: string;
  content: string;
  author: string;
  author_kind: ActorKind;
  session: string | null;
  revision: number;
  created_at: number;
  updated_at: number;
  fresh_from: number;
  expires_at: number | null;
  pinned: boolean;
  verified_by: string | null;
  verified_at: number | null;
  superseded_by: string | null;
  about: string | null;
  repeats: number;
  for: number;
  against: number;
  used_count: number;
  misleading_count: number;
  corrected_count: number;
  // Calculated on read.
  age_days: number;
  decay: number;
  usefulness: number;
  expires_on: number | null;
  expired: boolean;
  superseded: boolean;
  in_force: boolean;
  cited: boolean;
  candidate: boolean;
  waiting: boolean;
}
export type Fact = "used" | "unused" | "misleading" | "corrected" | "undone";
export interface Evidence {
  item: string;
  /** `null`: a person made this fact. */
  session: string | null;
  fact: Fact;
  weight: number;
  day: string;
}
export interface EntryDetail extends Entry {
  revisions: { revision: number; title: string; content: string; author: string; at: number }[];
  cited_by: { id: string; address: string; title: string }[];
  corrections: Entry[];
  evidence: Evidence[];
}
export interface Receipt {
  id: string;
  outcome: "created" | "revised" | "repeated" | "retried";
  revision: number;
  redacted: number;
  similar: { id: string; title: string }[];
  /** More to know, for example that the text was not saved. */
  note?: string;
}

export interface PageRow {
  id: string;
  workspace: string;
  address: string;
  type: string;
  title: string;
  status: PageStatus;
  revision: number;
  protected: boolean;
  pinned: boolean;
  verified_by: string | null;
  verified_at: number | null;
  superseded_by: string | null;
  author: string;
  author_kind: ActorKind;
  created_at: number;
  updated_at: number;
  for: number;
  against: number;
  used_count: number;
  misleading_count: number;
  corrected_count: number;
  usefulness: number;
  in_force: boolean;
  /** A person corrected a source, and the page does not know it. */
  outdated: boolean;
}
export interface PageSource {
  kind: "entry" | "url";
  ref: string;
  title: string | null;
  entry_revision: number | null;
  current_revision: number | null;
  state: "ok" | "revised" | "superseded" | "expired" | "corrected" | "deleted";
}
export const LINK_KINDS = ["mentions", "depends_on", "part_of", "supersedes", "contradicts", "related"] as const;
export type LinkKind = (typeof LINK_KINDS)[number];
export interface PageLink {
  kind: LinkKind;
  id: string | null;
  address: string;
  title: string | null;
}
export interface PageDetail extends PageRow {
  body: string;
  sources: PageSource[];
  links_out: PageLink[];
  links_in: PageLink[];
  corrections: Entry[];
  /** The corrections that make the page outdated. */
  source_corrections: Entry[];
  revisions: { revision: number; title: string; author: string; author_kind: ActorKind; change: string | null; at: number }[];
}
export interface PageRevision {
  revision: number;
  title: string;
  type: string;
  status: PageStatus;
  body: string;
  sources: unknown[];
  author: string;
  at: number;
}

export type Operation =
  | { op: "create_page"; address: string; type: string; title: string; body: string; status?: PageStatus; sources: string[] }
  | {
      op: "update_page";
      address: string;
      base_revision: number;
      title?: string;
      body?: string;
      type?: string;
      status?: PageStatus;
      add_sources?: string[];
      remove_sources?: string[];
    }
  | { op: "retire_page"; address: string; base_revision: number; replaced_by?: string }
  | { op: "link" | "unlink"; from: string; to: string; kind: LinkKind }
  | { op: "supersede"; entry: string; by: string }
  | { op: "skip"; entries: string[]; reason: string };
export type ChangeState = "applied" | "held" | "rejected" | "undone";
export interface Change {
  id: string;
  workspace: string;
  author: string;
  author_kind: ActorKind;
  session: string | null;
  note: string;
  created_at: number;
  state: ChangeState;
  held_because: string[];
  operations: Operation[];
  fingerprint: string;
  decided_by: string | null;
  decided_at: number | null;
  comment: string | null;
  /** A part of it was deleted for ever, so nobody can undo it. It can be without operations and differences. */
  erased: boolean;
}
export interface Side {
  title: string;
  body: string;
  status: PageStatus;
}
export interface ChangeDetail extends Change {
  /** `address` is the id of an entry if the change replaces that entry. */
  diffs: { address: string; before: Side | null; after: Side | null }[];
}

export type Action =
  | "open" | "close" | "search" | "read" | "context" | "save" | "revise" | "repeat"
  | "change" | "hold" | "approve" | "reject" | "undo" | "correct" | "mark" | "delete";
export interface Activity {
  id: number;
  at: number;
  actor: string;
  actor_kind: ActorKind;
  workspace: string;
  session: string | null;
  action: Action;
  /** Empty for a workspace that was deleted. */
  items: string[];
  text: string | null;
}
export interface Session {
  id: string;
  workspace: string;
  agent: string;
  task: string | null;
  purpose: "work" | "maintenance";
  opened_at: number;
  closed_at: number | null;
  summary: string | null;
  saved: number;
  used: number;
  misleading: number;
}
export interface SessionDetail extends Omit<Session, "saved" | "used" | "misleading"> {
  activity: Activity[];
  evidence: Evidence[];
}

export interface Overview {
  counts: Record<"entries" | "in_force" | "expired" | "superseded" | "pages" | "corrections" | "waiting" | "held" | "candidates" | "sessions_open", number>;
  by_type: Partial<Record<string, number>>;
  days: { day: string; saved: number; used: number; shown: number; changed: number }[];
  activity: Activity[];
}

export type NodeState = "in_force" | "expired" | "superseded" | "retired";
export interface GraphNode {
  id: string;
  kind: "page" | "entry";
  workspace: string;
  type: string;
  title: string;
  address: string | null;
  state: NodeState;
  weight: number;
  fresh_from: number;
  created_at: number;
  pinned: boolean;
  protected: boolean;
  candidate: boolean;
  waiting: boolean;
  cited: boolean;
  expires_on: number | null;
}
export interface GraphEdge {
  from: string;
  to: string;
  kind: "source" | "superseded" | "about" | LinkKind;
}
export interface Graph {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export interface Hit {
  kind: "page" | "entry";
  id: string;
  workspace: string;
  type: string;
  address: string | null;
  title: string;
  snippet: string;
  score: number;
  factors: { relevance: number; decay: number; confidence: number; usefulness: number; pinned: number };
  state: NodeState;
}
export interface SearchResult {
  hits: Hit[];
  hidden: { expired: number; superseded: number; retired: number };
  hint: string | null;
}

export const FINDINGS = ["contradictions", "broken_links", "stale_sources", "duplicates", "orphan_pages", "candidates", "waiting", "drafts"] as const;
export type FindingKind = (typeof FINDINGS)[number];
export interface Finding {
  ids: string[];
  title: string;
  detail: string;
}
export type Health = Record<FindingKind, Finding[]>;

export interface Key {
  id: string;
  name: string;
  kind: ActorKind;
  role: Role;
  workspaces: string[] | null;
  created_at: number;
  last_used_at: number | null;
}

export interface List<T> {
  items: T[];
  total: number;
}
export type EntryState = "in_force" | "expired" | "superseded" | "waiting" | "candidate" | "all";
export type EntrySort = "recent" | "useful" | "expiring";
