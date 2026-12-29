// How much room there is: the window, a media query and one element, as signals.
import { createSignal, onCleanup, onMount } from "solid-js";

const [windowSize, setWindowSize] = createSignal({ width: innerWidth, height: innerHeight });
addEventListener("resize", () => setWindowSize({ width: innerWidth, height: innerHeight }));
export { windowSize };

/** For what CSS cannot do alone, for example a part that has a different place on a wide window. */
export function media(query: string): () => boolean {
  const m = matchMedia(query);
  const [on, setOn] = createSignal(m.matches);
  const follow = () => setOn(m.matches);
  m.addEventListener("change", follow);
  onCleanup(() => m.removeEventListener("change", follow));
  return on;
}
/** The widths of `styles/`: more than one column of context, and room for two texts. */
export const WIDE = "(min-width: 1660px)";
export const VAST = "(min-width: 1900px)";

/** The height inside an element. It must not depend on what is in the element, or the two chase each other. */
export function heightOf(el: () => HTMLElement): () => number {
  const [height, setHeight] = createSignal(0);
  onMount(() => {
    const seen = new ResizeObserver(([e]) => setHeight(e!.contentRect.height));
    seen.observe(el());
    onCleanup(() => seen.disconnect());
  });
  return height;
}
