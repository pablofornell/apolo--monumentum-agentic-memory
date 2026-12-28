import type { Page } from "@playwright/test";
import { expect, test } from "../support/fixtures.ts";
import type { Memory } from "../support/memory.ts";
import { pageOperations, seedEntries } from "../support/seed.ts";
import { button, graphSettled, openApp, shot } from "../support/ui.ts";

const TARGET = "Size of the connection pool";

async function seed(memory: Memory) {
  const agent = await memory.agent("claude-code");
  const atlas = await agent.open("atlas", { task: "Database" });
  const ids = await seedEntries(agent, atlas.session);
  await agent.change(atlas.session, "Pages", pageOperations(ids));
  const web = await agent.open("web", { task: "Front end" });
  await agent.save(web.session, "note", "The bundle is 90 kB", "Measured after the last build.");
  await agent.save(web.session, "fact", "The web app uses port 3000", "Only in development.");
  const graph = await memory.api("GET", "/graph");
  return graph as { nodes: { id: string; kind: string; type: string; state: string }[]; edges: unknown[] };
}
const label = (page: Page) => page.locator(".graph-over");
const items = (n: number) => new RegExp(`^Graph of ${n} items?\\.`);

async function open(page: Page, memory: Memory) {
  await openApp(page, memory, "#/graph");
  await graphSettled(page);
}

/** Moves the pointer from the middle of the free part of the picture outwards, until it is on the node with this title. */
async function pointAt(page: Page, title: string): Promise<{ x: number; y: number }> {
  const box = (await page.locator(".graph-over").boundingBox())!;
  const panel = (await page.locator(".graph-panel").boundingBox())!;
  const left = panel.width + 16;
  const right = Math.min(380, box.width * 0.45);
  const middle = { x: box.x + left + (box.width - left - right) / 2, y: box.y + box.height / 2 };
  const tip = page.locator(".graph-tip b");
  for (let r = 0; r <= 240; r += 6) {
    const steps = Math.max(1, Math.round((2 * Math.PI * r) / 8));
    for (let i = 0; i < steps; i++) {
      const at = { x: middle.x + r * Math.cos((2 * Math.PI * i) / steps), y: middle.y + r * Math.sin((2 * Math.PI * i) / steps) };
      await page.mouse.move(at.x, at.y);
      if ((await tip.count()) && (await tip.textContent()) === title) return at;
    }
  }
  throw new Error(`no node "${title}" near the middle`);
}

test("the graph shows the real items in three forms", async ({ page, memory }) => {
  const graph = await seed(memory);
  const all = graph.nodes.length;
  expect(graph.edges.length).toBeGreaterThan(5);
  await open(page, memory);
  await expect(label(page)).toHaveAttribute("aria-label", items(all));
  await expect(page.locator(".graph")).toHaveAttribute("data-form", "graph");
  await shot(page, "graph");
  for (const [name, form] of [["Clusters", "clusters"], ["Time", "time"]] as const) {
    await page.getByRole("radio", { name }).click();
    await expect(page.locator(".graph")).toHaveAttribute("data-form", form);
    await graphSettled(page);
    await expect(label(page)).toHaveAttribute("aria-label", items(all));
    await shot(page, `graph-${form}`);
  }
});

test("a filter takes items out of the graph, and the search finds them", async ({ page, memory }) => {
  const graph = await seed(memory);
  const all = graph.nodes.length;
  const notes = graph.nodes.filter((n) => n.type === "note" && n.kind === "entry").length;
  await open(page, memory);
  await page.getByRole("checkbox", { name: `note ${notes}` }).click();
  await expect(label(page)).toHaveAttribute("aria-label", items(all - notes));
  await page.getByRole("checkbox", { name: /^note/ }).click();
  await expect(label(page)).toHaveAttribute("aria-label", items(all));
  await page.getByRole("checkbox", { name: /^pages/ }).click();
  await expect(label(page)).toHaveAttribute("aria-label", items(all - 3));
  await page.getByLabel("Find in the graph").fill("backups");
  await expect(page.locator(".graph-panel .filter-input .count")).toHaveText("1");
});

test("a click on a node opens the peek of the item", async ({ page, memory }) => {
  await seed(memory);
  await open(page, memory);
  // The search brings the node to the middle. Then the peek closes, and the pointer does the rest.
  await page.getByLabel("Find in the graph").fill(TARGET);
  await page.keyboard.press("Enter");
  const peek = page.locator(".graph-side .reader");
  await expect(peek.locator("h1")).toHaveText(TARGET);
  await graphSettled(page);
  await button(peek, "Close").click();
  await expect(peek).toHaveCount(0);
  await page.getByLabel("Find in the graph").fill("");
  await graphSettled(page);

  const at = await pointAt(page, TARGET);
  await page.mouse.click(at.x, at.y);
  await expect(peek.locator("h1")).toHaveText(TARGET);
  await expect(peek.locator(".prose")).toContainText("16 connections");
  await expect(page).toHaveURL(/#\/graph\/p_/);
  await graphSettled(page);
  await shot(page, "graph-peek");
});
