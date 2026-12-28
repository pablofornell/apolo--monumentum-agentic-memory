// The drafts of the page editor on this device: where they are, and which ones go with a deleted item.

const START = "monumentum.draft.";
/** Each server has its own drafts, and so has each entry or address that a new page is made from. */
export const draftKey = (server: string, o: { id: string | null; from?: string; address?: string }) =>
  `${START}${server ? `${server} ` : ""}${o.id ?? (o.from ? `new from ${o.from}` : o.address ? `new at ${o.address}` : "new")}`;

type Box = Pick<Storage, "length" | "key" | "getItem" | "removeItem">;
/** An item is gone for ever: the draft of the page, or of a new page that has the text of the entry. */
export function dropDraftsOf(server: string, id: string, box: Box = localStorage) {
  box.removeItem(draftKey(server, { id }));
  box.removeItem(draftKey(server, { id: null, from: id }));
}
/** A workspace is gone for ever, and all drafts for it on this server. */
export function dropDraftsIn(server: string, workspace: string, box: Box = localStorage) {
  const start = START + (server ? `${server} ` : "");
  const keys = Array.from({ length: box.length }, (_, i) => box.key(i) ?? "").filter((k) => k.startsWith(start));
  for (const k of keys) {
    // Without a server in the key, a key with one is of a different memory.
    if (!server && !/^(p_\S+|new|new from \S+|new at .*)$/.test(k.slice(start.length))) continue;
    try {
      if ((JSON.parse(box.getItem(k) ?? "null") as { workspace?: unknown } | null)?.workspace === workspace) box.removeItem(k);
    } catch {
      // Not a draft that we can read.
    }
  }
}
