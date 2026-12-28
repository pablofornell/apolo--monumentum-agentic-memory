import { expect, test } from "../support/fixtures.ts";
import { ENTRIES, pageOperations, seedEntries } from "../support/seed.ts";
import { expectSameDocument, markDocument, openApp, row, shot, treeRow, visit } from "../support/ui.ts";

test("what an agent saves shows in the open browser without a reload", async ({ page, memory }) => {
  await openApp(page, memory);
  await expect(page.locator(".first")).toContainText("This memory is empty");
  await markDocument(page);
  const agent = await memory.agent("claude-code");

  const { session } = await agent.open("atlas", { task: "Tune the database pool" });
  await seedEntries(agent, session);
  // Home: the numbers and the activity arrive by themselves.
  await expect(page.locator(".numbers li", { hasText: "entries in force" }).locator("b")).toHaveText("7");
  await expect(page.locator(".live")).toContainText("saved");

  await visit(page, "#/journal");
  for (const e of Object.values(ENTRIES)) await expect(row(page, e.title)).toBeVisible();
  // The journal is open now: the next save and the summary of the close appear in it.
  await agent.save(session, "fact", "The pool is named primary", "All services use this name.");
  await expect(row(page, "The pool is named primary")).toBeVisible();
  await agent.call("memory_close", { session, summary: "The pool has 16 connections and a timeout of 5 seconds." });
  await expect(row(page, "The pool has 16 connections and a timeout")).toBeVisible();
  await expectSameDocument(page);
  await shot(page, "journal");

  await visit(page, "#/sessions");
  await page.locator(".entry-row", { hasText: "Tune the database pool" }).click();
  await expect(page.locator(".split-detail")).toContainText("saved");
  await shot(page, "session");
});

test("a curator compiles the journal into pages that the browser shows", async ({ page, memory }) => {
  const writer = await memory.agent("claude-code", "contributor");
  const work = await writer.open("atlas", { task: "Tune the database pool" });
  const ids = await seedEntries(writer, work.session);
  await writer.call("memory_close", { session: work.session, summary: "Done for today." });

  await openApp(page, memory, "#/knowledge");
  await expect(page.locator(".split-detail")).toContainText("No pages yet");
  await markDocument(page);

  const curator = await memory.agent("curator-agent");
  const { session } = await curator.open("atlas", { purpose: "maintenance" });
  const todo = await curator.call("memory_upkeep", { session, mode: "compile" });
  expect(todo).toContain("## How to compile");
  for (const name of ["pool", "timeout", "backup", "retry", "tabs", "deploy"] as const) expect(todo).toContain(ids[name]);
  // Steps and summaries are not for pages.
  expect(todo).not.toContain(ids.step);
  const receipt = await curator.change(session, "Compile the database notes", pageOperations(ids));
  expect(receipt.state).toBe("applied");
  await curator.call("memory_close", { session, summary: "Three pages." });

  await treeRow(page, "Size of the connection pool").click();
  await expectSameDocument(page);
  const reader = page.locator(".reader.page");
  await expect(reader.locator("h1")).toHaveText("Size of the connection pool");
  await expect(reader.locator(".prose")).toContainText("The service keeps 16 connections");
  const side = reader.locator(".reader-side");
  await expect(side).toContainText(ENTRIES.pool.title);
  await expect(side).toContainText(ENTRIES.timeout.title);
  await expect(side).toContainText("depends on");
  await expect(side).toContainText("Statement timeouts");
  await expect(side.locator(".section", { hasText: "Links to here" })).toContainText("Backups");
  await shot(page, "knowledge-page");

  await reader.locator(".prose a.wiki").click();
  await expect(reader.locator("h1")).toHaveText("Statement timeouts");
  await expect(side.getByRole("link", { name: "www.postgresql.org/docs/current/runtime-config-client.html" })).toBeVisible();

  // The entries are cited now: they stay, and they lead to their pages.
  await visit(page, `#/journal/${ids.pool}`);
  await expect(page.locator(".reader-side")).toContainText("Cited by");
  await expect(page.locator(".reader-side")).toContainText("Size of the connection pool");
  await expect(row(page, ENTRIES.pool.title)).toContainText("in a page");
  await expect(row(page, ENTRIES.deploy.title)).not.toContainText("in a page");
  await shot(page, "entry-cited");
  expect((await memory.api(`GET`, `/entries/${ids.pool}`)).cited).toBe(true);
});

test("each link of a page stands under the name of its own kind", async ({ page, memory }) => {
  const agent = await memory.agent("claude-code");
  const { session } = await agent.open("atlas", { task: "Links" });
  // The pool page mentions the timeouts page in its text, and also depends on it.
  await agent.change(session, "Pages", pageOperations(await seedEntries(agent, session)));
  const pages = (await memory.api("GET", "/pages")).items as { id: string; address: string }[];
  await openApp(page, memory, `#/knowledge/${pages.find((p) => p.address === "database/connection-pool")!.id}`);
  const section = page.locator(".reader-side .section", { hasText: "Links from here" });
  await expect(section.locator("li")).toHaveCount(2);
  // What a person reads: each item belongs to the last name above it. A mention has no name.
  const under = await section.locator(".section-body").evaluate((body) => {
    const found: Record<string, number> = {};
    let name = "mentions";
    for (const part of body.children) {
      if (part.classList.contains("link-kind")) name = part.textContent!;
      else found[name] = (found[name] ?? 0) + part.querySelectorAll("li").length;
    }
    return found;
  });
  expect(under).toEqual({ mentions: 1, "depends on": 1 });
});
