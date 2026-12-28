import type { Receipt } from "../api/types";

/** `1 page`, `4 pages`. */
export const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en")} ${n === 1 ? one : many}`;
/** What the server did with a saved text. `note` comes from the server, for example when nothing was saved. */
export function receiptText(r: Pick<Receipt, "outcome" | "redacted" | "note">, verifies: boolean): string {
  const what = {
    created: "Saved.", revised: "Saved as a new revision of the same topic.", retried: "It was saved before.",
    repeated: verifies ? "The same text was there. It is verified now, and its clock starts again." : "The same text was there. Its clock starts again.",
  }[r.outcome];
  return [what, r.redacted && `${r.redacted === 1 ? "1 secret was" : `${r.redacted} secrets were`} removed.`, r.note?.trim()].filter(Boolean).join(" ");
}
export const percent = (v: number) => `${Math.round(v * 100)}%`;

/** Cuts a snippet of the search at its marks (U+0002 … U+0003). The rest is plain text: the signs of Markdown go. */
export function marked(snippet: string): { text: string; hit: boolean }[] {
  const plain = snippet
    .replace(/\[\[([^\]|]+)\|?([^\]]*)\]\]/g, (_, a: string, b: string) => b || a)
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/(^|\s)#{1,6}\s/g, "$1")
    .replace(/\*\*|`/g, "");
  const out: { text: string; hit: boolean }[] = [];
  let hit = false;
  for (const part of plain.split(/([\u0002\u0003])/)) {
    if (part === "\u0002") hit = true;
    else if (part === "\u0003") hit = false;
    else if (part) out.push({ text: part, hit });
  }
  return out;
}
/** Copies of a key or a command. It tells if it worked: without HTTPS some browsers refuse. */
export async function copy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    (document.querySelector("dialog[open]") ?? document.body).append(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  }
}
