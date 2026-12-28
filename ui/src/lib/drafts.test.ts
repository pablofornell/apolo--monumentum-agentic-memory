import { describe, expect, it } from "vitest";
import { draftKey, dropDraftsIn, dropDraftsOf } from "./drafts";

function box(all: Record<string, unknown>) {
  const m = new Map(Object.entries(all).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)]));
  return { m, get length() { return m.size; }, key: (i: number) => [...m.keys()][i] ?? null, getItem: (k: string) => m.get(k) ?? null, removeItem: (k: string) => void m.delete(k) };
}
const left = (b: ReturnType<typeof box>) => [...b.m.keys()];

describe("the drafts of a deleted item", () => {
  it("go with the item, on its own server only", () => {
    const keys = [draftKey("", { id: "p_1" }), draftKey("", { id: null, from: "e_1" }), draftKey("", { id: null }), draftKey("http://a", { id: "p_1" })];
    const b = box(Object.fromEntries(keys.map((k) => [k, {}])));
    dropDraftsOf("", "p_1", b);
    dropDraftsOf("", "e_1", b);
    expect(left(b)).toEqual(keys.slice(2));
  });
  it("go with the workspace, on its own server only", () => {
    const [one, other] = [{ workspace: "one" }, { workspace: "other" }];
    const b = box({
      "monumentum.draft.p_1": one, "monumentum.draft.p_2": other, "monumentum.draft.new": one, "monumentum.draft.new at a/b": one, "monumentum.draft.new from e_1": one,
      "monumentum.draft.http://a p_1": one, "monumentum.draft./memory new": one, "monumentum.draft.new from e_2": "not json", "monumentum.settings": one,
    });
    dropDraftsIn("", "one", b);
    expect(left(b)).toEqual(["monumentum.draft.p_2", "monumentum.draft.http://a p_1", "monumentum.draft./memory new", "monumentum.draft.new from e_2", "monumentum.settings"]);
    dropDraftsIn("http://a", "one", b);
    expect(left(b)).not.toContain("monumentum.draft.http://a p_1");
    expect(left(b)).toContain("monumentum.draft./memory new");
  });
});
