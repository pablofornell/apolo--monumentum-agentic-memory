import { expect, test } from "../support/fixtures.ts";
import { pageOperations, seedEntries } from "../support/seed.ts";
import { button, openApp, row, shot, visit } from "../support/ui.ts";

test("each main view shows the real data", async ({ page, memory }) => {
  await memory.api("POST", "/workspaces", { name: "atlas", purpose: "The API service of the shop: orders, invoices and reports." });
  const agent = await memory.agent("claude-code");
  const first = await agent.open("atlas", { task: "Set up the database layer" });
  const ids = await seedEntries(agent, first.session);
  await agent.change(first.session, "Compile the database notes", pageOperations(ids));
  await agent.call("memory_close", { session: first.session, summary: "The database layer is set up.", used: [ids.pool] });

  const second = await agent.open("atlas", { task: "Make the reports faster" });
  await agent.call("memory_search", { session: second.session, query: "timeout pool" });
  await agent.save(second.session, "lesson", "Reports need their own statement timeout", "The limit of 5 seconds stops the monthly report.");
  const curator = await memory.agent("codex");
  const third = await curator.open("atlas", { task: "Review the backups" });
  await curator.save(third.session, "fact", "Restores were tested in November", "A restore takes 12 minutes.");
  await curator.change(third.session, "Link to a page that is not there", [{ op: "update_page", address: "operations/backups", base_revision: 1, body: "Backups run at 02:00 UTC and stay 30 days. See [[operations/restore]] and [[database/connection-pool]]." }]);

  const pages = (await memory.api("GET", "/pages")).items as { id: string; address: string }[];
  const pool = pages.find((p) => p.address === "database/connection-pool")!.id;
  await memory.api("PATCH", `/pages/${pool}`, { protected: true });
  await curator.change(third.session, "Raise the pool to 32", [{ op: "update_page", address: "database/connection-pool", base_revision: 1, body: "The service keeps **32 connections** to the database.\n\n## Why\n\nThe reports need their own. See [[database/timeouts]]." }]);
  await memory.api("POST", "/entries", { workspace: "atlas", type: "correction", title: "The deploy takes 9 minutes", content: "Not 4: the tests run first.", about: ids.deploy });
  await memory.age([ids.deploy, ids.step, ids.retry], 6);
  await memory.age([ids.tabs], 20);

  await openApp(page, memory);
  await expect(page.locator(".needs")).toContainText("Raise the pool to 32");
  await expect(page.locator(".needs")).toContainText("broken link");
  await expect(page.locator(".open-sessions")).toContainText("Make the reports faster");
  await shot(page, "home");

  await visit(page, `#/journal/${ids.pool}`);
  await expect(page.locator(".reader h1")).toContainText("The connection pool has 16");
  await shot(page, "journal-entry");

  await visit(page, `#/knowledge/${pool}`);
  await expect(page.locator(".reader h1")).toContainText("Size of the connection pool");
  await shot(page, "knowledge");

  await visit(page, "#/review");
  await page.locator(".entry-row", { hasText: "Raise the pool to 32" }).click();
  await expect(page.locator(".held-why")).toContainText("protected");
  await shot(page, "review");

  await visit(page, "#/search?q=pool");
  await expect(page.locator(".hit").first()).toBeVisible();
  await shot(page, "search");

  await visit(page, "#/health");
  await expect(page.locator(".stage")).toContainText("operations/restore");
  await shot(page, "health");

  await visit(page, "#/sessions");
  await page.locator(".entry-row", { hasText: "Set up the database layer" }).click();
  await expect(page.locator(".split-detail .activity").first()).toBeVisible();
  await shot(page, "sessions");

  await visit(page, "#/agents");
  await expect(page.locator(".keys-table")).toContainText("codex");
  await expect(page.locator(".code-box pre")).toContainText(`mcp --data ${memory.dir}`);
  await shot(page, "agents");

  await visit(page, "#/workspaces");
  await expect(page.locator(".ws-row", { hasText: "atlas" })).toContainText("The API service");
  await shot(page, "workspaces");

  await visit(page, "#/settings/atlas");
  await expect(page.locator(".workspace-form textarea")).toHaveValue(/The API service/);
  await shot(page, "settings-page");
  await page.getByRole("radio", { name: "Marble" }).click();
  await visit(page, `#/knowledge/${pool}`);
  await expect(page.locator("html")).toHaveAttribute("data-ground", "marble");
  await expect(page.locator(".reader h1")).toBeVisible();
  await shot(page, "knowledge-marble");
  await visit(page, "#/home");
  await expect(page.locator(".numbers")).toBeVisible();
  await shot(page, "home-marble");
  await expect(button(page, "New entry")).toBeVisible();
});

test("a person finds a workspace by name and comes back to the same view", async ({ page, memory }) => {
  for (const [name, purpose] of [["atlas", "The API service of the shop."], ["harbor", "Servers and backups."], ["lumen", ""]]) await memory.api("POST", "/workspaces", { name, purpose });
  const agent = await memory.agent("claude-code");
  const { session } = await agent.open("harbor", { task: "Check the backups" });
  await agent.save(session, "fact", "Backups run at 03:10", "The NAS has its own jobs at 03:00.");
  const other = await agent.open("atlas", { task: "Tune the pool" });
  await agent.save(other.session, "fact", "The pool has 16 connections", "One for each core.");

  await openApp(page, memory, "#/journal");
  await expect(row(page, "The pool has 16 connections")).toBeVisible();
  const box = page.getByLabel("Find a workspace");
  await page.locator(".rail-workspace").click();
  await expect(box).toBeFocused();
  // `shared` is always there.
  await expect(page.locator(".search-info")).toContainText("4 workspaces");
  await box.fill("backups");
  await expect(page.locator("#workspaces .ws-row")).toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/#\/journal$/);
  await expect(page.locator(".rail-workspace")).toContainText("harbor");
  await expect(row(page, "Backups run at 03:10")).toBeVisible();
  await expect(row(page, "The pool has 16 connections")).toHaveCount(0);

  await page.locator(".rail-workspace").click();
  await box.fill("nothing has this name");
  await expect(page.locator(".workspaces")).toContainText("No workspace matches");
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/#\/journal$/);
  await expect(page.locator(".rail-workspace")).toContainText("harbor");
});
