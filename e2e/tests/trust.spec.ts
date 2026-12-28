import type { Page } from "@playwright/test";
import { expect, test } from "../support/fixtures.ts";
import type { Agent } from "../support/agent.ts";
import type { Memory } from "../support/memory.ts";
import { button, openApp, shot, toast, visit } from "../support/ui.ts";

const NOTE = "Raise the pool to 64";
const BEFORE = "The pool has 16 connections.";
const AFTER = "The pool has 64 connections.";

/** One page that an agent wrote, and the id of it. */
async function pool(memory: Memory): Promise<{ agent: Agent; session: string; page: string }> {
  const agent = await memory.agent("claude-code");
  const { session } = await agent.open("atlas", { task: "Pool size" });
  const source = await agent.save(session, "decision", "The pool size", "16 is enough for now.");
  await agent.change(session, "First page", [{ op: "create_page", address: "database/pool", type: "guide", title: "Connection pool", body: BEFORE, sources: [source.id] }]);
  const pages = await memory.api("GET", "/pages?workspace=atlas");
  return { agent, session, page: pages.items[0].id };
}
const edit = (agent: Agent, session: string) => agent.change(session, NOTE, [{ op: "update_page", address: "database/pool", base_revision: 1, body: AFTER }]);

async function protect(page: Page, id: string) {
  await visit(page, `#/knowledge/${id}`);
  await button(page.locator(".reader"), "Protect").click();
  await expect(button(page.locator(".reader"), "Protected")).toHaveAttribute("aria-pressed", "true");
}

async function openHeld(page: Page) {
  // The badge of the rail tells that something waits.
  await page.getByRole("link", { name: "Review, 1 waiting" }).click();
  await page.locator(".entry-row", { hasText: NOTE }).click();
  const change = page.locator(".reader.change");
  await expect(change.locator(".held-why")).toContainText("The page is protected.");
  await expect(change.locator('.diff-line[data-kind="removed"] code')).toContainText(BEFORE);
  await expect(change.locator('.diff-line[data-kind="added"] code')).toContainText(AFTER);
  return change;
}

test("a change of a protected page waits, and approve applies it", async ({ page, memory }) => {
  const { agent, session, page: id } = await pool(memory);
  await openApp(page, memory);
  await protect(page, id);
  const receipt = await edit(agent, session);
  expect(receipt.state).toBe("held");
  expect(receipt.held_because).toEqual(["protected"]);
  expect((await memory.api("GET", `/pages/${id}`)).body).toBe(BEFORE);

  const change = await openHeld(page);
  await shot(page, "review-held");
  await button(change, "Approve").click();
  await expect(toast(page, "Approved")).toBeVisible();

  await visit(page, `#/knowledge/${id}`);
  await expect(page.locator(".reader .prose")).toContainText(AFTER);
  await expect(page.locator(".reader-state")).toContainText("revision 2");
  expect((await memory.api("GET", `/pages/${id}`)).revision).toBe(2);
});

test("a rejected change leaves the page as it was", async ({ page, memory }) => {
  const { agent, session, page: id } = await pool(memory);
  await openApp(page, memory);
  await protect(page, id);
  const receipt = await edit(agent, session);

  const change = await openHeld(page);
  await button(change, "Reject").click();
  await page.locator("dialog textarea").fill("The database cannot take that.");
  await page.locator("dialog .solid").click();
  await expect(toast(page, "Rejected")).toBeVisible();
  await visit(page, `#/review/${receipt.id}?state=all`);
  await expect(page.locator(".change-state")).toContainText("rejected");
  await expect(page.locator(".state-line")).toContainText("The database cannot take that.");

  await visit(page, `#/knowledge/${id}`);
  await expect(page.locator(".reader .prose")).toContainText(BEFORE);
  await expect(page.locator(".reader-state")).toContainText("revision 1");
  const stored = await memory.api("GET", `/pages/${id}`);
  expect([stored.revision, stored.body]).toEqual([1, BEFORE]);
});

test("undo with a comment restores the page and tells the next session", async ({ page, memory }) => {
  const { agent, session, page: id } = await pool(memory);
  await openApp(page, memory);
  const receipt = await edit(agent, session);
  expect(receipt.state).toBe("applied");

  await visit(page, `#/review/${receipt.id}?state=all`);
  await button(page.locator(".reader.change"), "Take it back").click();
  const comment = "64 connections are too many for this database.";
  await page.locator("dialog textarea").fill(comment);
  await page.locator("dialog .solid").click();
  await expect(toast(page, "correction")).toBeVisible();
  await expect(page.locator(".change-state")).toContainText("taken back");
  await shot(page, "review-taken-back");

  await visit(page, `#/knowledge/${id}`);
  await expect(page.locator(".reader .prose")).toContainText(BEFORE);
  await expect(page.locator(".reader-state")).toContainText("revision 3");
  await expect(page.locator(".corrections")).toContainText(comment);
  await shot(page, "page-corrected");

  const next = await agent.open("atlas", { task: "Pool size" });
  const corrections = next.context.slice(next.context.indexOf("## Corrections by people"), next.context.indexOf("## Most valuable"));
  expect(corrections).toContain(comment);
  expect(corrections).toContain("database/pool");
});

test("the first change that waits opens by itself on a wide window", async ({ page, memory }) => {
  const { agent, session, page: id } = await pool(memory);
  await memory.api("PATCH", `/pages/${id}`, { protected: true });
  await edit(agent, session);
  await openApp(page, memory, "#/review");
  await expect(page.locator(".entry-row", { hasText: NOTE })).toBeVisible();
  await expect(page.locator(".held-why")).toContainText("The page is protected.");
});
