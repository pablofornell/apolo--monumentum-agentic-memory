import { expect, test } from "../support/fixtures.ts";
import { button, openApp, row, shot, visit } from "../support/ui.ts";

/** What the browser writes when the server is away. */
const AWAY = [/net::ERR_CONNECTION_REFUSED/, /net::ERR_INCOMPLETE_CHUNKED_ENCODING/, /net::ERR_EMPTY_RESPONSE/, /net::ERR_CONNECTION_RESET/];

test("the link with the key opens the app, and the key leaves the address", async ({ page, memory }) => {
  await page.goto(`${memory.url}/#key=${memory.owner}`);
  await expect(page.locator(".app")).toBeVisible();
  await expect(page).toHaveURL(`${memory.url}/#/home`);
  // Also the history has no entry with the key.
  expect(await page.evaluate(() => history.length)).toBeLessThanOrEqual(2);
  await page.goBack();
  expect(page.url()).not.toContain(memory.owner);
});

test("a reload keeps the session", async ({ page, memory }) => {
  await openApp(page, memory);
  await page.reload();
  await expect(page.locator(".app")).toBeVisible();
  await expect(page.locator(".door")).toHaveCount(0);
  expect(page.url()).not.toContain("mm_");
});

test("a wrong key shows the message", async ({ page, memory, problems }) => {
  problems.allow(/status of 401/);
  await page.goto(`${memory.url}/#key=mm_${"x".repeat(40)}`);
  await expect(page.locator(".door-error")).toContainText("The key is not correct.");
  await expect(page.locator(".app")).toHaveCount(0);
  expect(page.url()).not.toContain("mm_");
  await shot(page, "door-wrong-key");
});

test("the server stops and comes back", async ({ page, memory, problems }) => {
  problems.allow(...AWAY);
  await openApp(page, memory, "#/journal");
  // The code of a view loads when the view opens first: wait until it is here.
  await expect(page.getByRole("heading", { name: "Journal", exact: true })).toBeVisible();
  await memory.stop();
  await expect(page.locator(".link-state")).toHaveAttribute("data-state", "lost");
  await expect(page.locator(".link-state")).toContainText("Server lost");
  await memory.restart();
  await expect(page.locator(".link-state")).toHaveAttribute("data-state", "live", { timeout: 40_000 });
  // The stream of events works again.
  await memory.api("POST", "/entries", { workspace: "shared", type: "note", title: "Written after the restart", content: "It shows without a reload." });
  await expect(row(page, "Written after the restart")).toBeVisible();
});

test("the door opens by itself when the server is back", async ({ page, memory, problems }) => {
  problems.allow(...AWAY, /status of 401/);
  await page.goto(`${memory.url}/#key=mm_${"x".repeat(40)}`);
  await expect(page.locator(".door-error")).toBeVisible();
  await memory.stop();
  await page.getByLabel("Key").fill(memory.owner);
  await page.getByRole("button", { name: "Open", exact: true }).click();
  await expect(page.locator(".door-error")).toContainText("The server does not answer.");
  await expect(page.locator(".door-error")).toContainText(/next try|tries again|Trying/);
  await memory.restart();
  await expect(page.locator(".app")).toBeVisible({ timeout: 40_000 });
});

test("a view that failed while the server was away opens with Try again", async ({ page, memory, problems }) => {
  problems.allow(...AWAY, /dynamically imported module/);
  await openApp(page, memory, "#/home");
  await expect(page.getByRole("heading", { name: "This memory is empty" })).toBeVisible();
  await memory.stop();
  await expect(page.locator(".link-state")).toHaveAttribute("data-state", "lost");
  // The first look at a view asks the server for its code.
  await visit(page, "#/settings");
  await expect(page.locator(".failure")).toContainText("This view has an error");
  await memory.restart();
  await expect(page.locator(".link-state")).toHaveAttribute("data-state", "live", { timeout: 40_000 });
  await button(page, "Try again").click();
  await expect(page.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
});

test("the error of one view does not hide the other views", async ({ page, memory, problems }) => {
  problems.allow(...AWAY, /dynamically imported module/);
  await openApp(page, memory, "#/home");
  const home = page.getByRole("heading", { name: "This memory is empty" });
  await expect(home).toBeVisible();
  await memory.stop();
  await visit(page, "#/settings");
  await expect(page.locator(".failure")).toContainText("This view has an error");
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Home", exact: true }).click();
  // Home can say that the server does not answer, but the error of Settings must not stay on it.
  await expect(page.getByRole("heading", { name: "This view has an error" })).toHaveCount(0);
  await memory.restart();
  await expect(home).toBeVisible({ timeout: 40_000 });
});
