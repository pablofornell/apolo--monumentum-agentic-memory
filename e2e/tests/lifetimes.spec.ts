import { expect, test } from "../support/fixtures.ts";
import { openApp, row, shot, toast, visit } from "../support/ui.ts";

test("a shorter lifetime hides old entries at once, and search tells how many", async ({ page, memory }) => {
  const agent = await memory.agent("claude-code");
  const { session } = await agent.open("atlas", { task: "Cluster" });
  const first = await agent.save(session, "note", "Cluster has three nodes", "Each node has 8 cores.");
  const second = await agent.save(session, "note", "Cluster logs rotate daily", "They stay one week on each node.");
  await agent.save(session, "note", "Cluster was renamed to atlas", "This one is new.");
  // 10 days without use: a note lives 30 days by default.
  await memory.age([first.id, second.id], 10);

  await openApp(page, memory, "#/journal");
  await expect(row(page, "three nodes")).toBeVisible();
  await expect(row(page, "rotate daily")).toBeVisible();

  await visit(page, "#/settings/atlas");
  const note = page.locator(".lifetimes tr", { hasText: "note" });
  await note.getByRole("button", { name: "Lifetime of note: 30 days" }).click();
  await page.getByRole("menuitemradio", { name: /^7 days/ }).click();
  await expect(toast(page, "note: 7 days")).toBeVisible();
  await expect(note).toContainText("Reset to 30 days");
  await shot(page, "settings");

  await visit(page, "#/journal");
  await expect(row(page, "renamed to atlas")).toBeVisible();
  await expect(row(page, "three nodes")).toHaveCount(0);
  await expect(row(page, "rotate daily")).toHaveCount(0);
  await visit(page, "#/journal?state=expired");
  await expect(row(page, "three nodes")).toBeVisible();
  await expect(row(page, "rotate daily")).toBeVisible();

  const found = await agent.call("memory_search", { session, query: "cluster" });
  expect(found).not.toContain(first.id);
  expect(found).toMatch(/2 expired/);
  expect((await memory.api("GET", "/search?q=cluster")).hidden.expired).toBe(2);

  await visit(page, "#/search?q=cluster");
  await expect(page.locator(".hidden-note")).toContainText("Hidden: 2 expired");
  await expect(page.locator(".hit")).toHaveCount(1);
  await page.getByRole("switch", { name: "Include hidden items" }).click();
  await expect(page.locator(".hit")).toHaveCount(3);
  await expect(page.locator(".hit.gone .tag")).toHaveText(["expired", "expired"]);
  await shot(page, "search-hidden");
});
