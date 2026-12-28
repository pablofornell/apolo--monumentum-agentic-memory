// Server-sent events through `fetch`: `EventSource` cannot send the key in a header.
import type { Client } from "./client";
import { ApiError } from "./client";
import type { Activity } from "./types";

/** Cuts a stream of text into events. A line or an event can arrive in many parts. */
export function eventParser(emit: (event: string, data: string) => void): (chunk: string) => void {
  let rest = "";
  let name = "";
  let data: string[] = [];
  return (chunk) => {
    rest += chunk;
    for (;;) {
      const m = /\r\n|\n|\r(?!$)/.exec(rest);
      if (!m) return;
      const line = rest.slice(0, m.index);
      rest = rest.slice(m.index + m[0].length);
      if (!line) {
        if (data.length) emit(name || "message", data.join("\n"));
        name = "";
        data = [];
      } else if (line[0] !== ":") {
        const at = line.indexOf(":");
        const field = at < 0 ? line : line.slice(0, at);
        const value = at < 0 ? "" : line.slice(at + 1).replace(/^ /, "");
        if (field === "event") name = value;
        else if (field === "data") data.push(value);
      }
    }
  };
}

/** Waiting time before the next try: 0.5 s, 1, 2, 4 … 20 s, with some chance so that clients do not come all at once. */
export const backoff = (tries: number, chance = Math.random()) => Math.round(Math.min(20_000, 500 * 2 ** Math.min(tries, 10)) * (0.75 + chance * 0.5));

export type LinkState = "live" | "lost" | "denied";

/** The server writes at least each 15 s. After this time without a byte the connection is dead, also if the system does not say it. */
export const SILENCE = 40_000;

/** Stays connected until `stop`. `state("live")` runs after each new connection: something can be missing since the last one. */
export function follow(client: Client, on: { activity(a: Activity): void; state(s: LinkState): void }) {
  let over = false;
  let wake: (() => void) | null = null;
  let one: AbortController | null = null;
  let hurry = false;
  const pause = (ms: number) =>
    new Promise<void>((done) => {
      const timer = setTimeout(() => wake?.(), ms);
      wake = () => ((wake = null), clearTimeout(timer), done());
    });
  void (async () => {
    let tries = 0;
    while (!over) {
      const mine = (one = new AbortController());
      let dog: ReturnType<typeof setTimeout> | undefined;
      const fed = () => {
        clearTimeout(dog);
        dog = setTimeout(() => mine.abort(), SILENCE);
      };
      try {
        fed();
        const reader = (await client.events(mine.signal)).getReader();
        mine.signal.addEventListener("abort", () => void reader.cancel().catch(() => {}), { once: true });
        if (mine.signal.aborted) throw new ApiError("offline", "The connection ended.");
        tries = 0;
        on.state("live");
        const decoder = new TextDecoder();
        const parse = eventParser((event, data) => {
          if (event !== "activity") return;
          try {
            on.activity(JSON.parse(data) as Activity);
          } catch {
            // One bad event must not end the stream.
          }
        });
        for (;;) {
          fed();
          const { done, value } = await reader.read();
          if (done || mine.signal.aborted) break;
          parse(decoder.decode(value, { stream: true }));
        }
      } catch (e) {
        if (!over && e instanceof ApiError && (e.status === 401 || e.status === 403)) return on.state("denied");
      } finally {
        clearTimeout(dog);
      }
      if (over) return;
      on.state("lost");
      if (!hurry) await pause(backoff(tries++));
      hurry = false;
    }
  })();
  return {
    stop() {
      over = true;
      one?.abort();
      wake?.();
    },
    /** Try now, if it waits for the next try. */
    retry: () => wake?.(),
    /** A new connection now, also if the present one looks good: for example when the computer is back on the network. */
    renew() {
      if (wake) return wake();
      hurry = true;
      one?.abort();
    },
  };
}
