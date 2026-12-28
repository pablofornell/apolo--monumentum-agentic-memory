import { describe, expect, it } from "vitest";
import { snippets, words } from "./connect";
import { match } from "./fuzzy";
import { formatRoute, keyInHash, parseRoute } from "./route";
import { marked, receiptText } from "./text";
import { treeRows } from "./tree";

describe("routes", () => {
  it("go to text and back", () => {
    const r = { view: "journal" as const, id: "e_1", params: { type: "note", state: "all" } };
    expect(parseRoute(formatRoute(r))).toEqual(r);
    expect(parseRoute("")).toEqual({ view: "home", id: null, params: {} });
    expect(parseRoute("#/nowhere/x").view).toBe("home");
    expect(parseRoute("#/graph/%E0%A4%A").id).toBe("%E0%A4%A");
  });
  it("read a key only from its own form", () => {
    expect(keyInHash("#key=mm_abc")).toBe("mm_abc");
    expect(keyInHash("#/home?key=mm_abc")).toBeNull();
    expect(keyInHash("#key=")).toBeNull();
  });
});

describe("the tree of pages", () => {
  const pages = ["build/cargo", "build/cargo/limits", "ops/dns", "intro"].map((address) => ({ id: address, workspace: "w", address }));
  it("has areas first, and a page can have pages below it", () => {
    expect(treeRows(pages, new Set(), false).map((r) => [r.key, r.depth, !!r.page, r.children])).toEqual([
      ["w:build", 0, false, 2],
      ["w:build/cargo", 1, true, 1],
      ["w:build/cargo/limits", 2, true, 0],
      ["w:ops", 0, false, 1],
      ["w:ops/dns", 1, true, 0],
      ["w:intro", 0, true, 0],
    ]);
  });
  it("hides what is closed", () => {
    expect(treeRows(pages, new Set(["w:build"]), true).map((r) => r.key)).toEqual(["w:", "w:build", "w:ops", "w:ops/dns", "w:intro"]);
  });
});

describe("names", () => {
  it("prefers the start of a word", () => {
    const score = (n: string) => match("lim", n)?.score ?? -1;
    expect(score("Cargo limits")).toBeGreaterThan(score("Eclimate"));
    expect(match("crg", "Cargo")?.ranges).toEqual([[0, 1], [2, 4]]);
    expect(match("zzz", "Cargo")).toBeNull();
    expect(match("limits cargo", "Cargo limits")).not.toBeNull();
  });
  it("cuts a snippet at its marks", () => {
    expect(marked("a \u0002hit\u0003 <b>")).toEqual([{ text: "a ", hit: false }, { text: "hit", hit: true }, { text: " <b>", hit: false }]);
    const text = (s: string) => marked(s).map((p) => (p.hit ? `(${p.text})` : p.text)).join("");
    expect(text("## The **\u000232\u0003** in `C#`, see [[a/\u0002b\u0003]] and [[a/b|the \u0002pool\u0003]] 2 * 3")).toBe("The (32) in C#, see a/(b) and the (pool) 2 * 3");
  });
});

describe("what a save tells", () => {
  const r = { outcome: "created", redacted: 0 } as const;
  it("has the secrets and the note of the server", () => {
    expect(receiptText(r, true)).toBe("Saved.");
    expect(receiptText({ ...r, redacted: 2, note: " Look at it. " }, true)).toBe("Saved. 2 secrets were removed. Look at it.");
    expect(receiptText({ ...r, outcome: "retried", note: "The text is different, so nothing was saved." }, true)).toBe("It was saved before. The text is different, so nothing was saved.");
  });
  it("tells a verified text only to a person who can verify", () => {
    expect(receiptText({ ...r, outcome: "repeated" }, true)).toContain("verified");
    expect(receiptText({ ...r, outcome: "repeated" }, false)).not.toContain("verified");
  });
});

describe("the text for agents", () => {
  it("cuts a command as a shell", () => {
    expect(words(`"/opt/my app/monumentum" mcp --name 'a b' c\\ d`)).toEqual(["/opt/my app/monumentum", "mcp", "--name", "a b", "c d"]);
  });
  it("uses the status and the key", () => {
    const s = snippets({ mcp_url: "http://127.0.0.1:4748/mcp", stdio_command: "/usr/bin/monumentum mcp" }, "mm_1");
    expect(s.local[0]!.text).toBe("claude mcp add monumentum -- /usr/bin/monumentum mcp");
    expect(s.local[1]!.text).toContain('args = ["mcp"]');
    expect(JSON.parse(s.http[2]!.text).mcpServers.monumentum.headers.Authorization).toBe("Bearer mm_1");
  });
});
