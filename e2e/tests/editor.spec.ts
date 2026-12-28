import type { Page } from "@playwright/test";
import { expect, test } from "../support/fixtures.ts";
import type { Memory } from "../support/memory.ts";
import { button, openApp, shot, toast, visit } from "../support/ui.ts";

const START = "Deploys start from the main branch.";
const MINE = "The person line: ask in the channel first.";
const THEIRS = "The agent line: run the migrations before.";

/** A page, the editor of a person open on it with a new line, and the agent that changes the same page. */
async function both(page: Page, memory: Memory) {
  const agent = await memory.agent("codex");
  const { session } = await agent.open("atlas", { task: "Deploy guide" });
  const source = await agent.save(session, "fact", "Deploys start from main", "Only from main.");
  await agent.change(session, "First page", [{ op: "create_page", address: "operations/deploy", type: "guide", title: "Deploy guide", body: START, sources: [source.id] }]);
  const id: string = (await memory.api("GET", "/pages?workspace=atlas")).items[0].id;

  await openApp(page, memory, `#/knowledge/${id}`);
  await button(page.locator(".reader"), "Edit").click();
  await page.locator(".cm-content").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(`\n\n${MINE}`);
  const change = () => agent.change(session, "Add the migrations", [{ op: "update_page", address: "operations/deploy", base_revision: 1, body: `${START}\n\n${THEIRS}` }]);
  return { id, change };
}

/** Both texts are there, and the person can add the line of the agent to their own. */
async function join(page: Page, memory: Memory, id: string) {
  const stale = page.locator(".stale");
  await expect(stale).toContainText("codex saved revision 2");
  await expect(stale.locator('.diff-line[data-kind="added"]', { hasText: MINE })).toBeVisible();
  await expect(stale.locator('.diff-line[data-kind="removed"]', { hasText: THEIRS })).toBeVisible();
  await shot(page, "editor-two-versions");
  await stale.getByRole("radio", { name: "Newest" }).click();
  await expect(stale.locator(".prose")).toContainText(THEIRS);
  await stale.getByRole("radio", { name: "Yours" }).click();
  await expect(stale.locator(".prose")).toContainText(MINE);

  await button(stale, "Keep mine, and edit").click();
  await expect(page.locator(".cm-content")).toContainText(MINE);
  await page.locator(".cm-content").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(`\n\n${THEIRS}`);
  await button(page, "Save").click();
  await expect(toast(page, "Saved.")).toBeVisible();
  await expect(page.locator(".reader .prose")).toContainText(MINE);
  await expect(page.locator(".reader .prose")).toContainText(THEIRS);
  const stored = await memory.api("GET", `/pages/${id}`);
  expect(stored.revision).toBe(3);
  expect(stored.revisions.map((r: { author: string }) => r.author)).toEqual(["owner", "codex", "codex"]);
  expect((await memory.api("GET", `/pages/${id}/revisions/2`)).body).toContain(THEIRS);
}

test("the editor tells that an agent changed the page, and compares both", async ({ page, memory }) => {
  const { id, change } = await both(page, memory);
  expect((await change()).state).toBe("applied");
  await expect(page.locator(".notice.alert")).toContainText("The page changed while you write.");
  await expect(page.locator(".cm-content")).toContainText(MINE);
  await button(page.locator(".notice.alert"), "Compare").click();
  await join(page, memory, id);
});

test("a save on an old revision keeps the text and shows both", async ({ page, memory, problems }) => {
  // The server refuses the save, and the browser writes that in its console.
  problems.allow(/status of 409/);
  const { id, change } = await both(page, memory);
  await change();
  await page.keyboard.press("Control+s");
  await join(page, memory, id);
});

test("a reload in the middle of an edit keeps the text of the person", async ({ page, memory }) => {
  const { id, change } = await both(page, memory);
  await change();
  await expect(page.locator(".notice.alert")).toBeVisible();
  await page.reload();
  // The draft is of revision 1 and the page is at 2: both show.
  await expect(page.locator(".stale")).toContainText(MINE);
  await expect(page.locator(".stale")).toContainText(THEIRS);
  expect((await memory.api("GET", `/pages/${id}`)).body).toContain(THEIRS);
});
