// Where the person was before the view of the workspaces. The choice, and Escape, bring them back there.
import { createEffect, createSignal, on } from "solid-js";
import type { Route } from "../lib/route";
import { go, route } from "../state/app";

const [came, setCame] = createSignal<Route | null>(null);
export { came };
/** Runs in the frame. A new frame is a new memory, so nothing of the old one stays. */
export function rememberWay() {
  setCame(null);
  createEffect(on(route, (r, before) => void (r.view === "workspaces" && before && before.view !== "workspaces" && setCame(before))));
}
/** In the place of the view of the workspaces, so that "back" does not open it again. */
export function goTo(r: Route) {
  go(r.view, r.id, r.params, { replace: true });
  // As with a dialog: the focus goes back to what opened it, if the next view does not take it.
  setTimeout(() => (document.activeElement === document.body || !document.activeElement) && document.querySelector<HTMLElement>(".rail-workspace")?.focus({ preventScroll: true }));
}
export const goBack = () => goTo(came() ?? { view: "home", id: null, params: {} });
