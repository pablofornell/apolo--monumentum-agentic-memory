// Everything that is only for the desktop window (Tauri). A browser never loads the Tauri packages.
import type { Endpoint } from "./api/client";

export const isDesktop = "__TAURI_INTERNALS__" in globalThis;

const invoke = async <T>(command: string, args?: Record<string, unknown>) => (await import("@tauri-apps/api/core")).invoke<T>(command, args);
const appWindow = async () => (await import("@tauri-apps/api/window")).getCurrentWindow();

/** The server in this process, and the key of the owner. */
export const desktopConnection = () => invoke<Endpoint>("connection");

/** Opens a web address in the browser of the system. */
export function openExternal(url: string) {
  if (isDesktop) void invoke("open_url", { url });
  else window.open(url, "_blank", "noopener,noreferrer");
}
/** The window itself cannot open a link to another host, so all links go through the app. */
export function bindExternalLinks() {
  if (!isDesktop) return;
  addEventListener("click", (e) => {
    const link = (e.target as Element | null)?.closest?.("a[href]");
    const href = link?.getAttribute("href") ?? "";
    if (!/^(https?|mailto):/i.test(href)) return;
    e.preventDefault();
    openExternal(href);
  });
}

export const windowActions = {
  minimise: async () => (await appWindow()).minimize(),
  maximise: async () => (await appWindow()).toggleMaximize(),
  close: async () => (await appWindow()).close(),
};

/**
 * Moves the window with a bar. The drag starts after 4 px: a drag from the first press makes the window manager of
 * Linux take the pointer, and then the next click on a button of the bar is lost.
 */
export const dragBar = {
  onMouseDown(e: MouseEvent & { currentTarget: Element }) {
    if (e.button !== 0 || e.target !== e.currentTarget || e.detail > 1) return;
    const { screenX, screenY } = e;
    const stop = () => {
      removeEventListener("mousemove", move);
      removeEventListener("mouseup", stop);
    };
    const move = (m: MouseEvent) => {
      if (Math.hypot(m.screenX - screenX, m.screenY - screenY) < 4) return;
      stop();
      void appWindow().then((w) => w.startDragging());
    };
    addEventListener("mousemove", move);
    addEventListener("mouseup", stop);
  },
  onDblClick(e: MouseEvent & { currentTarget: Element }) {
    if (e.target === e.currentTarget) void windowActions.maximise();
  },
};
