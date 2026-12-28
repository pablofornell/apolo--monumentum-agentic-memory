// The `[[address]]` links of pages, and addresses.
export interface WikiLink {
  address: string;
  text: string | null;
  from: number;
  to: number;
}
const LINK = /\[\[([^[\]|\n]+)(?:\|([^[\]\n]*))?\]\]/g;
export const LINK_AT_START = /^\[\[([^[\]|\n]+)(?:\|([^[\]\n]*))?\]\]/;

/** The links of a text. Links in code do not count. */
export function wikiLinks(src: string): WikiLink[] {
  const plain = src.replace(/(^|\n)(```|~~~)[^]*?(\n\2|$)|(`+)[^`][^]*?\4/g, (s) => " ".repeat(s.length));
  return [...plain.matchAll(LINK)].map((m) => ({ address: m[1]!.trim(), text: m[2]?.trim() || null, from: m.index, to: m.index + m[0].length }));
}

export const isAddress = (s: string) => /^[a-z0-9-]+(\/[a-z0-9-]+)*$/.test(s);
/** Makes an address from free text: `Build / Cargo Límits` → `build/cargo-limits`. */
export const toAddress = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .split("/")
    .map((p) => p.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, ""))
    .filter(Boolean)
    .join("/");
export const toWorkspaceName = (s: string) =>
  s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[\s/]+/g, "-").replace(/[^a-z0-9._-]/g, "").replace(/^[._-]+/, "").slice(0, 64);

/** Only these can be a link in stored text. All others show as text. */
export function safeUrl(url: string): string | null {
  // Browsers ignore control characters and spaces in a scheme, so we remove them before the check.
  const clean = url.replace(/[\u0000-\u0020\u007f-\u009f\u200b-\u200f\u2028-\u202e]/g, "");
  return /^(https?:\/\/[^/]|mailto:[^/])/i.test(clean) ? clean : null;
}
