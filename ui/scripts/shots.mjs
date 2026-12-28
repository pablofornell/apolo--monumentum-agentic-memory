// Pictures of all views against the mock: `npm run shots`, or `npm run shots -- graph` for the views with this name.
import { mkdir, writeFile } from "node:fs/promises";
import { chromium } from "@playwright/test";
import { serve } from "./serve.mjs";

const out = new URL("../test-results/shots/", import.meta.url).pathname;
const want = process.argv.slice(2);
const { base, close } = await serve();
await mkdir(out, { recursive: true });

const SIZES = { wide: [1440, 900], mid: [1024, 700], phone: [390, 844] };
const text = (page, sel, t) => page.locator(sel, { hasText: t }).first().click();
/** name, hash, what to do before the picture, and the mode of the mock. */
const VIEWS = [
  ["home", "#/home"],
  ["home-one", "#/home", async (p) => pick(p, "atlas-api")],
  ["empty", "#/home", null, "empty"],
  ["empty-graph", "#/graph", null, "empty"],
  ["error", "#/home", null, "error"],
  ["error-journal", "#/journal", null, "error"],
  ["busy", "#/journal", null, "busy"],
  ["connect", "#/home", null, "denied"],
  ["offline", "#/home", null, "offline"],
  ["graph", "#/graph"],
  ["graph-peek", "#/graph", async (p) => { await find(p, "connection pool"); await settle(p); }],
  ["graph-clusters", "#/graph?form=clusters"],
  ["graph-types", "#/graph?form=clusters&group=type&by=worth"],
  ["graph-time", "#/graph?form=time"],
  ["graph-list", "#/graph", async (p) => { await p.getByLabel("The same items as a list").click(); await settle(p); }],
  ["graph-large", "#/graph", async (p) => { await p.waitForTimeout(6000); await settle(p); }, "large"],
  ["graph-large-time", "#/graph?form=time", async (p) => { await p.waitForTimeout(6000); await settle(p); }, "large"],
  ["graph-large-clusters", "#/graph?form=clusters", async (p) => { await p.waitForTimeout(6000); await settle(p); }, "large"],
  ["home-large", "#/home", null, "large"],
  ["knowledge", "#/knowledge"],
  ["page", "#/knowledge", (p) => text(p, ".tree-row", "Size of the connection")],
  ["page-limits", "#/knowledge", (p) => text(p, ".tree-row", "Rate limits")],
  ["page-revision", "#/knowledge", async (p) => { await text(p, ".tree-row", "Size of the connection"); await p.locator(".revisions button").first().click(); }],
  ["outdated", "#/knowledge", (p) => text(p, ".tree-row", "When backups run")],
  ["outdated-edit", "#/knowledge", async (p) => { await text(p, ".tree-row", "outdated"); await p.getByRole("button", { name: "Edit with the correction" }).click(); await p.locator(".cm-content").waitFor(); }],
  ["source-deleted", "#/knowledge", (p) => p.evaluate(() => void (location.hash = `#/knowledge/${mock.db.pages.find((x) => x.address === "secrets/rotation").id}`))],
  ["delete-menu", "#/journal", async (p) => { await p.locator(".entry-row").first().click(); await p.getByRole("button", { name: "More actions" }).click(); await p.keyboard.press("End"); }],
  ["delete-entry", "#/journal?type=fact", async (p) => { await openTitle(p, "The NAS runs its own jobs at 03:00"); await remove(p); }],
  ["delete-entry-free", "#/journal?type=note", async (p) => { await p.locator(".entry-row").first().click(); await remove(p); }],
  ["delete-page", "#/knowledge", async (p) => { await text(p, ".tree-row", "Size of the connection"); await remove(p); }],
  ["delete-workspace", "#/settings/atlas-api", async (p) => { await p.getByRole("button", { name: "Delete the workspace" }).click(); await p.locator("dialog input").fill("atlas-ap"); }],
  ["delete-workspace-ready", "#/settings/atlas-api", async (p) => { await p.getByRole("button", { name: "Delete the workspace" }).click(); await p.locator("dialog input").fill("atlas-api"); }],
  ["settings-delete", "#/settings/atlas-api", (p) => p.getByRole("button", { name: "Delete the workspace" }).scrollIntoViewIfNeeded()],
  ["deleted", "#/journal", async (p) => { await p.locator(".entry-row").first().click(); await remove(p); await p.locator("dialog .danger").click(); await p.locator(".toast").waitFor(); }],
  ["erased", "#/review?state=all", (p) => text(p, ".entry-row", "Write down how to reach")],
  ["skipped", "#/review?state=all", (p) => text(p, ".entry-row", "Take three finished steps")],
  ["search-outdated", "#/search?q=backup"],
  ["edit", "#/knowledge", async (p) => { await text(p, ".tree-row", "Size of the connection"); await p.getByRole("button", { name: "Edit" }).click(); await p.locator(".cm-content").waitFor(); }],
  ["edit-links", "#/knowledge", async (p) => { await text(p, ".tree-row", "Short transactions"); await p.getByRole("button", { name: "Edit" }).click(); await p.locator(".cm-content").click(); await p.keyboard.press("Control+End"); await p.keyboard.type("\nSee [[mig", { delay: 30 }); await p.waitForTimeout(400); }],
  ["new-page", "#/knowledge/new?address=billing/invoice-rounding"],
  ["journal", "#/journal"],
  ["entry", "#/journal?type=lesson", (p) => text(p, ".entry-row", "Retry only what is safe")],
  ["entry-old", "#/journal?type=note&sort=expiring", (p) => p.locator(".entry-row").nth(1).click()],
  ["journal-expired", "#/journal?state=expired", (p) => p.locator(".entry-row").first().click()],
  ["new-entry", "#/journal", (p) => p.keyboard.press("n")],
  ["search", "#/search?q=pool"],
  ["search-hidden", "#/search?q=changed&hidden=1"],
  ["palette", "#/home", async (p) => { await p.keyboard.press("Control+k"); await p.waitForTimeout(300); }],
  ["palette-query", "#/home", async (p) => { await p.keyboard.press("Control+k"); await p.waitForTimeout(300); await p.keyboard.type("backup"); await p.waitForTimeout(500); }],
  ["review", "#/review", async (p) => { if ((await p.locator(".page-diff").count()) === 0) await p.locator(".entry-row").first().click(); await p.locator(".diff").first().waitFor(); }],
  ["review-all", "#/review?state=all", (p) => p.locator(".entry-row").nth(4).click()],
  ["review-undo", "#/review?state=all", async (p) => { await p.locator('[data-change="applied"]').first().click(); await p.getByRole("button", { name: "Take it back" }).click(); }],
  ["sessions", "#/sessions", (p) => p.locator(".entry-row").nth(3).click()],
  ["health", "#/health"],
  ["agents", "#/agents"],
  ["new-key", "#/agents", async (p) => { await p.getByRole("button", { name: "New key" }).first().click(); await p.getByLabel("Name").fill("claude-code on the server"); await p.getByRole("button", { name: "Make the key" }).click(); await p.locator(".secret").waitFor(); }],
  ["settings", "#/settings"],
  ["help", "#/home", (p) => p.keyboard.press("?")],
];
async function remove(p) {
  await p.getByRole("button", { name: "More actions" }).click();
  await p.locator(".menu-item", { hasText: "Delete for ever" }).click();
}
/** The mock of `mock` in the page has the ids. */
const openTitle = (p, title) => p.evaluate((t) => void (location.hash = `#/journal/${mock.db.entries.find((e) => e.title === t).id}`), title).then(() => p.waitForTimeout(300));
async function pick(p, name) {
  await p.locator(".rail-workspace").click();
  await p.locator(".menu-item", { hasText: name }).click();
}
async function find(p, name) {
  if (await p.getByLabel("Show the settings").count()) await p.getByLabel("Show the settings").click();
  await p.getByLabel("Find in the graph").fill(name);
  await p.keyboard.press("Enter");
}
const settle = (p) => p.waitForFunction(() => document.querySelector(".graph-over")?.dataset.still === "true" && !document.querySelector(".graph-busy"), null, { timeout: 40_000 }).then(() => p.waitForTimeout(250));

