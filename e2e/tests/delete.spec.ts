import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "../support/fixtures.ts";
import { button, openApp, row, shot, toast, visit } from "../support/ui.ts";

const GONE = "Zebrafinch";

/** The files of the memory that have the text. */
async function filesWith(dir: string, text: string): Promise<string[]> {
  const names = await readdir(dir);
  const has = await Promise.all(names.map(async (n) => (await readFile(join(dir, n))).includes(text)));
  return names.filter((_, i) => has[i]);
}

test("a person deletes an entry for ever, and its text is in no file", async ({ page, memory }) => {
  const agent = await memory.agent("claude-code");
  const { session } = await agent.open("atlas", { task: "Birds" });
  const entry = await agent.save(session, "fact", `The ${GONE} plan`, `It is about the ${GONE}.`);
  await agent.change(session, "First page", [{ op: "create_page", address: "birds", type: "guide", title: "Birds", body: "Text.", sources: [entry.id] }]);
  expect(await filesWith(memory.dir, GONE)).not.toEqual([]);

  await openApp(page, memory, "#/journal");
  await row(page, GONE).click();
  await button(page.locator(".reader"), "More actions").click();
  await page.locator(".menu-item", { hasText: "Delete for ever" }).click();
  await expect(page.locator("dialog.dialog")).toContainText("Birds");
  await shot(page, "entry-delete");
  await button(page.locator("dialog.dialog"), "Delete for ever").click();
  await expect(toast(page, "The entry is deleted.")).toBeVisible();
  await expect(row(page, GONE)).toHaveCount(0);

  expect(await filesWith(memory.dir, GONE)).toEqual([]);
  expect((await agent.fail("memory_read", { session, items: [entry.id] })).code).toBe("not_found");
});

test("a workspace goes only when its name is typed", async ({ page, memory }) => {
  const agent = await memory.agent("claude-code");
  await agent.open("monumentum");
  const { context } = await agent.open("monumentun");
  expect(context).toContain("`monumentum`");

  await openApp(page, memory, "#/settings/monumentun");
  await button(page, "Delete the workspace").click();
  const yes = button(page.locator("dialog.dialog"), "Delete for ever");
  await expect(yes).toBeDisabled();
  await page.locator("dialog input").fill("monumentun");
  await yes.click();
  await expect(toast(page, "is deleted")).toBeVisible();
  const names = (await memory.api("GET", "/workspaces")).items.map((w: { name: string }) => w.name);
  expect(names.sort()).toEqual(["monumentum", "shared"]);
});

test("the agent cannot overwrite a verified page, and sees the refusal", async ({ page, memory }) => {
  const agent = await memory.agent("claude-code");
  const { session } = await agent.open("atlas");
  const source = await agent.save(session, "fact", "Port", "The port is 9000.");
  await agent.change(session, "First page", [{ op: "create_page", address: "port", type: "guide", title: "The port", body: "It is 9000.", sources: [source.id] }]);
  const id = (await memory.api("GET", "/pages?workspace=atlas")).items[0].id;
  await memory.api("PATCH", `/pages/${id}`, { verified: true });
  const held = await agent.change(session, "Use 1", [{ op: "update_page", address: "port", base_revision: 1, body: "It is 1." }]);
  expect(held.held_because).toEqual(["verified"]);
  await memory.api("POST", `/changes/${held.id}/reject`, { comment: "Port 1 is not ours." });
  expect((await agent.open("atlas")).context).toContain("Port 1 is not ours.");

  // A correction of the source makes the page outdated, for the agent and for the person.
  await memory.api("PATCH", `/pages/${id}`, { verified: false });
  await memory.api("POST", "/entries", { workspace: "atlas", type: "correction", title: "Port", content: "The port is 9100.", about: source.id });
  expect(await agent.call("memory_read", { session, items: ["port"] })).toContain("9100");
  await openApp(page, memory);
  await visit(page, `#/knowledge/${id}`);
  await expect(page.locator(".corrections.outdated")).toContainText("9100");
  await shot(page, "page-outdated");

  // The agent cannot end it with the source alone, and it stays when a person deletes the wrong entry.
  const correction = (await memory.api("GET", `/entries/${source.id}`)).corrections[0];
  const cite = [{ op: "update_page", address: "port", base_revision: 1, add_sources: [correction.id] }];
  expect((await agent.fail("memory_change", { session, note: "Cite it", operations: cite })).code).toBe("invalid");
  await visit(page, `#/journal/${source.id}`);
  await button(page.locator(".reader"), "More actions").click();
  await page.locator(".menu-item", { hasText: "Delete for ever" }).click();
  await expect(page.locator("dialog.dialog")).toContainText("The correction about it stays");
  await shot(page, "entry-delete-corrected");
  await button(page.locator("dialog.dialog"), "Delete for ever").click();
  await expect(toast(page, "The entry is deleted.")).toBeVisible();
  await visit(page, `#/knowledge/${id}`);
  await expect(page.locator(".corrections.outdated")).toContainText("9100");
  await shot(page, "page-outdated-source-deleted");
  const fixed = await agent.change(session, "Use 9100", [{ op: "update_page", address: "port", base_revision: 1, body: "It is 9100.", add_sources: [correction.id], remove_sources: [source.id] }]);
  expect([fixed.state, fixed.note]).toEqual(["applied", undefined]);
  await expect(page.locator(".corrections.outdated")).toHaveCount(0);
});
