import type { Page } from "@playwright/test";
import { expect, test as base } from "../support/fixtures.ts";
import { Memory } from "../support/memory.ts";
import { button, openApp, shot, toast, visit } from "../support/ui.ts";

// The secrets are made here, so that no file of the repository has something that looks like a real one.
const AWS = "AKIA" + "QJ7E2EFAKEKEY234";
const GITHUB = "ghp_" + "e2eFakeTokenOnlyForTheTest0123456789".slice(0, 36);
const PRIVATE = "the-door-code-is-4711-e2e";
const SECRETS = [AWS, GITHUB, PRIVATE];
const TEXT = `The deploy uses ${AWS} and the token ${GITHUB} today.\n\n<private>${PRIVATE}</private>\n\nThe rest is public.`;

/** A server that logs all that it can: the logs must not have the secrets either. */
const test = base.extend<{ memory: Memory }>({
  memory: async ({ problems }, use) => {
    const memory = await Memory.start({ RUST_LOG: "trace" });
    try {
      await use(memory);
    } finally {
      problems.end();
      await memory.close();
    }
  },
});

function clean(where: string, text: string) {
  for (const s of SECRETS) expect(text.includes(s), `${where} has the secret ${s.slice(0, 8)}…`).toBe(false);
}
async function cleanPage(page: Page, where: string) {
  await expect(page.locator(".loading")).toHaveCount(0);
  clean(where, await page.content());
  clean(`${where} (storage)`, await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage })));
}

test("a secret is not in the UI, not in the API and not in the files", async ({ page, memory }) => {
  const agent = await memory.agent("claude-code");
  const { session, context } = await agent.open("atlas", { task: `Deploy with ${GITHUB}` });
  clean("context", context);
  // Two secrets must not become one topic, so a topic with a secret is refused (CONTRACT, "Saving").
  const refused = await agent.fail("memory_save", { session, type: "note", title: "Deploy token", content: TEXT, topic: `deploy ${AWS}` });
  expect(refused.code).toBe("invalid");
  clean("error of a refused topic", JSON.stringify(refused));
  const saved = await agent.save(session, "note", `Deploy token ${GITHUB}`, TEXT, { topic: "deploy token" });
  expect(saved.redacted).toBeGreaterThanOrEqual(4);
  const changed = await agent.change(session, `Page about ${AWS}`, [{ op: "create_page", address: "operations/deploy", type: "guide", title: `Deploy with ${AWS}`, body: TEXT, sources: [saved.id] }]);
  expect(changed.redacted).toBeGreaterThanOrEqual(3);
  const searched = await agent.call("memory_search", { session, query: `deploy ${GITHUB}` });
  clean("search of the agent", searched);
  clean("read", await agent.call("memory_read", { session, items: [saved.id, "operations/deploy"] }));
  clean("error of a tool", JSON.stringify(await agent.fail("memory_save", { session, type: GITHUB, title: "t", content: "c" })));
  clean("error of a read", JSON.stringify(await agent.fail("memory_read", { session, items: [AWS] })));
  await agent.call("memory_close", { session, summary: `I used ${GITHUB} and ${AWS}. <private>${PRIVATE}</private>`, misleading: [{ item: saved.id, why: `It had ${AWS}` }] });

  // A person writes one too.
  await openApp(page, memory, "#/journal");
  await page.keyboard.press("n");
  await page.getByLabel("Title").fill(`Token of the person ${GITHUB}`);
  await page.getByLabel("Text", { exact: true }).fill(TEXT);
  await button(page.locator("dialog"), "Save").click();
  await expect(toast(page, /secrets were removed/)).toBeVisible();

  await visit(page, `#/journal/${saved.id}`);
  await expect(page.locator(".reader .prose")).toContainText("[redacted]");
  await expect(page.locator(".reader .prose")).toContainText("The rest is public.");
  await shot(page, "entry-redacted");
  await cleanPage(page, "entry view");
  const pageId: string = (await memory.api("GET", "/pages")).items[0].id;
  await visit(page, `#/knowledge/${pageId}`);
  await expect(page.locator(".reader .prose")).toContainText("[redacted]");
  await cleanPage(page, "page view");
  await visit(page, "#/sessions");
  await page.locator(".entry-row", { hasText: "Deploy with" }).click();
  await expect(page.locator(".split-detail .activity").first()).toBeVisible();
  await cleanPage(page, "session view");
  await visit(page, "#/review?state=all");
  await page.locator(".entry-row", { hasText: "Page about" }).click();
  await expect(page.locator(".diff").first()).toBeVisible();
  await cleanPage(page, "review view");
  await visit(page, "#/home");
  await expect(page.locator(".numbers")).toBeVisible();
  await cleanPage(page, "home");

  // All that the API can give.
  const paths = ["/status", "/workspaces", "/overview", "/graph", "/entries?state=all", "/pages", "/changes", "/sessions", "/activity", "/health", "/keys", "/search?q=deploy&include_hidden=true", "/search?q=door"];
  for (const e of (await memory.api("GET", "/entries?state=all")).items) paths.push(`/entries/${e.id}`);
  for (const c of (await memory.api("GET", "/changes")).items) paths.push(`/changes/${c.id}`);
  for (const s of (await memory.api("GET", "/sessions")).items) paths.push(`/sessions/${s.id}`);
  paths.push(`/pages/${pageId}`, `/pages/${pageId}/revisions/1`);
  for (const path of paths) clean(path, JSON.stringify(await memory.api("GET", path)));

  // All files, while the server runs (with the write-ahead log) and after it ends.
  const files = async (when: string) => {
    const all = await memory.files();
    expect(all.map((f) => f.path.split("/").at(-1))).toContain("memory.db");
    for (const f of all) for (const s of SECRETS) expect(f.bytes.includes(s), `${f.path} has a secret ${when}`).toBe(false);
  };
  await files("while the server runs");
  await page.goto("about:blank");
  await agent.close();
  await memory.stop();
  await files("after the server ended");
  clean("the log of the server", memory.output);
});
