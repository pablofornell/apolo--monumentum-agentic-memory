// Text from Markdown without a parser. It is in the first bundle, so it stays small.
/** The first words of a Markdown text, without its signs, for a list. */
export const excerpt = (src: string, max = 200) =>
  src
    .slice(0, max * 3)
    .replace(/```[^]*?(```|$)/g, " ")
    .replace(/\[\[([^\]|]+)\|?([^\]]*)\]\]/g, (_, a: string, b: string) => b || a)
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^[#>\-*+\s]+/gm, "")
    .replace(/[*`]/g, "")
    .replace(/(^|\W)_+|_+(?=\W|$)/g, "$1") // not the sign inside a name such as max_connections
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
/** A title without the signs of code. Titles are one line, so they have no other form. */
export const plainTitle = (s: string) => s.replace(/`([^`]+)`/g, "$1");
