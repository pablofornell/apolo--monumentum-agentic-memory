// Stored Markdown → HTML text. Stored text is untrusted. Three layers:
// 1. HTML in the text is shown as text. It is never markup, so hidden comments are visible too.
// 2. Links can only be http, https and mailto, and pictures are links: nothing loads from another host.
// 3. The reader puts the result through DOMPurify before it is in the page (`ui/Markdown.tsx`).
import { Marked, type Tokens } from "marked";
import { LINK_AT_START, safeUrl } from "./links";

export const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

export interface Heading {
  id: string;
  text: string;
  level: number;
}
export interface Rendered {
  html: string;
  headings: Heading[];
}
export interface Resolve {
  /** The title of the page at this address, or `null` if there is none. */
  (address: string): string | null;
}

export function renderMarkdown(src: string, resolve: Resolve = () => null): Rendered {
  const headings: Heading[] = [];
  const used = new Map<string, number>();
  const external = (href: string, inner: string, title?: string | null) => {
    const url = safeUrl(href);
    if (!url) return `<span class="no-link" title="This link is not safe, so it is only text">${inner}</span>`;
    return `<a class="external" href="${escapeHtml(url)}" title="${escapeHtml(title || url)}" target="_blank" rel="noopener noreferrer nofollow">${inner}</a>`;
  };
  const md = new Marked({
    gfm: true,
    breaks: false,
    extensions: [
      {
        name: "wiki",
        level: "inline",
        start: (s) => s.indexOf("[["),
        tokenizer(s) {
          const m = LINK_AT_START.exec(s);
          return m ? { type: "wiki", raw: m[0], address: m[1]!.trim(), label: m[2]?.trim() || null } : undefined;
        },
        renderer(t) {
          const address = String(t.address);
          const title = resolve(address);
          const label = escapeHtml(String(t.label ?? title ?? address));
          return title === null
            ? `<a class="wiki broken" data-address="${escapeHtml(address)}" title="No page has the address ${escapeHtml(address)}">${label}</a>`
            : `<a class="wiki" data-address="${escapeHtml(address)}" title="${escapeHtml(address)}">${label}</a>`;
        },
      },
    ],
    renderer: {
      html: (t: Tokens.HTML | Tokens.Tag) => (t.type === "html" && "block" in t && t.block ? `<p class="raw">${escapeHtml(t.text.trim())}</p>` : escapeHtml(t.text)),
      link(t) {
        return external(t.href, this.parser.parseInline(t.tokens), t.title);
      },
      image: (t) => external(t.href, `Picture: ${escapeHtml(t.text || t.href)}`, t.title),
      heading(t) {
        const inner = this.parser.parseInline(t.tokens);
        const text = plain(inner);
        const slug = text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "") || "part";
        const n = used.get(slug) ?? 0;
        used.set(slug, n + 1);
        const id = `h-${slug}${n ? `-${n}` : ""}`;
        headings.push({ id, text, level: t.depth });
        return `<h${t.depth} id="${escapeHtml(id)}">${inner}</h${t.depth}>`;
      },
      // A callout of Obsidian: `> [!note] title`.
      blockquote(t) {
        const inner = this.parser.parse(t.tokens);
        const m = /^<p>\[!([a-z]+)\][+-]? *([^\n<]*)\n?/i.exec(inner);
        if (!m) return `<blockquote>${inner}</blockquote>`;
        const kind = m[1]!.toLowerCase();
        const rest = `<p>${inner.slice(m[0].length)}`.replace(/^<p><\/p>\s*/, "");
        return `<blockquote class="callout"><p class="callout-head">${m[2]!.trim() || kind}</p>${rest}</blockquote>`;
      },
      code: (t) => `<pre${t.lang ? ` data-lang="${escapeHtml(t.lang.split(/\s/)[0]!)}"` : ""}><code>${escapeHtml(t.text)}</code></pre>`,
      checkbox: (t) => `<span class="check" data-on="${t.checked}">${t.checked ? "☑" : "☐"}</span> `,
      table(t) {
        const cell = (c: Tokens.TableCell, tag: string) => `<${tag}${c.align ? ` data-align="${c.align}"` : ""}>${this.parser.parseInline(c.tokens)}</${tag}>`;
        return `<div class="table"><table><thead><tr>${t.header.map((c) => cell(c, "th")).join("")}</tr></thead><tbody>${t.rows
          .map((r) => `<tr>${r.map((c) => cell(c, "td")).join("")}</tr>`)
          .join("")}</tbody></table></div>`;
      },
    },
  });
  return { html: md.parse(src, { async: false }), headings };
}

const plain = (html: string) =>
  html.replace(/<[^>]*>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&").trim();
