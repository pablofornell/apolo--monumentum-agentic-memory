// The writes of a person. Each tells the result, and what can be undone has an "Undo".
import { ApiError } from "../api/client";
import type { Change, Entry, Operation, PageRow, Receipt } from "../api/types";
import { toast } from "../ui/Toasts";
import { differencesOf } from "../lib/details";
import { receiptText } from "../lib/text";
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
  (x.id.startsWith("p_") ? patchPage : patchEntry)(x, { verified: !x.verified_by }, x.verified_by ? "No longer verified." : x.id.startsWith("p_") ? "Verified. Changes of agents to it wait for you." : "Verified. An agent cannot revise or replace it without you.", { verified: !!x.verified_by });
/** Ends the notice about a corrected source: the person read the page after the correction. An older mark has no way back. */
export async function verifyAgain(p: Pick<PageRow, "id" | "verified_by">) {
  const said = "Verified. The notice is gone, and changes of agents to the page wait for you.";
  if (!p.verified_by) return patchPage(p, { verified: true }, said, { verified: false });
  if (await write(() => api().patchPage(p.id, { verified: true }))) toast(said);
}
export const toggleProtected = (p: PageRow) =>
  patchPage(p, { protected: !p.protected }, p.protected ? "No longer protected." : "Protected. Changes of agents wait for you.", { protected: p.protected });

/** Tells what the server did with the text: it can join it to an old entry, or remove a secret. */
export function tellReceipt(r: Receipt) {
  toast(receiptText(r, can("curate")), { action: { label: "Show", run: () => open(r.id) } });
}

/** A change of a person applies at once. The error goes to the caller, because an editor must keep its text. */
export async function change(workspace: string, note: string, operations: Operation[]): Promise<Change> {
  const c = await api().createChange(workspace, note, operations);
  refresh();
  return c;
}
