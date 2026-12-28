// Puts stored Markdown in the page. The third layer against bad text is here (see `lib/markdown.ts`): DOMPurify.
import DOMPurify from "dompurify";
import { createEffect } from "solid-js";
import { type Heading, renderMarkdown } from "../lib/markdown";
import { hrefOf, index } from "../state/app";

const TAGS = ["a", "b", "blockquote", "br", "code", "del", "div", "em", "h1", "h2", "h3", "h4", "h5", "h6", "hr", "li", "ol", "p", "pre", "span", "strong", "table", "tbody", "td", "th", "thead", "tr", "ul"];
const ATTR = ["class", "data-address", "data-align", "data-lang", "data-on", "href", "id", "rel", "start", "target", "title"];

export default function MarkdownView(props: { text: string; workspace: string; class?: string; onHeadings?(h: Heading[]): void; onMissing?(address: string): void }) {
  let box!: HTMLDivElement;
  createEffect(() => {
    const { byAddress } = index();
    const find = (a: string) => byAddress.get(`${props.workspace}:${a}`) ?? byAddress.get(`shared:${a}`);
    const { html, headings } = renderMarkdown(props.text, (a) => find(a)?.title ?? null);
    const safe = DOMPurify.sanitize(html, { ALLOWED_TAGS: TAGS, ALLOWED_ATTR: ATTR, ALLOW_DATA_ATTR: false, RETURN_DOM_FRAGMENT: true });
    // No clean result: the source shows as plain text, never as HTML.
    if (!safe) return void (box.textContent = props.text);
    for (const a of safe.querySelectorAll<HTMLAnchorElement>("a.wiki")) {
      const to = find(a.dataset.address ?? "");
      if (to) a.href = hrefOf(to.id);
      else {
        a.setAttribute("role", "button");
        a.tabIndex = 0;
      }
    }
    for (const pre of safe.querySelectorAll("pre")) pre.tabIndex = 0; // The keyboard can scroll it.
    box.replaceChildren(safe);
    props.onHeadings?.(headings);
  });
  const missing = (e: Event) => {
    const a = (e.target as Element).closest?.<HTMLElement>("a.broken");
    if (!a) return;
    e.preventDefault();
    props.onMissing?.(a.dataset.address!);
  };
  return <div ref={box} class={`prose ${props.class ?? ""}`} onClick={missing} onKeyDown={(e) => e.key === "Enter" && missing(e)} />;
}
