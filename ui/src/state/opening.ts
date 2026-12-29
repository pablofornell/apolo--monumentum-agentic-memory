// The start of the desktop window. It is hidden behind the banner (`splash.html`) until it has something to show.
import { createEffect, createRoot } from "solid-js";
import { isDesktop, windowReady, windowShown } from "../desktop";
import { index, indexError, phase } from "./app";
import { measure, startScale } from "./scale";
import { ground } from "./settings";

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
/** A page that is not in view draws nothing, so there is a limit. */
const drawn = () => Promise.race([wait(300), new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))]);

/** The first data is there, or a message that a person must read. A slow server does not hold the window for long. */
const filled = () =>
  Promise.race([
    wait(2500),
    new Promise<void>((done) =>
      createRoot((end) =>
        createEffect(() => {
          if (phase() !== "connect" && !index().ready && !indexError()) return;
          done();
          queueMicrotask(end);
        }),
      ),
    ),
  ]);

/** Call it before the first view. Call the result when the connection has an answer, good or bad. */
export function openWindow(): () => void {
  if (!isDesktop) return () => {};
  const { classList } = document.documentElement;
  classList.add("opening");
  const scaled = Promise.race([startScale().catch((e: unknown) => console.warn("The size of the interface did not start:", e)), wait(1500)]);
  // The hidden window can have no screen and no size yet. The page shows only its ground until it has the right zoom.
  void windowShown().then(drawn).then(measure).finally(() => classList.remove("opening"));
  return () => void Promise.all([scaled, filled()]).then(() => windowReady(ground()));
}