const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const problems = [];
const grounds = (process.env.GROUNDS ?? "basalt,marble").split(",");
const sizes = (process.env.SIZES ?? "wide,mid,phone").split(",");
for (const ground of grounds)
  for (const size of sizes) {
    const [width, height] = SIZES[size];
    for (const [name, hash, act, mode = "still"] of VIEWS) {
      if (want.length && !want.some((w) => (w.endsWith("$") ? name === w.slice(0, -1) : name.startsWith(w)))) continue;
      const context = await browser.newContext({ viewport: { width, height }, hasTouch: size === "phone", isMobile: size === "phone", deviceScaleFactor: size === "phone" ? 2 : 1 });
      await context.addInitScript((g) => localStorage.setItem("monumentum.settings", JSON.stringify({ ground: g })), ground);
      const page = await context.newPage();
      const file = `${name}-${ground}-${size}`;
      page.on("console", (m) => m.type() === "error" && problems.push(`${file}: ${m.text()}`));
      page.on("pageerror", (e) => problems.push(`${file}: ${e}`));
      try {
        await page.goto(`${base}?mock=${mode}${hash}`);
        await page.waitForSelector(".app, .door form");
        await page.waitForTimeout(500);
        if (hash.startsWith("#/graph") && mode === "still") await settle(page);
        await act?.(page);
        await page.waitForTimeout(450);
        const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
        if (wide > 0) problems.push(`${file}: ${wide} px too wide`);
      } catch (e) {
        problems.push(`${file}: ${String(e).split("\n")[0]}`);
      }
      await page.screenshot({ path: `${out}${file}.png` }).catch((e) => problems.push(`${file}: ${String(e).split("\n")[0]}`));
      await context.close();
    }
  }
await browser.close();
close();
await writeFile(`${out}problems-${grounds}-${sizes}.txt`, problems.join("\n"));
console.log(problems.length ? `PROBLEMS\n${problems.join("\n")}` : "no problems");
