// A person edits a page while another author changes it. What the person changed stays, and the rest comes from the newest revision.
import type { PageDetail, PageStatus } from "../api/types";

export interface Fields {
  title: string;
  type: string;
  status: PageStatus;
  body: string;
  sources: string[];
}
export const fieldsOf = (p: PageDetail): Fields => ({ title: p.title, type: p.type, status: p.status, body: p.body, sources: p.sources.map((s) => s.ref) });
export const sameSources = (a: string[], b: string[]) => a.length === b.length && a.every((s) => b.includes(s));
export const sameFields = (a: Fields, b: Fields) => a.title === b.title && a.type === b.type && a.status === b.status && a.body === b.body && sameSources(a.sources, b.sources);

/** `start`: the revision that the person began with. */
export function merge(start: Fields, mine: Fields, theirs: Fields): Fields {
  const pick = <K extends "title" | "type" | "status" | "body">(k: K): Fields[K] => (mine[k] === start[k] ? theirs[k] : mine[k]);
  const kept = theirs.sources.filter((s) => mine.sources.includes(s) || !start.sources.includes(s));
  const added = mine.sources.filter((s) => !start.sources.includes(s) && !kept.includes(s));
  return { title: pick("title"), type: pick("type"), status: pick("status"), body: pick("body"), sources: [...kept, ...added] };
}
