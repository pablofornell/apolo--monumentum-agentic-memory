// What a person does in the browser. The selectors are those of `ui/scripts`.
import { expect, type Locator, type Page } from "@playwright/test";
import type { Memory } from "./memory.ts";

/** Opens the app with the link that has the key, then goes to a view without a new load. */
export async function openApp(page: Page, memory: Memory, hash = "#/home"): Promise<void> {
  await page.goto(`${memory.url}/#key=${memory.owner}`);
  await expect(page.locator(".app")).toBeVisible();
  await expect(page.locator(".link-state")).toHaveAttribute("data-state", "live");
  if (hash !== "#/home") await visit(page, hash);
}
export const visit = (page: Page, hash: string) => page.evaluate((h) => void (location.hash = h), hash);

export const button = (scope: Page | Locator, name: string) => scope.getByRole("button", { name, exact: true }).first();
export const toast = (page: Page, text: string | RegExp) => page.locator(".toast", { hasText: text }).first();
export const row = (page: Page, title: string) => page.locator(".entry-row", { hasText: title }).first();
export const treeRow = (page: Page, title: string) => page.locator(".tree-row", { hasText: title }).first();

/** Marks the document, so that a later check can tell that it was not loaded again. */
export const markDocument = (page: Page) => page.evaluate(() => void ((window as any).__sameDocument = true));
export const expectSameDocument = async (page: Page) => expect(await page.evaluate(() => (window as any).__sameDocument)).toBe(true);

export const graphSettled = (page: Page) =>
  page.waitForFunction(() => document.querySelector<HTMLElement>(".graph-over")?.dataset.still === "true" && !document.querySelector(".graph-busy"), null, { timeout: 40_000 });

/** A picture of the view, after its data came and its movements ended. */
export async function shot(page: Page, name: string): Promise<void> {
  await expect(page.locator(".loading")).toHaveCount(0);
  await page.evaluate(async () => {
    await document.fonts.ready;
    const moving = document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity);
    await Promise.all(moving.map((a) => a.finished.catch(() => {})));
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  });
  await page.screenshot({ path: `test-results/shots/${name}.png` });
}
