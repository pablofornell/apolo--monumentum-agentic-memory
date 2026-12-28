// The colours of the data for a canvas. They come from `tokens.css`, so there is one list only.
import { ENTRY_TYPES } from "../api/types";

export type Rgb = [number, number, number];
export interface Colours {
  bg: Rgb;
  ink: Rgb;
  light: boolean;
  type(type: string): Rgb;
  /** A colour for the group with this number. After the seven colours, all groups are grey: more colours are not readable. */
  group(i: number): Rgb;
}
export const mix = (a: Rgb, b: Rgb, t: number): Rgb => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
export const css = (c: Rgb, alpha = 1) => `rgb(${c.map(Math.round).join(" ")} / ${alpha})`;

export function readColours(): Colours {
  const style = getComputedStyle(document.documentElement);
  const read = (name: string): Rgb => {
    const hex = style.getPropertyValue(name).trim().slice(1);
    return [0, 2, 4].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) || 0) as Rgb;
  };
  const ink = read("--ink");
  const bg = read("--bg");
  const types = new Map<string, Rgb>([...ENTRY_TYPES.map((t): [string, Rgb] => [t, read(`--t-${t}`)]), ["page", ink]]);
  const groups = (["decision", "lesson", "note", "fact", "correction", "preference", "attempt"] as const).map((t) => types.get(t)!);
  return { bg, ink, light: bg[0] > 128, type: (t) => types.get(t) ?? ink, group: (i) => groups[i] ?? mix(bg, ink, 0.45) };
}
