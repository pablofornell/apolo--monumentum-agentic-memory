import { describe, expect, it } from "vitest";
import type { Workspace } from "../api/types";
import type { Route } from "./route";
import { factsOf, findWorkspaces, routeAfter, sortWorkspaces } from "./workspaces";

const ws = (name: string, p: Partial<Workspace> = {}): Workspace => ({ name, purpose: "", lifetimes: {}, created_at: 0, entries: 0, pages: 0, waiting: 0, held: 0, ...p });
const node = (workspace: string, type: string, at: number, state: "in_force" | "expired" = "in_force", kind: "entry" | "page" = "entry") => ({ workspace, type, kind, state, fresh_from: at, created_at: at - 5 });

describe("the facts of a workspace", () => {
  const facts = factsOf([node("a", "note", 10), node("a", "guide", 20, "in_force", "page"), node("a", "decision", 12), node("a", "note", 40, "expired"), node("b", "fact", 5)], [{ workspace: "b", at: 90 }]);
  it("have the last use, from items and from events", () => {
    expect(facts.get("a")!.last).toBe(40);
    expect(facts.get("b")!.last).toBe(90);
    expect(facts.get("c")).toBeUndefined();
  });
  it("have what is in force by type, with the pages at the end", () => {
    expect(facts.get("a")!.vein).toEqual([{ type: "decision", n: 1 }, { type: "note", n: 1 }, { type: "page", n: 1 }]);
  });
});

describe("the order of the workspaces", () => {
  const list = [ws("job-10", { entries: 5, created_at: 50 }), ws("job-9", { entries: 5, pages: 9, held: 1 }), ws("atlas", { held: 3 })];
  const facts = new Map([["job-9", { last: 30, vein: [] }], ["atlas", { last: 40, vein: [] }]]);
  const names = (sort: Parameters<typeof sortWorkspaces>[2]) => sortWorkspaces(list, facts, sort).map((w) => w.name);
  it("follows the choice", () => {
    expect(names("recent")).toEqual(["job-10", "atlas", "job-9"]);
    expect(names("name")).toEqual(["atlas", "job-9", "job-10"]);
    expect(names("size")).toEqual(["job-9", "job-10", "atlas"]);
    expect(names("review")).toEqual(["atlas", "job-9", "job-10"]);
  });
});

describe("the search for a workspace", () => {
  const list = [ws("status-page", { purpose: "Shows if the API works" }), ws("public-api"), ws("api-docs"), ws("a-pipeline")];
  const found = (q: string) => findWorkspaces(q, list).map((x) => x.w.name);
  it("prefers the start of a name, then a name, then a purpose, then only the letters", () => {
    expect(found("api")).toEqual(["api-docs", "public-api", "status-page", "a-pipeline"]);
    expect(found(" ")).toHaveLength(4);
    expect(found("docs api")).toEqual(["api-docs"]);
    expect(found("zzz")).toEqual([]);
  });
  it("shows which letters match", () => expect(findWorkspaces("api", list)[1]!.ranges).toEqual([[7, 10]]));
});

describe("the way back after a choice", () => {
  const owner = (id: string) => ({ e_1: "atlas", p_1: "harbor" })[id];
  const at = (view: Route["view"], id: string | null = null, params: Route["params"] = {}): Route => ({ view, id, params });
  const after = (from: Route | null, to: string | null, now: string | null = "atlas") => routeAfter(from, now, to, owner);
  it("goes to the same view", () => {
    expect(after(at("journal", null, { type: "note" }), "harbor")).toEqual(at("journal", null, { type: "note" }));
    expect(after(at("knowledge", "new"), "harbor")).toEqual(at("knowledge", "new"));
    expect(after(null, "harbor")).toEqual(at("home"));
  });
  it("keeps an item only if the workspace has it", () => {
    expect(after(at("journal", "e_1"), "atlas", null)).toEqual(at("journal", "e_1"));
    expect(after(at("journal", "e_1"), null)).toEqual(at("journal", "e_1"));
    expect(after(at("journal", "e_1"), "harbor")).toEqual(at("home"));
    expect(after(at("sessions", "s_1"), "harbor")).toEqual(at("home"));
    expect(after(at("sessions", "s_1"), "atlas")).toEqual(at("sessions", "s_1"));
  });
  it("does not keep what the view opened by itself, and the settings show the new workspace", () => {
    expect(after(at("review", "c_1"), "harbor")).toEqual(at("review"));
    expect(after(at("review", "c_1", { state: "all" }), "harbor")).toEqual(at("home"));
    expect(after(at("settings", "atlas"), "harbor")).toEqual(at("settings"));
  });
});
