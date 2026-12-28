import { describe, expect, it } from "vitest";
import { type Fields, merge } from "./merge";

const start: Fields = { title: "T", type: "guide", status: "draft", body: "B", sources: ["a", "b"] };
describe("two authors of one page", () => {
  it("keeps what the other author changed and the person did not", () => {
    const theirs: Fields = { title: "New", type: "reference", status: "stable", body: "B2", sources: ["b", "c"] };
    expect(merge(start, start, theirs)).toEqual(theirs);
    expect(merge(start, { ...start, body: "mine" }, theirs)).toEqual({ ...theirs, body: "mine" });
  });
  it("keeps what the person changed", () => {
    const mine: Fields = { title: "Mine", type: "guide", status: "stable", body: "B", sources: ["a", "d"] };
    expect(merge(start, mine, { ...start, title: "New", sources: ["a", "b", "c"] })).toEqual({ title: "Mine", type: "guide", status: "stable", body: "B", sources: ["a", "c", "d"] });
  });
});
