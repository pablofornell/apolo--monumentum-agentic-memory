// Pictures of the splash window, at exact times: the clock of the page is made up, and it stops for each picture.
//   vite build --mode mock --outDir <dir>, then: node scripts/splash-shots.mjs <dir> [out]
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "@playwright/test";
import { serve } from "./serve.mjs";

const [dir = "dist-mock", to = "test-results/splash"] = process.argv.slice(2);
const out = resolve(to);
const SIZES = (process.env.SIZES ?? "960x402,1280x536,1920x803").split(",").map((s) => s.split("x").map(Number));
const TIMES = (process.env.TIMES ?? "0.1,0.3,0.8,1.6,4,10").split(",").map(Number);
const TICK = 16;

const { base, close } = await serve(`${resolve(dir)}/`);
await mkdir(out, { recursive: true });
const browser = await chromium.launch();
const problems = [];
async function open(width, height, options = {}, settings = {}) {
  const context = await browser.newContext({ viewport: { width, height }, ...options });
  await context.addInitScript((s) => localStorage.setItem("monumentum.settings", JSON.stringify(s)), settings);
  const page = await context.newPage();
  page.on("console", (m) => ["error", "warning"].includes(m.type()) && problems.push(`${width}: ${m.text()}`));
  page.on("pageerror", (e) => problems.push(`${width}: ${e}`));
  await page.clock.install({ time: 0 });
  await page.clock.pauseAt(1000);
  await page.goto(`${base}splash.html?v=0.4.0`);
  await page.evaluate(() => document.fonts.ready);
  return page;
}
/** The styles have the clock of the browser: they are set by hand. */
const styles = (page, seconds) =>
  page.evaluate((t) => {
    for (const a of document.getAnimations()) {
      a.pause();
      a.currentTime = t * 1000;
    }
  }, seconds);

for (const [width, height] of SIZES) {
  const page = await open(width, height, {}, { ground: "marble" });
  let ticks = 0;
  for (const seconds of TIMES) {
    for (; ticks * TICK < seconds * 1000; ticks++) await page.clock.runFor(TICK);
    await styles(page, seconds);
    await page.screenshot({ path: `${out}/${width}-${String(seconds).padStart(4, "0")}.png` });
  }
  await page.context().close();
}
for (const [name, options, settings] of [["system", { reducedMotion: "reduce" }, {}], ["setting", {}, { motion: "reduced" }]]) {
  const page = await open(...SIZES[0], options, settings);
  const shot = () => page.screenshot({ path: `${out}/still-${name}.png` });
  const first = await shot();
  await page.clock.runFor(1000);
  if (!first.equals(await shot())) problems.push(`still-${name}: it moves`);
  if (await page.evaluate(() => document.getAnimations().length)) problems.push(`still-${name}: it has an animation`);
  await page.context().close();
}
await browser.close();
close();
console.log(problems.length ? `PROBLEMS\n${problems.join("\n")}` : `no problems: ${out}`);
process.exitCode = problems.length ? 1 : 0;
