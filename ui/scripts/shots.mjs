// Pictures of all views against the mock: `npm run shots`, or `npm run shots -- graph` for the views with this name.
// SIZES=least,small,hd,full,qhd,uhd,desk2k,desk4k or 1100x640: other windows. GROUNDS=slate. DIST: a different build.
import { mkdir, writeFile } from "node:fs/promises";
import { chromium } from "@playwright/test";
import { serve } from "./serve.mjs";

const out = new URL("../test-results/shots/", import.meta.url).pathname;
const want = process.argv.slice(2);
const { base, close } = await serve(process.env.DIST);
await mkdir(out, { recursive: true });

/** `least` is the smallest window of the desktop app. `desk2k` and `desk4k` are what its zoom leaves on such a screen. */
const SIZES = { wide: [1440, 900], mid: [1024, 700], phone: [390, 844], least: [960, 600], small: [1024, 640], hd: [1280, 720], full: [1920, 1050], desk2k: [2048, 1122], desk4k: [2194, 1204], qhd: [2560, 1440], uhd: [3840, 2160] };
const sizeOf = (name) => SIZES[name] ?? name.split("x").map(Number);
const text = (page, sel, t) => page.locator(sel, { hasText: t }).first().click();
/** name, hash, what to do before the picture, and the mode of the mock. */
const VIEWS = [
  ["home", "#/home"],
  ["home-one", "#/home", async (p) => pick(p, "atlas-api")],
  ["home-many", "#/home", null, "many"],
  ["home-end", "#/home", (p) => p.locator(".home").evaluate((el) => (el.scrollTop = el.scrollHeight)), "many"],
  ["home-older", "#/home", (p) => p.getByRole("button", { name: "Show older" }).click()],
  ["workspaces", "#/workspaces"],
  ["workspaces-many", "#/workspaces", null, "many"],
  ["workspaces-find", "#/workspaces", (p) => p.keyboard.type("nort"), "many"],
  ["workspaces-none", "#/workspaces", (p) => p.keyboard.type("zzz"), "many"],
  ["workspaces-empty", "#/workspaces", null, "empty"],
  ["workspaces-settings", "#/workspaces?for=settings", null, "many"],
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
  await p.getByLabel("Find a workspace").fill(name);
  await p.keyboard.press("Enter");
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
    const [width, height] = sizeOf(size);
    // Phones have a browser, and the other small sizes are windows of the desktop app.
    const bar = !["phone", "wide", "qhd", "uhd"].includes(size);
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
        if (bar) await page.evaluate(() => document.body.append(Object.assign(document.createElement("header"), { className: "title-bar", textContent: "The bar of the window" })));
        await page.waitForTimeout(500);
        if (hash.startsWith("#/graph") && mode === "still") await settle(page);
        await act?.(page);
        await page.waitForTimeout(450);
        const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
        if (wide > 0) problems.push(`${file}: ${wide} px too wide`);
        // A control that comes out of its column, or that the edge of the window cuts.
        const out = await page.evaluate(() => {
          const top = document.querySelector("dialog[open]") ?? document;
          return [...top.querySelectorAll("button, a[href], input, select, textarea, h1, h2")].filter((el) => {
            const r = el.getBoundingClientRect();
            // A negative margin is a decision: the text in the control stands in line with the text above it.
            const hang = Math.max(0, -parseFloat(getComputedStyle(el).marginLeft) || 0);
            if (!r.width || !el.checkVisibility()) return false;
            for (let up = el.parentElement; up && up !== document.body; up = up.parentElement) {
              const style = getComputedStyle(up);
              if (style.overflowX === "auto" || style.position === "fixed") return false;
              const u = up.getBoundingClientRect();
              if (style.display !== "contents" && style.display !== "inline" && (r.right > u.right + 1.5 || r.left < u.left - 1.5 - hang)) return true;
            }
            return false;
          }).map((el) => `${el.tagName} ${(el.getAttribute("aria-label") ?? el.textContent).trim().slice(0, 40)}`);
        });
        if (out.length) problems.push(`${file}: out of its box: ${[...new Set(out)].slice(0, 5).join("; ")}`);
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
