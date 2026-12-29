// The menu of the select boxes and of the "more" buttons. A modal `<dialog>` is above all other things and gives the focus back.
import { createEffect, createSignal, For, Show } from "solid-js";
import { Icon, type IconName } from "./icons";

export interface MenuItem {
  label: string;
  icon?: IconName;
  aside?: string;
  checked?: boolean;
  disabled?: boolean;
  danger?: boolean;
  run(): void;
}
/** `null` is a line. */
export type MenuEntry = MenuItem | null;
const [menu, setMenu] = createSignal<{ at: DOMRect; items: MenuEntry[]; label: string } | null>(null);

export const openMenu = (at: Element, items: MenuEntry[], label: string) => setMenu({ at: at.getBoundingClientRect(), items, label });

export function MenuHost() {
  let dialog!: HTMLDialogElement;
  const [active, setActive] = createSignal(-1);
  const usable = (i: number) => {
    const x = menu()?.items[i];
    return !!x && !x.disabled;
  };
  const close = (item?: MenuItem) => {
    dialog.close();
    setMenu(null);
    item?.run();
  };
  createEffect(() => {
    const m = menu();
    if (!m) return;
    dialog.showModal();
    setActive(Math.max(m.items.findIndex((x) => x?.checked), m.items.findIndex((_, i) => usable(i))));
    // The size is known now: below the button if there is room, else above.
    const { width, height } = dialog.getBoundingClientRect();
    const below = m.at.bottom + 4 + height <= innerHeight - 8;
    dialog.style.left = `${Math.max(8, Math.min(m.at.left, innerWidth - width - 8))}px`;
    dialog.style.top = `${below ? m.at.bottom + 4 : Math.max(8, m.at.top - height - 4)}px`;
    dialog.style.minWidth = `${Math.min(m.at.width, 340)}px`;
    dialog.querySelector(".active")?.scrollIntoView({ block: "nearest" });
  });
  const choose = (i: number) => {
    setActive(i);
    dialog.querySelector(`[data-i="${i}"]`)?.scrollIntoView({ block: "nearest" });
  };
  let typed = "";
  let timer = 0;
  const onKey = (e: KeyboardEvent) => {
    const items = menu()!.items;
    const step = { ArrowDown: 1, ArrowUp: -1, Home: 1, End: -1 }[e.key];
    if (step) {
      let i = e.key === "Home" ? -1 : e.key === "End" ? items.length : active();
      do i = (i + step + items.length) % items.length;
      while (!usable(i));
      choose(i);
    } else if (e.key === "Enter" || e.key === " ") {
      const x = items[active()];
      if (x && !x.disabled) close(x);
    } else if (e.key === "Tab") close();
    else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey) {
      typed += e.key.toLowerCase();
      clearTimeout(timer);
      timer = window.setTimeout(() => (typed = ""), 600);
      const at = (fits: (label: string) => boolean) => items.findIndex((x, n) => usable(n) && fits(x!.label.toLowerCase()));
      const start = at((l) => l.startsWith(typed));
      const i = start >= 0 ? start : at((l) => l.includes(typed));
      if (i >= 0) choose(i);
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };
  return (
    <dialog
      ref={dialog}
      class="menu"
      role="menu"
      aria-label={menu()?.label}
      aria-activedescendant={active() >= 0 ? `menu-${active()}` : undefined}
      onCancel={(e) => (e.preventDefault(), close())}
      onKeyDown={onKey}
      onPointerDown={(e) => {
        const b = dialog.getBoundingClientRect();
        if (e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom) close();
      }}
    >
      <For each={menu()?.items}>
        {(x, i) => (
          <Show when={x} fallback={<hr />}>
            {(item) => (
              <div
                id={`menu-${i()}`}
                data-i={i()}
                class="menu-item"
                classList={{ active: active() === i(), danger: item().danger }}
                role={item().checked === undefined ? "menuitem" : "menuitemradio"}
                aria-checked={item().checked}
                aria-disabled={item().disabled}
                onPointerMove={() => usable(i()) && setActive(i())}
                onClick={() => usable(i()) && close(item())}
              >
                <Show when={menu()!.items.some((y) => y?.checked !== undefined || y?.icon)}>
                  <span class="menu-icon">
                    <Show when={item().checked}><Icon name="check" size={11} /></Show>
                    <Show when={item().icon}>{(n) => <Icon name={n()} size={13} />}</Show>
                  </span>
                </Show>
                <span class="menu-label">{item().label}</span>
                <Show when={item().aside}><span class="menu-aside">{item().aside}</span></Show>
              </div>
            )}
          </Show>
        )}
      </For>
    </dialog>
  );
}
