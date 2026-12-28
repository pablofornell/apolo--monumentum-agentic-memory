import { describe, expect, it, vi } from "vitest";
import { ApiError, createClient, queryString, toError } from "./client";
import { backoff, eventParser, follow } from "./events";
import type { Activity } from "./types";

const at = { base: "http://x", key: "mm_1" };
const answer = (status: number, body: string) => createClient(at, async () => new Response(body, { status }));

describe("errors of the API", () => {
  it("keeps the code, the hint and the details", async () => {
    const body = JSON.stringify({ error: { code: "stale_revision", message: "Old.", hint: "Read it again.", details: { revision: 4 } } });
    await expect(answer(409, body).status()).rejects.toMatchObject({ code: "stale_revision", hint: "Read it again.", status: 409, details: { revision: 4 } });
  });
  it("understands an answer that is not ours", () => {
    expect(toError(502, "<html>Bad gateway</html>")).toMatchObject({ code: "bad_answer", status: 502 });
    expect(toError(401, "").code).toBe("unauthorized");
    expect(toError(403, "null").code).toBe("forbidden");
    expect(toError(500, '{"error":"text"}').code).toBe("bad_answer");
  });
  it("knows a server that is busy from a proxy without a server", async () => {
    const body = JSON.stringify({ error: { code: "busy", message: "Others write.", hint: "Send it again." } });
    await expect(answer(503, body).deleteEntry("e_1")).rejects.toMatchObject({ code: "busy", hint: "Send it again.", status: 503 });
    expect(toError(503, "<html>")).toMatchObject({ code: "bad_answer", status: 503 });
  });
  it("deletes at the address of the item", async () => {
    const seen: string[] = [];
    const c = createClient(at, async (url, init) => (seen.push(`${init?.method} ${url} ${init?.body}`), new Response('{"ok":true}')));
    expect(await c.deleteEntry("e_1")).toEqual({ ok: true });
    await c.deletePage("p_1");
    await c.deleteWorkspace("a.b");
    expect(seen).toEqual(["DELETE http://x/api/entries/e_1 undefined", "DELETE http://x/api/pages/p_1 undefined", "DELETE http://x/api/workspaces/a.b undefined"]);
  });
  it("tells a server that is off from a wrong address", async () => {
    await expect(createClient(at, () => Promise.reject(new TypeError("fetch failed"))).status()).rejects.toMatchObject({ code: "offline" });
    await expect(answer(200, "<!doctype html>").status()).rejects.toBeInstanceOf(ApiError);
  });
  it("sends the key, the method and only values", async () => {
    const seen: { url: string; init?: RequestInit }[] = [];
    const c = createClient(at, async (url, init) => (seen.push({ url, init }), new Response("{}")));
    await c.entries({ workspace: undefined, type: "note", offset: 0 });
    await c.patchEntry("e_1", { expires_at: null });
    expect(seen[0]!.url).toBe("http://x/api/entries?type=note&offset=0");
    expect(seen[1]!.init).toMatchObject({ method: "PATCH", body: '{"expires_at":null}', headers: { Authorization: "Bearer mm_1" } });
    expect(queryString({})).toBe("");
  });
});

describe("live events", () => {
  it("joins events that arrive in parts", () => {
    const out: [string, string][] = [];
    const parse = eventParser((e, d) => out.push([e, d]));
    for (const c of [": hello\n\nev", "ent: activity\r", "\ndata: {\"a\"", ":1}\r\n\r\ndata: x\ndata: y\n", "\n"]) parse(c);
    expect(out).toEqual([["activity", '{"a":1}'], ["message", "x\ny"]]);
  });
  it("waits longer after each failure, with a limit", () => {
    expect([0, 1, 2, 30].map((n) => backoff(n, 0.5))).toEqual([500, 1000, 2000, 20000]);
  });
  /** A server that never writes and never ends, as after a change of the network. */
  const dead = () => new Response(new ReadableStream({}));
  it("leaves a connection without a byte for 40 s, but not a quiet one with a heartbeat", async () => {
    vi.useFakeTimers();
    let beat!: ReadableStreamDefaultController<Uint8Array>;
    const answers = [dead, () => new Response(new ReadableStream({ start: (c) => void (beat = c) }))];
    const seen: string[] = [];
    const f = follow(createClient(at, async () => answers.shift()!()), { activity: () => {}, state: (s) => seen.push(s) });
    await vi.advanceTimersByTimeAsync(39_000);
    expect(seen).toEqual(["live"]);
    await vi.advanceTimersByTimeAsync(3000);
    expect(seen).toEqual(["live", "lost", "live"]);
    for (let i = 0; i < 6; i++) {
      beat.enqueue(new TextEncoder().encode(": heartbeat\n\n"));
      await vi.advanceTimersByTimeAsync(15_000);
    }
    expect(seen).toEqual(["live", "lost", "live"]);
    f.stop();
    vi.useRealTimers();
  });
  it("connects again at once when the network is back", async () => {
    let calls = 0;
    const f = follow(createClient(at, async () => (calls++, dead())), { activity: () => {}, state: () => {} });
    await new Promise((r) => setTimeout(r, 20));
    f.renew();
    await new Promise((r) => setTimeout(r, 20));
    expect(calls).toBe(2);
    f.stop();
  });
  it("connects again, and stops with a bad key", async () => {
    const event = `event: activity\ndata: ${JSON.stringify({ id: 7 } as Activity)}\n\n`;
    const answers = [() => new Response(event), () => new Response("{}", { status: 401 })];
    const seen: string[] = [];
    await new Promise<void>((done) => {
      const f = follow(createClient(at, async () => answers.shift()!()), {
        activity: (a) => seen.push(`activity ${a.id}`),
        state: (s) => {
          seen.push(s);
          if (s === "lost") setTimeout(() => f.retry());
          if (s === "denied") done();
        },
      });
    });
    expect(seen).toEqual(["live", "activity 7", "lost", "denied"]);
  });
});
