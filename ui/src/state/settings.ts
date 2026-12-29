import { createEffect, createSignal } from "solid-js";
import { createStore } from "solid-js/store";

export interface Settings {
  ground: "system" | "basalt" | "marble" | "slate";
  /** The size of the text. 1 is 100%. */
  scale: number;
  /** Desktop only: the size of the whole interface. 0 is automatic, 1 is 100%. See `state/scale.ts`. */
  size: number;
  motion: "system" | "reduced";
  /** The workspace in view. `null`: all. */
  workspace: string | null;
}
const KEY = "monumentum.settings";
const DEFAULTS: Settings = { ground: "system", scale: 1, size: 0, motion: "system", workspace: null };

export function readJson<T>(key: string): Partial<T> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(key) ?? "{}");
    return v && typeof v === "object" ? (v as Partial<T>) : {};
  } catch {
    return {};
  }
}
export function writeJson(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Private windows can refuse storage. The app works without it.
  }
}

export const [settings, setSettings] = createStore<Settings>({ ...DEFAULTS, ...readJson<Settings>(KEY) });

const light = matchMedia("(prefers-color-scheme: light)");
const still = matchMedia("(prefers-reduced-motion: reduce)");
const [systemLight, setSystemLight] = createSignal(light.matches);
const [systemStill, setSystemStill] = createSignal(still.matches);
light.addEventListener("change", (e) => setSystemLight(e.matches));
still.addEventListener("change", (e) => setSystemStill(e.matches));

export const ground = () => (settings.ground === "system" ? (systemLight() ? "marble" : "basalt") : settings.ground);
export const reducedMotion = () => settings.motion === "reduced" || systemStill();

export function applySettings() {
  createEffect(() => writeJson(KEY, { ...settings }));
  createEffect(() => {
    const root = document.documentElement;
    root.dataset.ground = ground();
    root.style.setProperty("--k", String(settings.scale));
    if (reducedMotion()) root.dataset.motion = "reduced";
    else delete root.dataset.motion;
  });
}
