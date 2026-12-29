// The size of the interface in the desktop app: the zoom of its page. All parts follow, also the layout for a small
// window. A browser has its own zoom and its own keys for it, so nothing of this runs there.
import { createEffect, createRoot, createSignal, on } from "solid-js";
import { isDesktop, onWindowMoved, windowRoom, zoomPage } from "../desktop";
import { fitting, SIZES, sizeFor, sizeKey, stepSize, wheelSteps } from "../lib/size";
import { setSettings, settings } from "./settings";

/** The size for the present screen, if the person does not choose one. */
export const [automaticSize, setAutomatic] = createSignal(1);
/** The size that is on the screen. */
export const [shownSize, setShown] = createSignal(1);
/** Real pixels for each pixel of the page. */
const [hidden, setHidden] = createSignal(1);
/**
 * For the canvases. WebKit on Linux does not tell the zoom of the page in `devicePixelRatio` in all versions, so the
 * desktop app calculates it.
 */
export const pixelRatio = () => (isDesktop ? hidden() : devicePixelRatio || 1);

/** What the note on the screen says, for a moment after a change by the person. */
export const [sizeNote, setSizeNote] = createSignal<{ size: number; end?: string } | null>(null);
let noteTimer = 0;
function note(size: number, end?: string) {
  setSizeNote({ size, end });
  clearTimeout(noteTimer);
  noteTimer = window.setTimeout(setSizeNote, 1600, null);
}

const wanted = () => (SIZES.includes(settings.size) ? settings.size : automaticSize());
/** The window of the last measure, without any zoom. `null` before the first one. */
let room: { width: number; height: number } | null = null;
/** The scale of the system, and the zoom that WebKit on Linux gives the page for the text size of the system. */
let factor = 1;
let text = 1;
const onWebKitGtk = /Linux/.test(navigator.userAgent) && /AppleWebKit/.test(navigator.userAgent) && !/Chrom|Android/.test(navigator.userAgent);

async function zoom(size: number) {
  const before = shownSize();
  const tell = (s: number) => {
    setShown(s);
    setHidden(factor * s * text);
  };
  // First, because the page measures itself while the zoom changes.
  tell(size);
  await zoomPage(size).catch((e: unknown) => {
    tell(before);
    throw e;
  });
}

/** Looks at the screen and the window, and gives the page its size. */
async function look() {
  // The window without any zoom. It does not depend on our own size, so the two cannot chase each other.
  const at = await windowRoom();
  if (!at.width || !at.height) return;
  factor = at.factor;
  // A window that is not drawn yet has no width inside: the text size stays as it was.
  if (onWebKitGtk && innerWidth) {
    text = Math.round((at.width / innerWidth / shownSize()) * 100) / 100;
    // The whole pixels of `innerWidth` make a small error.
    if (Math.abs(text - 1) < 0.03) text = 1;
  }
  if (at.screen) setAutomatic(sizeFor(at.screen, factor, text));
  room = { width: at.width / text, height: at.height / text };
  const size = fitting(wanted(), room.width, room.height);
  if (size !== shownSize()) await zoom(size);
  else setHidden(factor * size * text);
}

// One after the other: a measure during a change is wrong.
let last = Promise.resolve();
const next = (run: () => Promise<unknown>) =>
  (last = last.then(run).then(
    () => {},
    (e: unknown) => console.warn("The size of the interface did not change:", e),
  ));
export const measure = () => next(look);

/** One step larger or smaller, or 0: back to the automatic size. */
export function changeSize(by: 1 | -1 | 0) {
  if (!room) return;
  if (by === 0) {
    setSettings("size", 0);
    return note(fitting(automaticSize(), room.width, room.height), "automatic");
  }
  // From the size that comes in a moment, so that quick steps add up.
  const from = fitting(wanted(), room.width, room.height);
  const to = stepSize(from, by, room.width, room.height);
  if (to === null) return note(from, by < 0 ? "the smallest size" : from === SIZES.at(-1) ? "the largest size" : "the largest size for this window");
  setSettings("size", to);
  note(to);
}

/** Ctrl and `+`, `-` or `0`, and Ctrl and the wheel, as in a browser. They work in all views and dialogs. */
function listen() {
  /** A touchpad sends a pinch as a wheel with `ctrlKey`. In the graph, that zooms the graph. */
  let held = false;
  addEventListener("keydown", (e) => {
    if (e.key === "Control" || e.key === "Meta") held = true;
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    const by = sizeKey(e.key);
    if (by === null) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    changeSize(by);
  }, true);
  addEventListener("keyup", (e) => (e.key === "Control" || e.key === "Meta") && (held = false), true);
  addEventListener("blur", () => (held = false));
  const steps = wheelSteps();
  addEventListener("wheel", (e) => {
    if (!(e.ctrlKey || e.metaKey) || (!held && (e.target as Element | null)?.closest?.(".graph"))) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const by = steps(e.deltaY, e.deltaMode, e.timeStamp);
    if (by) changeSize(by);
  }, { capture: true, passive: false });
}

/** Sets the size before the first view, then follows the setting, the window and its screen. */
export async function startScale() {
  listen();
  // After a reload of the page, the window still has the zoom from before.
  void next(() => zoom(1));
  await measure();
  createRoot(() => createEffect(on(() => settings.size, () => void measure(), { defer: true })));
  let timer = 0;
  const later = () => {
    clearTimeout(timer);
    timer = window.setTimeout(() => void measure(), 150);
  };
  addEventListener("resize", later);
  // To another screen. Wayland does not tell a window its place, so the focus after the move helps there.
  addEventListener("focus", later);
  void onWindowMoved(later).catch(() => {});
}
