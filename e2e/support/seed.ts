// A small memory that looks like a real project: entries of several types, and pages that come from them.
import type { Agent } from "./agent.ts";

export const ENTRIES = {
  pool: { type: "decision", title: "The connection pool has 16 connections", content: "Each worker needs one, and the database permits 100 for all services." },
  timeout: { type: "lesson", title: "A slow query holds its connection", content: "Set a statement timeout of 5 seconds, or one report blocks all workers." },
  backup: { type: "fact", title: "Backups run at 02:00 UTC", content: "They are kept for 30 days on the storage server." },
  retry: { type: "attempt", title: "Retry of writes made double invoices", content: "The write was not idempotent. Only reads are retried now." },
  tabs: { type: "preference", title: "Reports use tabs in exports", content: "The finance team opens them in a spreadsheet." },
  deploy: { type: "note", title: "The deploy takes 4 minutes", content: "Most of it is the image build." },
  step: { type: "step", title: "Ran the migration on staging", content: "No errors in the log." },
} as const;
export type EntryName = keyof typeof ENTRIES;

export async function seedEntries(agent: Agent, session: string): Promise<Record<EntryName, string>> {
  const ids = {} as Record<EntryName, string>;
  for (const [name, e] of Object.entries(ENTRIES)) ids[name as EntryName] = (await agent.save(session, e.type, e.title, e.content)).id;
  return ids;
}

export const POOL_BODY = [
  "The service keeps **16 connections** to the database.",
  "",
  "## Why",
  "",
  "Each worker needs one. See [[database/timeouts]] for what holds them.",
].join("\n");

export const pageOperations = (ids: Record<EntryName, string>) => [
  { op: "create_page", address: "database/connection-pool", type: "guide", title: "Size of the connection pool", body: POOL_BODY, sources: [ids.pool, ids.timeout] },
  { op: "create_page", address: "database/timeouts", type: "reference", title: "Statement timeouts", body: "A query ends after **5 seconds**.", sources: [ids.timeout, "https://www.postgresql.org/docs/current/runtime-config-client.html"] },
  { op: "create_page", address: "operations/backups", type: "reference", title: "Backups", body: "Backups run at 02:00 UTC and stay 30 days. They use [[database/connection-pool|the pool]].", sources: [ids.backup] },
  { op: "link", from: "database/connection-pool", to: "database/timeouts", kind: "depends_on" },
];
