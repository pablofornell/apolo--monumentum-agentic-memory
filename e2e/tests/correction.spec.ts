import { expect, test } from "../support/fixtures.ts";
import { button, openApp, row, shot, toast, visit } from "../support/ui.ts";

test("the correction of a person shows in the next search of the agent", async ({ page, memory }) => {
  const agent = await memory.agent("claude-code");
  const { session } = await agent.open("atlas", { task: "Rate limits" });
  const wrong = await agent.save(session, "fact", "The rate limit is 1000 per minute", "The gateway refuses more than 1000 requests per minute.");
  expect(await agent.call("memory_search", { session, query: "rate limit" })).not.toContain("CORRECTED");

  await openApp(page, memory, "#/journal");
  await row(page, "The rate limit is 1000").click();
  await button(page.locator(".reader"), "Correct").click();
  await page.locator("dialog textarea").fill("The rate limit is 600 per minute, not 1000.");
  await page.locator("dialog .solid").click();
  await expect(toast(page, "Saved.")).toBeVisible();
  await expect(page.locator(".corrections")).toContainText("600 per minute");
  await shot(page, "entry-corrected");

  const found = await agent.call("memory_search", { session, query: "rate limit" });
  const correction = (await memory.api("GET", `/entries/${wrong.id}`)).corrections[0];
  expect(found).toContain(`${wrong.id} · fact`);
  expect(found).toContain(`CORRECTED by a person: read ${correction.id}`);
  expect(found).toContain("600 per minute, not 1000");
  const read = await agent.call("memory_read", { session, items: [wrong.id] });
  expect(read).toContain(`CORRECTION by a person about ${wrong.id}`);
  expect(read).toContain("600 per minute, not 1000");

  await visit(page, "#/journal?type=correction");
  await expect(row(page, "600 per minute")).toBeVisible();
});
