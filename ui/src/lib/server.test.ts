import { describe, expect, it } from "vitest";
import { hostOf, isOpenText, readAddress, whyNot } from "./server";

describe("the address of a server", () => {
  it("reads what a person types", () => {
    const base = (t: string) => readAddress(t)?.base;
    expect(base(" 192.168.1.10:4748 ")).toBe("http://192.168.1.10:4748");
    expect(base("nas:4748/")).toBe("http://nas:4748");
    expect(base("https://memory.example.org/team/")).toBe("https://memory.example.org/team");
    expect(readAddress("http://nas:4748/#key=mm_abc")).toEqual({ base: "http://nas:4748", key: "mm_abc" });
    expect(hostOf("https://memory.example.org/team")).toBe("memory.example.org/team");
  });
  it("refuses what is not an address of a server", () => {
    for (const t of ["", "  ", "ftp://nas", "javascript:alert(1)", "http://", "http://me:secret@nas", "a b", "file:///etc"]) expect(readAddress(t), t).toBeNull();
  });
  it("knows when others can read the connection", () => {
    for (const b of ["http://192.168.1.10:4748", "http://nas", "http://localhost.example.org"]) expect(isOpenText(b), b).toBe(true);
    for (const b of ["https://nas", "http://localhost:4748", "http://127.0.0.1:1", "http://[::1]:4748"]) expect(isOpenText(b), b).toBe(false);
  });
  it("tells what to do", () => {
    const e = (code: string) => ({ code, message: "M", hint: null });
    expect(whyNot(e("offline"), "http://nas:4748").hint).toContain("--bind");
    expect(whyNot(e("offline"), "https://nas").hint).toContain("certificate");
    expect(whyNot(e("forbidden"), "https://nas").title).toContain("agent");
    expect(whyNot(e("not_found"), "https://nas").title).toContain("as Monumentum");
    expect(whyNot(e("internal"), "https://nas")).toEqual({ title: "M", hint: "" });
  });
});
