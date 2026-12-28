// The writes of a person. Each tells the result, and what can be undone has an "Undo".
import { ApiError } from "../api/client";
import type { Change, Entry, Operation, PageRow, Receipt } from "../api/types";
import { toast } from "../ui/Toasts";
import { differencesOf } from "../lib/details";
import { api, can, open, openLocal, refresh } from "./app";

export const failed = (e: unknown) => {
  const x = e instanceof ApiError ? e : new ApiError("internal", String(e));
  // For example: the end of an entry cannot go, because a different entry has its topic now.
  const rival = differencesOf(x.details).find((d) => d.what === "topic");
  toast(x.hint ? `${x.message} ${x.hint}` : x.message, { tone: "error", ...(rival && { action: { label: "Show the other", run: () => open(rival.rival) } }) });
};
/** Runs a write, reads the views again, and shows an error. `null`: it failed. */
export async function write<T>(work: () => Promise<T>): Promise<T | null> {
  try {
    const v = await work();
    refresh();
    return v;
  } catch (e) {
    failed(e);
    return null;
  }
}

/** Desktop: from a different server back to this computer. */
export async function backToThisComputer() {
  try {
    await openLocal();
    toast("The memory of this computer is open.");
  } catch (e) {
    failed(e);
  }
}

type EntryPatch = { pinned?: boolean; verified?: boolean; expires_at?: number | null };
export async function patchEntry(e: Pick<Entry, "id">, patch: EntryPatch, said: string, back: EntryPatch) {
  if (await write(() => api().patchEntry(e.id, patch))) toast(said, { action: { label: "Undo", run: () => void write(() => api().patchEntry(e.id, back)) } });
}
type PagePatch = { protected?: boolean; pinned?: boolean; verified?: boolean };
export async function patchPage(p: Pick<PageRow, "id">, patch: PagePatch, said: string, back: PagePatch) {
  if (await write(() => api().patchPage(p.id, patch))) toast(said, { action: { label: "Undo", run: () => void write(() => api().patchPage(p.id, back)) } });
}

export const togglePin = (x: { id: string; pinned: boolean }) =>
  (x.id.startsWith("p_") ? patchPage : patchEntry)(x, { pinned: !x.pinned }, x.pinned ? "No longer pinned." : x.id.startsWith("p_") ? "Pinned. It comes earlier in a search, and an agent cannot retire it without you." : "Pinned. It stays, it comes earlier in a search, and an agent cannot revise it.", { pinned: x.pinned });
export const toggleVerified = (x: { id: string; verified_by: string | null }) =>
  (x.id.startsWith("p_") ? patchPage : patchEntry)(x, { verified: !x.verified_by }, x.verified_by ? "No longer verified." : x.id.startsWith("p_") ? "Verified. An agent cannot retire it without you." : "Verified. An agent cannot revise or replace it without you.", { verified: !!x.verified_by });
export const toggleProtected = (p: PageRow) =>
  patchPage(p, { protected: !p.protected }, p.protected ? "No longer protected." : "Protected. Changes of agents wait for you.", { protected: p.protected });

/** Tells what the server did with the text: it can join it to an old entry, or remove a secret. */
export function tellReceipt(r: Receipt) {
  const what = { created: "Saved.", revised: "Saved as a new revision of the same topic.", repeated: can("curate") ? "The same text was there. It is verified now, and its clock starts again." : "The same text was there. Its clock starts again.", retried: "It was saved before." }[r.outcome];
  toast(r.redacted ? `${what} ${r.redacted === 1 ? "1 secret was" : `${r.redacted} secrets were`} removed.` : what, { action: { label: "Show", run: () => open(r.id) } });
}

/** A change of a person applies at once. The error goes to the caller, because an editor must keep its text. */
export async function change(workspace: string, note: string, operations: Operation[]): Promise<Change> {
  const c = await api().createChange(workspace, note, operations);
  refresh();
  return c;
}
