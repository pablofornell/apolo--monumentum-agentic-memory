// The `details` of an error: what is different on the server now. The shapes of the contract, section 5.

/** The item as it is now. An entry has no address. */
export interface Stale {
  id: string;
  address: string | null;
  revision: number;
  title: string;
  body: string;
}
export type Difference =
  | { what: "page"; id: string; address: string; expected: number; revision: number; title: string; body: string; change: string | null }
  | { what: "link"; id: string; to: string; kind: string; now: "removed" | "added again" }
  | { what: "replaced"; id: string; by: string | null; expected: string | null }
  | { what: "topic"; id: string; rival: string }
  | { what: "loop"; id: string }
  /** From a newer server. It is never left out: the person must know that there is more. */
  | { what: "unknown"; id: string | null };

type Raw = Record<string, unknown>;
const isRaw = (v: unknown): v is Raw => typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown) => (typeof v === "string" ? v : null);

export function staleOf(details: unknown): Stale | null {
  if (!isRaw(details) || !text(details.id) || typeof details.revision !== "number") return null;
  return { id: text(details.id)!, address: text(details.address), revision: details.revision, title: text(details.title) ?? "", body: text(details.body) ?? "" };
}

function differenceOf(d: unknown): Difference {
  if (!isRaw(d) || !text(d.id)) return { what: "unknown", id: null };
  const id = text(d.id)!;
  if (text(d.address) && typeof d.revision === "number")
    return { what: "page", id, address: text(d.address)!, expected: Number(d.expected_revision), revision: d.revision, title: text(d.title) ?? "", body: text(d.body) ?? "", change: text(d.change) };
  if (isRaw(d.link)) return { what: "link", id, to: text(d.link.to) ?? "", kind: text(d.link.kind) ?? "related", now: d.now === "removed" ? "removed" : "added again" };
  if (text(d.same_topic)) return { what: "topic", id, rival: text(d.same_topic)! };
  if ("superseded_by" in d) return { what: "replaced", id, by: text(d.superseded_by), expected: text(d.expected) };
  return Object.keys(d).length === 1 ? { what: "loop", id } : { what: "unknown", id };
}
export const differencesOf = (details: unknown): Difference[] => (isRaw(details) && Array.isArray(details.differences) ? details.differences.map(differenceOf) : []);
