// The size of the interface in the desktop app: rules without a window. `state/scale.ts` uses them.

/** The sizes under 1 are for the person only: the automatic size is never below 1. */
export const SIZES: readonly number[] = [0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];

/** The space that the interface needs. It is also `minWidth` and `minHeight` in `apps/desktop/tauri.conf.json`. */
export const SMALLEST = { width: 960, height: 600 };

/**
 * The size that a screen needs. If the system enlarges the applications, the person already chose a size there.
 * `text` is the text size of the system, which WebKit on Linux gives to the whole page: only the rest is missing.
 */
export function sizeFor(screen: { width: number; height: number }, factor: number, text = 1): number {
  const short = Math.min(screen.width, screen.height);
  if (factor > 1 || short < 1400) return 1;
  const needed = short < 1800 ? 1.25 : short < 2000 ? 1.5 : 1.75;
  return SIZES.findLast((s) => s >= 1 && s * text <= needed) ?? 1;
}

/**
 * The largest size, up to `wanted`, at which the window still has the space that the interface needs.
 * A window that is too small gives 1, or `wanted` if that is smaller.
 */
export const fitting = (wanted: number, width: number, height: number): number =>
  SIZES.findLast((s) => s <= wanted && (s >= 1 || wanted < 1) && s * SMALLEST.width <= width && s * SMALLEST.height <= height) ?? Math.min(wanted, 1);

/** The size after one step from the size on the screen. `null` if there is no next size, or no space for it. */
export function stepSize(from: number, by: 1 | -1, width: number, height: number): number | null {
  const next = by > 0 ? SIZES.find((s) => s > from) : SIZES.findLast((s) => s < from);
  return next !== undefined && (by < 0 || fitting(next, width, height) === next) ? next : null;
}

/** What a key with Ctrl does to the size. All layouts: `+` is a key of its own, or `=` with or without Shift. */
export const sizeKey = (key: string): 1 | -1 | 0 | null => (key === "+" || key === "=" ? 1 : key === "-" || key === "_" ? -1 : key === "0" ? 0 : null);

/**
 * Makes steps of the turns of a wheel. A wheel sends one large number for each notch, a touchpad many small ones.
 * Gives 1 (larger), -1 (smaller) or 0 (not yet).
 */
export function wheelSteps() {
  let sum = 0;
  let last = -Infinity;
  let stepped = -Infinity;
  return (delta: number, mode: number, at: number): 1 | -1 | 0 => {
    if (at - last > 250 || Math.sign(delta) !== Math.sign(sum)) sum = 0;
    last = at;
    sum += delta * (mode === 1 ? 32 : mode === 2 ? 400 : 1);
    if (Math.abs(sum) < 40 || at - stepped < 90) return 0;
    const by = sum < 0 ? 1 : -1;
    sum = 0;
    stepped = at;
    return by;
  };
}
