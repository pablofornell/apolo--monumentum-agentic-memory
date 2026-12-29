import { Show } from "solid-js";
import { sizeNote } from "../state/scale";

/** The size of the interface, for a moment after the person changes it. */
export const SizeNote = () => (
  <div class="size-note" role="status">
    <Show when={sizeNote()}>{(n) => <p><b>{Math.round(n().size * 100)}%</b><Show when={n().end}><span>{n().end}</span></Show></p>}</Show>
  </div>
);
