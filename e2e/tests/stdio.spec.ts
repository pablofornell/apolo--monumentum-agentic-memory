import { expect, test } from "../support/fixtures.ts";
import { expectSameDocument, markDocument, openApp, row, treeRow, visit } from "../support/ui.ts";

test("a stdio agent on the same data folder writes, and the browser shows it live", async ({ page, memory }) => {
  const http = await memory.agent("http-agent");
  const work = await http.open("atlas", { task: "Cache" });
  await openApp(page, memory, "#/journal");
  await expect(page.locator(".split-list")).toContainText("The journal is empty");
  await markDocument(page);

  const local = await memory.stdioAgent("stdio-agent");
  const { session } = await local.open("atlas", { task: "Cache" });
  const saved = await local.save(session, "lesson", "The cache must be cleared after a migration", "Old rows stay for one hour.");
  await expect(row(page, "The cache must be cleared")).toContainText("stdio-agent");
  // Both ways: the server process sees what the other process wrote.
  expect(await http.call("memory_search", { session: work.session, query: "cache migration" })).toContain(saved.id);
  await http.save(work.session, "note", "The cache is in memory only", "A restart empties it.");
  await expect(row(page, "The cache is in memory only")).toBeVisible();
  expect(await local.call("memory_search", { session, query: "cache restart" })).toContain("The cache is in memory only");

  await visit(page, "#/knowledge");
  await local.change(session, "A page from stdio", [{ op: "create_page", address: "build/cache", type: "guide", title: "Clearing the cache", body: "Clear it after a migration.", sources: [saved.id] }]);
  await expect(treeRow(page, "Clearing the cache")).toBeVisible();
  await expectSameDocument(page);
});
