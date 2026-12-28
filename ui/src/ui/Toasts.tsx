import { createEffect, createSignal, For, on, onCleanup, Show } from "solid-js";
import { Icon } from "./icons";

interface Toast {
  id: number;
  text: string;
  tone: "info" | "error";
  action?: { label: string; run(): void };
}
const [toasts, setToasts] = createSignal<Toast[]>([]);
let next = 1;
const drop = (id: number) => setToasts((l) => l.filter((x) => x.id !== id));

export function toast(text: string, more: { tone?: Toast["tone"]; action?: Toast["action"] } = {}) {
  const id = next++;
  setToasts((l) => [...l.slice(-2), { id, text, tone: more.tone ?? "info", action: more.action }]);
}

/** The time of a message stops while a person points at it or has the focus in it. */
function Item(props: { x: Toast }) {
  const { x } = props;
  const [over, setOver] = createSignal(false);
  const [inside, setInside] = createSignal(false);
  let left = x.tone === "error" ? 10_000 : x.action ? 7000 : 4000;
  createEffect(on(() => over() || inside(), (held) => {
    if (held) return;
    const start = Date.now();
    const timer = setTimeout(drop, left, x.id);
    onCleanup(() => {
      clearTimeout(timer);
      // There is always time to move the pointer or the focus back.
      left = Math.max(2000, left - (Date.now() - start));
    });
  }));
  return (
    <div class="toast" classList={{ error: x.tone === "error" }} onPointerEnter={() => setOver(true)} onPointerLeave={() => setOver(false)} onFocusIn={() => setInside(true)} onFocusOut={(e) => setInside(e.currentTarget.contains(e.relatedTarget as Node | null))}>
      <span>{x.text}</span>
      <Show when={x.action}>
        {(a) => <button type="button" class="text-button" onClick={() => (drop(x.id), a().run())}>{a().label}</button>}
      </Show>
      <button type="button" class="icon-button" aria-label="Close the message" onClick={() => drop(x.id)}><Icon name="close" size={10} /></button>
    </div>
  );
}

export function ToastHost() {
  let host!: HTMLDivElement;
  // A popover is above the modal dialogs, if it opens after them.
  createEffect(() => {
    const some = toasts().length > 0;
    // Not with the focus inside: hiding would throw it away.
    if (some && host.matches(":popover-open") && host.contains(document.activeElement)) return;
    if (host.matches(":popover-open")) host.hidePopover();
    if (some) host.showPopover();
  });
  return (
    <div ref={host} class="toasts" popover="manual" role="status" aria-live="polite">
      <For each={toasts()}>
        {(x) => <Item x={x} />}
      </For>
    </div>
  );
}
