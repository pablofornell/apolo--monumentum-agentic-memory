// The clock of an entry: how much life is left, and why. The numbers of the contract, section 4.
import type { Entry, GraphNode, Lifetimes } from "../api/types";
import { DAY, date, span } from "./time";

export const HALF_LIFE: Record<string, number | null> = { step: 7, attempt: 14, summary: 14, note: 30, lesson: 90, decision: null, fact: null, preference: null, correction: null };
export const LIFETIME: Record<string, number | null> = { step: 7, attempt: 14, summary: 30, note: 30, lesson: 60, decision: null, fact: null, preference: null, correction: null };

export const lifetimeOf = (type: string, own?: Lifetimes): number | null => {
  const v = own?.[type];
  return v !== undefined ? v : (LIFETIME[type] ?? null);
};
export const decayOf = (type: string, freshFrom: number, now: number) => {
  const half = HALF_LIFE[type];
  return half ? 0.5 ** (Math.max(0, now - freshFrom) / DAY / half) : 1;
};

const clamp = (v: number) => Math.min(1, Math.max(0, v));

export interface Clock {
  /** Which rule applies. The order is the order of the contract. */
  rule: "date" | "pinned" | "cited" | "candidate" | "lifetime" | "none";
  /** When it leaves. `null`: never. */
  until: number | null;
  /** 1 = all its life is in front of it, 0 = gone. `null`: it has no end. */
  life: number | null;
  title: string;
  why: string;
}

export function clockOf(e: Pick<Entry, "type" | "fresh_from" | "expires_at" | "expires_on" | "pinned" | "cited" | "candidate">, now: number, own?: Lifetimes): Clock {
  const never = (rule: Clock["rule"], why: string): Clock => ({ rule, until: null, life: null, title: "Does not expire", why });
  const ends = (rule: Clock["rule"], until: number, why: string): Clock => ({
    rule,
    until,
    life: clamp((until - now) / Math.max(1, until - e.fresh_from)),
    title: until > now ? `Expires in ${span(until - now)}` : `Expired ${span(now - until)} ago`,
    why,
  });
  if (e.expires_at !== null) return ends("date", e.expires_at, `A person set the date ${date(e.expires_at)}. Only that date counts.`);
  if (e.pinned) return never("pinned", "It is pinned. A pinned entry stays, and an agent cannot revise it.");
  if (e.cited) return never("cited", "A page in force cites it. It is the evidence of that page.");
  if (e.candidate) return never("candidate", "It was useful in 3 sessions or more, on 2 days or more. It is ready to become a page.");
  const days = lifetimeOf(e.type, own);
  const until = e.expires_on ?? (days === null ? null : e.fresh_from + days * DAY);
  if (until === null) return never("none", `The type ${e.type} has no end.`);
  return ends("lifetime", until, `The type ${e.type} lives for ${days ?? Math.round((until - e.fresh_from) / DAY)} days. Each use starts the clock again.`);
}

/** The life of a node of the graph: 1 = all in front of it, 0 = gone, `null` = it has no end. */
export function nodeLife(n: Pick<GraphNode, "kind" | "state" | "fresh_from" | "expires_on">, now: number): number | null {
  if (n.kind === "page") return null;
  if (n.state === "expired") return 0;
  return n.expires_on === null ? null : clamp((n.expires_on - now) / Math.max(1, n.expires_on - n.fresh_from));
}

/** The layers of the memory by age. The last limit is open. */
export const BANDS = [
  { name: "Today", until: 1 },
  { name: "This week", until: 7 },
  { name: "2 weeks", until: 14 },
  { name: "1 month", until: 30 },
  { name: "2 months", until: 60 },
  { name: "Older", until: Infinity },
] as const;
export const bandOf = (freshFrom: number, now: number) => {
  const age = (now - freshFrom) / DAY;
  return BANDS.findIndex((b) => age < b.until || b.until === Infinity);
};
