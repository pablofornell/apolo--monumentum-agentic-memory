import { describe, expect, it } from "vitest";
import { differencesOf, staleOf } from "./details";

describe("the details of an error", () => {
  it("knows each difference of a conflict", () => {
    const page = { id: "p_1", address: "a/b", expected_revision: 2, revision: 3, title: "T", body: "B", change: null };
    const differences = [
      page,
      { id: "p_1", link: { to: "a/c", kind: "related" }, now: "removed" },
      { id: "e_1", superseded_by: null, expected: "e_2" },
      { id: "e_1", same_topic: "e_3" },
      { id: "e_4" },
      { id: "e_5", something_new: 1 },
    ];
    expect(differencesOf({ differences })).toEqual([
      { what: "page", id: "p_1", address: "a/b", expected: 2, revision: 3, title: "T", body: "B", change: null },
      { what: "link", id: "p_1", to: "a/c", kind: "related", now: "removed" },
      { what: "replaced", id: "e_1", by: null, expected: "e_2" },
      { what: "topic", id: "e_1", rival: "e_3" },
      { what: "loop", id: "e_4" },
      { what: "unknown", id: "e_5" },
    ]);
  });
  it("reads the present text of a page and of an entry", () => {
    expect(staleOf({ id: "p_1", address: "a/b", revision: 3, title: "T", body: "B" })).toMatchObject({ address: "a/b", revision: 3 });
    expect(staleOf({ id: "e_1", revision: 2, title: "T", body: "B" })).toMatchObject({ address: null, body: "B" });
  });
  it("does not break on other shapes", () => {
    for (const x of [null, undefined, "x", [], {}, { differences: "x" }]) {
      expect(differencesOf(x)).toEqual([]);
      expect(staleOf(x)).toBeNull();
    }
    expect(differencesOf({ differences: [null, 4] })).toEqual([{ what: "unknown", id: null }, { what: "unknown", id: null }]);
  });
});
