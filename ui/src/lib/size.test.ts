import { describe, expect, it } from "vitest";
import conf from "../../../apps/desktop/tauri.conf.json";
import { fitting, SIZES, sizeFor, sizeKey, SMALLEST, stepSize, wheelSteps } from "./size";

describe("the size of the interface", () => {
  it("follows the pixels of the screen", () => {
    const on = (width: number, height: number, factor = 1, text = 1) => sizeFor({ width, height }, factor, text);
    expect(on(1920, 1080)).toBe(1);
    expect(on(1920, 1200)).toBe(1);
    expect(on(2560, 1440)).toBe(1.25);
    expect(on(3440, 1440)).toBe(1.25);
    expect(on(3840, 2160)).toBe(1.75);
    expect(on(2160, 3840), "upright").toBe(1.75);
    expect(on(3840, 2160, 2), "the system enlarges").toBe(1);
    expect(on(3840, 2160, 1, 1.5), "large text of the system").toBe(1.1);
    expect(on(2560, 1440, 1, 1.5)).toBe(1);
  });
  it("leaves the interface the space that it needs", () => {
    expect(fitting(1.75, 3840, 2130)).toBe(1.75);
    expect(fitting(1.75, 1440, 900)).toBe(1.5);
    expect(fitting(2, 1000, 640)).toBe(1);
    expect(fitting(2, 500, 300), "a window that is too small").toBe(1);
    expect(fitting(0.8, 500, 300)).toBe(0.8);
    for (const wanted of SIZES)
      for (let w = SMALLEST.width; w < 4000; w += 97) {
        const size = fitting(wanted, w, (w * 9) / 14);
        expect(w / size).toBeGreaterThanOrEqual(SMALLEST.width);
      }
  });
  it("goes in steps, and stops at the ends", () => {
    expect(stepSize(1, 1, 3000, 2000)).toBe(1.1);
    expect(stepSize(1.25, -1, 3000, 2000)).toBe(1.1);
    expect(stepSize(2, 1, 9000, 9000)).toBeNull();
    expect(stepSize(0.8, -1, 9000, 9000)).toBeNull();
    expect(stepSize(1, 1, 1000, 640), "no space").toBeNull();
    expect(stepSize(1, -1, 1000, 640)).toBe(0.9);
  });
  it("is the smallest size of the window", () => {
    const main = conf.app.windows.find((w) => w.label === "main")!;
    expect({ width: main.minWidth, height: main.minHeight }).toEqual(SMALLEST);
  });
  it("knows the keys", () => {
    expect(["+", "=", "-", "_", "0", "k"].map(sizeKey)).toEqual([1, 1, -1, -1, 0, null]);
  });
  it("makes one step of a notch, and one of many small turns", () => {
    const wheel = wheelSteps();
    expect(wheel(-53, 0, 1000)).toBe(1);
    expect(wheel(-53, 0, 1020), "too soon").toBe(0);
    expect(wheel(3, 1, 2000)).toBe(-1);
    expect([10, 10, 10, 10].map((d, i) => wheel(d, 0, 3000 + i * 16))).toEqual([0, 0, 0, -1]);
    expect(wheel(30, 0, 4000)).toBe(0);
    expect(wheel(30, 0, 5000), "a pause starts again").toBe(0);
    expect(wheel(-30, 0, 5010), "the other way starts again").toBe(0);
  });
});
