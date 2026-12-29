// One tooltip for all elements with `data-tip`. It comes after a short wait, or with the focus of the keyboard.
import { createSignal, onCleanup, onMount, Show } from "solid-js";

export function TooltipHost() {
  let box!: HTMLDivElement;
  const [tip, setTip] = createSignal<{ text: string; keys?: string } | null>(null);
  let timer = 0;
  let on: Element | null = null;
  const hide = () => {
    clearTimeout(timer);
    on = null;
    if (box.matches(":popover-open")) box.hidePopover();
    setTip(null);
  };
  const show = (el: HTMLElement) => {
    if (!el.isConnected || !el.dataset.tip) return;
    setTip({ text: el.dataset.tip, keys: el.dataset.keys });
    box.showPopover();
    const a = el.getBoundingClientRect();
    const b = box.getBoundingClientRect();
    const above = a.bottom + 6 + b.height > innerHeight - 4;
    box.style.left = `${Math.max(6, Math.min(innerWidth - b.width - 6, a.left + a.width / 2 - b.width / 2))}px`;
    box.style.top = `${above ? a.top - b.height - 6 : a.bottom + 6}px`;
  };
  const over = (e: Event) => {
    const el = (e.target as Element | null)?.closest?.<HTMLElement>("[data-tip]") ?? null;
    if (el === on) return;
    hide();
    // Focus that comes from nowhere is not a step of the person: a view gave it back, or the window did.
    if (!el || (e.type === "focusin" && (!el.matches(":focus-visible") || !(e as FocusEvent).relatedTarget))) return;
    on = el;
    timer = window.setTimeout(show, e.type === "focusin" ? 150 : 450, el);
  };
  onMount(() => {
    const quit = new AbortController();
    const o = { capture: true, passive: true, signal: quit.signal };
    addEventListener("pointerover", over, o);
    addEventListener("focusin", over, o);
    for (const t of ["pointerdown", "keydown", "wheel", "blur"]) addEventListener(t, hide, o);
    onCleanup(() => quit.abort());
  });
  return (
    <div ref={box} class="tooltip" popover="manual" role="tooltip">
      {tip()?.text}
      <Show when={tip()?.keys}><kbd>{tip()!.keys}</kbd></Show>
    </div>
  );
}
