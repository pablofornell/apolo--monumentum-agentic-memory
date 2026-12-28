import { expect, test } from "../support/fixtures.ts";
import { button, openApp, shot, toast } from "../support/ui.ts";

test("a reader key sees only the reader tools, and stops when it is removed", async ({ page, memory }) => {
  await memory.api("POST", "/workspaces", { name: "atlas", purpose: "The API service" });
  await openApp(page, memory, "#/agents");
  await button(page, "New key").click();
  await page.getByLabel("Name").fill("e2e reader");
  await page.getByRole("button", { name: "Role: curator" }).click();
  await page.getByRole("menuitemradio", { name: /^reader/ }).click();
  await button(page, "Make the key").click();
  const secret = (await page.locator(".secret pre").innerText()).trim();
  expect(secret).toMatch(/^mm_[0-9A-Za-z]{40}$/);
  await shot(page, "new-key");
  await button(page, "I have it").click();
  const key = page.locator("tr", { hasText: "e2e reader" });
  await expect(key).toContainText("reader");
  await expect(page.locator("body")).not.toContainText(secret);

  const reader = await memory.agentWithKey(secret, "e2e reader");
  expect(await reader.tools()).toEqual(["memory_open", "memory_search", "memory_read", "memory_close"]);
  const { session } = await reader.open("atlas", { task: "Read only" });
  expect((await reader.fail("memory_save", { session, type: "note", title: "No", content: "A reader cannot write." })).code).toBe("forbidden");
  await shot(page, "agents");

  await page.getByRole("button", { name: "Remove e2e reader" }).click();
  await page.locator("dialog .solid").click();
  await expect(toast(page, "The key is gone.")).toBeVisible();
  await expect(key).toHaveCount(0);
  expect((await reader.fail("memory_search", { session, query: "atlas" })).code).toBe("unauthorized");
  expect((await reader.fail("memory_open", { workspace: "atlas" })).code).toBe("unauthorized");
});
