import { describe, expect, it } from "vitest";
import { isAddress, safeUrl, toAddress, toWorkspaceName, wikiLinks } from "./links";
import { renderMarkdown } from "./markdown";
import { excerpt } from "./markdown-text";

const html = (s: string, known: Record<string, string> = {}) => renderMarkdown(s, (a) => known[a] ?? null).html;

describe("links", () => {
  it("finds addresses with and without a text", () => {
    expect(wikiLinks("See [[build/cargo]] and [[ops/dns|the names]].").map((l) => [l.address, l.text])).toEqual([["build/cargo", null], ["ops/dns", "the names"]]);
  });
  it("does not read links in code", () => {
    expect(wikiLinks("`[[a]]`\n```\n[[b]]\n```\n[[c]] [[d\n]] [[]]").map((l) => l.address)).toEqual(["c"]);
  });
  it("makes and checks addresses", () => {
    expect(toAddress(" Build / Cargo Límits! ")).toBe("build/cargo-limits");
    expect([isAddress("a/b-1"), isAddress("a//b"), isAddress("A"), isAddress("")]).toEqual([true, false, false, false]);
    expect(toWorkspaceName("My Project/API")).toBe("my-project-api");
  });
  it("lets only safe schemes pass", () => {
    expect(["https://a.b/c", "mailto:a@b.c", "javascript:alert(1)", "java\nscript:alert(1)", " JaVaScRiPt:x", "data:text/html,x", "//evil.example", "file:///etc", "vbscript:x"].map((u) => safeUrl(u) !== null)).toEqual([
      true, true, false, false, false, false, false, false, false,
    ]);
  });
});

describe("Markdown", () => {
  it("shows stored HTML as text", () => {
    const out = html('<script>alert(1)</script>\n\nHi <img src=x onerror=alert(1)> <b onclick="x">b</b> <!-- hidden order -->');
    expect(out).not.toMatch(/<(script|img|b)\b/i);
    expect(out).toContain("&lt;script&gt;");
    expect(out).toContain("hidden order");
  });
  it("never loads a picture", () => {
    const out = html("![a chart](https://evil.example/pixel.png) ![x](data:image/png;base64,AA)");
    expect(out).not.toContain("<img");
    expect(out).toContain('href="https://evil.example/pixel.png"');
    expect(out).toContain("Picture: a chart");
  });
  it("makes unsafe links plain text", () => {
    const out = html('[x](javascript:alert(1)) [y](<java&#115;cript:alert(1)>) <javascript:alert(1)> [z](https://a.b "\\" onmouseover=alert(1) \\"")');
    expect(out).not.toMatch(/href="(?!https:)/);
    expect(out).not.toMatch(/"\s+onmouseover/);
  });
  it("cannot leave an attribute through an address", () => {
    expect(html('[[a" onclick="alert(1)]]')).not.toMatch(/" onclick="/);
    expect(html("```js\" onload=\"x\n1\n```")).not.toMatch(/" onload="/);
  });
  it("shows links to pages, and broken ones", () => {
    const out = html("[[ops/dns]] [[no/page|gone]]", { "ops/dns": "Names" });
    expect(out).toContain('<a class="wiki" data-address="ops/dns" title="ops/dns">Names</a>');
    expect(out).toContain('class="wiki broken" data-address="no/page"');
  });
  it("gives an outline with unique ids", () => {
    expect(renderMarkdown("# A *b*\n\n## Same\n\n## Same").headings).toEqual([
      { id: "h-a-b", text: "A b", level: 1 },
      { id: "h-same", text: "Same", level: 2 },
      { id: "h-same-1", text: "Same", level: 2 },
    ]);
  });
  it("makes a short text for lists", () => {
    expect(excerpt("# Title\n\n- **One** [[a/b|two]] [three](http://x) `four`")).toBe("Title One two three four");
  });
});

describe("small texts", () => {
  it("shows a callout with its name, and keeps its text safe", () => {
    const { html } = renderMarkdown("> [!warning] Do <b>not</b>\n> touch it");
    expect(html).toContain('<blockquote class="callout"><p class="callout-head">Do');
    expect(html).not.toContain("<b>");
    expect(renderMarkdown("> [!note]\n> one").html).toContain('callout-head">note</p><p>one</p>');
  });
  it("keeps the underscore in a name", () => expect(excerpt("Set _max_connections_ and `acquire_timeout`")).toBe("Set max_connections and acquire_timeout"));
});
