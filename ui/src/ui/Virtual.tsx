// A list of rows with one fixed height: only the rows in view are in the page, and nothing is measured.
import { createEffect, createMemo, createSignal, For, type JSX, on, onCleanup, onMount } from "solid-js";
import { settings } from "../state/settings";

export interface VirtualProps {
  label: string;
  id: string;
  count: number;
  /** In pixels at a text size of 100%. */
  height: number;
  active: number;
  onActive(i: number, how: "key" | "pointer"): void;
  onOpen?(i: number): void;
  onRange?(from: number, to: number): void;
  /** A different element moves `active`, for example a search box above the list: the list keeps it in view. */
  follow?: boolean;
  /** A new value starts at the top again. */
  reset?: unknown;
  children(i: number): JSX.Element;
}
export function Virtual(props: VirtualProps) {
  let box!: HTMLDivElement;
  const [top, setTop] = createSignal(0);
  const [room, setRoom] = createSignal(800);
  const row = () => Math.round(props.height * settings.scale);
  const from = createMemo(() => Math.max(0, Math.floor(top() / row()) - 6));
  const to = createMemo(() => Math.min(props.count, Math.ceil((top() + room()) / row()) + 6));
  const rows = createMemo(() => Array.from({ length: Math.max(0, to() - from()) }, (_, i) => from() + i));
  onMount(() => {
    const seen = new ResizeObserver(([e]) => setRoom(e!.contentRect.height));
    seen.observe(box);
    onCleanup(() => seen.disconnect());
  });
  createEffect(() => props.onRange?.(from(), Math.max(from(), to() - 1)));
  const reset = createMemo(() => props.reset);
  createEffect(on(reset, () => (box.scrollTop = 0), { defer: true }));
  const show = (i: number) => {
    const h = row();
    if (i * h < box.scrollTop) box.scrollTop = i * h;
    else if ((i + 1) * h > box.scrollTop + box.clientHeight) box.scrollTop = (i + 1) * h - box.clientHeight;
  };
  createEffect(on([() => props.active, () => props.count, room, reset], ([i]) => props.follow && i >= 0 && show(i)));
  const onKey = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey || !props.count) return;
    const page = Math.max(1, Math.floor(room() / row()) - 1);
    const last = props.count - 1;
    // Nothing is chosen, or it is not in the list: the keys start where the person looks.
    const at = props.active >= 0 ? props.active : Math.ceil(box.scrollTop / row()) - 1;
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, j: at + 1, k: at - 1, PageDown: at + page, PageUp: at - page, Home: 0, End: last }[e.key];
    if (to !== undefined) {
      const i = Math.max(0, Math.min(last, to));
      show(i);
      props.onActive(i, "key");
    } else if (e.key === "Enter" && !e.shiftKey && props.active >= 0) props.onOpen?.(props.active);
    else return;
    e.preventDefault();
  };
  return (
    <div
      ref={box}
      id={props.id}
      class="virtual"
      role="listbox"
      tabindex="0"
      aria-label={props.label}
      aria-activedescendant={props.active >= 0 ? `${props.id}-${props.active}` : undefined}
      onScroll={() => setTop(box.scrollTop)}
      onKeyDown={onKey}
    >
      <div class="virtual-space" style={{ height: `${props.count * row()}px` }}>
        <For each={rows()}>
          {(i) => (
            <div
              id={`${props.id}-${i}`}
              class="virtual-row"
              role="option"
              aria-selected={props.active === i}
              aria-setsize={props.count}
              aria-posinset={i + 1}
              style={{ transform: `translateY(${i * row()}px)`, height: `${row()}px` }}
              onClick={() => {
                props.onActive(i, "pointer");
                props.onOpen?.(i);
              }}
            >
              {props.children(i)}
            </div>
          )}
        </For>
      </div>
    </div>
  );
}
