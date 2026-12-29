// Does each important action in a real browser against the mock: `npm run flows`.
import { mkdir } from "node:fs/promises";
import { chromium, expect } from "@playwright/test";
import { serve } from "./serve.mjs";

// One flow: `npm run flows -- "part of its name"`.

const out = new URL("../test-results/flows/", import.meta.url).pathname;
await mkdir(out, { recursive: true });
const { base, close } = await serve(process.env.DIST);
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const says = (p, t) => expect(p.locator(".toast", { hasText: t }).first()).toBeVisible();
const button = (p, name) => p.getByRole("button", { name, exact: true }).first();
/** Goes to a view as a link does, without a new start of the page. */
const visit = async (p, hash) => { await p.evaluate((h) => void (location.hash = h), hash); await p.waitForTimeout(150); };
/** Another agent writes an entry. `write`: and this page gets no event about it. */
const write = (p, title) => p.evaluate((t) => { const { db } = mock; const like = db.entries.find((e) => e.workspace === "atlas-api" && e.type === "note"); const now = Date.now(); db.entries.push({ ...like, id: `e_${Math.random().toString(36).slice(2, 12).padEnd(10, "0")}`, title: t, content: "Written by another agent.", topic: null, superseded_by: null, expires_at: null, history: [], created_at: now, updated_at: now, fresh_from: now }); return db.entries.at(-1).id; }, title);
const saved = async (p, title) => { const id = await write(p, title); await p.evaluate((x) => mock.act({ workspace: "atlas-api", action: "save", items: [x] }), id); };
/** Chooses a workspace as a person does: the button in the rail, a part of the name, Enter. */
const pick = async (p, name) => { await p.locator(".rail-workspace").click(); await p.getByLabel("Find a workspace").fill(name); await expect(p.locator('#workspaces [aria-selected="true"]')).toContainText(name); await p.keyboard.press("Enter"); await expect(p.locator(".rail-workspace")).toContainText(name); };
const pageId = (p, address) => p.evaluate((a) => mock.db.pages.find((x) => x.address === a).id, address);
const FLOWS = {
  async "save an entry, then pin, verify and give it an end"(p) {
    await p.keyboard.press("n");
    await p.getByLabel("Title").fill("The flow test wrote this");
    await p.getByLabel("Text", { exact: true }).fill("With `code` and <img src=x onerror=alert(1)>");
    await button(p, "Save").click();
    await p.goto(`${p.url().split("#")[0]}#/journal`);
    await p.locator(".entry-row", { hasText: "The flow test wrote this" }).click();
    await expect(p.locator(".prose")).toContainText("<img src=x");
    expect(await p.locator(".prose img").count()).toBe(0);
    await button(p, "Pin").click();
    await expect(p.locator(".reader button[aria-pressed=true]", { hasText: "Pinned" })).toBeVisible();
    await button(p, "Verify").click();
    await expect(p.locator(".reader button[aria-pressed=true]", { hasText: "Verified" })).toBeVisible();
    await button(p, "More actions").click();
    await p.locator(".menu-item", { hasText: "expiry date" }).click();
    await p.locator("dialog input[type=date]").fill("2031-05-01");
    await p.locator("dialog .solid").click();
    await expect(p.locator(".clock")).toContainText("2031");
  },
  async "correct an entry"(p) {
    await p.goto(`${p.url().split("#")[0]}#/journal?type=lesson`);
    await p.locator(".entry-row").nth(1).click();
    await button(p, "Correct").click();
    await p.locator("dialog input").first().fill("This is not true");
    await p.locator("dialog textarea").fill("It is the opposite.");
    await p.locator("dialog .solid").click();
    await expect(p.locator(".corrections")).toContainText("This is not true");
    await expect(p.locator(".evidence [data-fact=corrected] a:not([href])")).toBeVisible();
  },
  async "edit a page, while an agent changes it"(p) {
    await p.goto(`${p.url().split("#")[0]}#/knowledge`);
    await p.locator(".tree-row", { hasText: "Rate limits" }).click();
    await button(p, "Edit").click();
    await p.locator(".cm-content").click();
    await p.keyboard.press("Control+End");
    await p.keyboard.type("\nMy own line.");
    await p.keyboard.press("Control+s");
    await expect(p.locator(".stale")).toContainText("codex");
    await p.waitForTimeout(500);
    await p.screenshot({ path: `${out}stale.png` });
    await button(p, "Keep mine, and edit").click();
    await expect(p.locator(".cm-content")).toContainText("My own line.");
    await button(p, "Save").click();
    await expect(p.locator(".reader .prose")).toContainText("My own line.");
  },
  async "approve, then take it back"(p) {
    await p.goto(`${p.url().split("#")[0]}#/review`);
    await p.locator(".entry-row", { hasText: "Raise the pool" }).click();
    await button(p, "Approve").click();
    await says(p, "Approved");
    await p.locator(".toast button", { hasText: "Show" }).click();
    await button(p, "Take it back").click();
    await p.locator("dialog textarea").fill("The machines have 8 cores.");
    await p.locator("dialog .solid").click();
    await says(p, "correction");
    await expect(p.locator(".change-state")).toContainText(/taken back|undone/i);
  },
  async "approve a proposal about an old text"(p) {
    await p.goto(`${p.url().split("#")[0]}#/review`);
    await p.locator(".entry-row", { hasText: "Raise the pool" }).click();
    await button(p, "Approve").click();
    await expect(p.locator(".problem")).toContainText("The proposal is old");
    await expect(p.locator(".problem .diff")).toContainText("(codex)");
    await p.locator(".problem button", { hasText: "Reject" }).click();
    await p.locator("dialog .solid").click();
    await expect(p.locator(".change-state")).toContainText("rejected");
  },
  async "reject"(p) {
    await p.goto(`${p.url().split("#")[0]}#/review`);
    await p.locator(".entry-row", { hasText: "Describe the bucket" }).click();
    await button(p, "Reject").click();
    await p.locator("dialog .solid").click();
    await says(p, "Rejected");
  },
  async "make a page and protect it"(p) {
    await p.goto(`${p.url().split("#")[0]}#/knowledge/new`);
    await p.getByLabel("Title").fill("Rounding of invoices");
    await p.getByPlaceholder("area/name").fill("billing/rounding");
    await p.locator(".cm-content").click();
    await p.keyboard.type("Round each line. See [[nowhere/at-all]].");
    await button(p, "Save").click();
    await expect(p.locator(".reader h1")).toContainText("Rounding");
    await expect(p.locator(".prose .broken")).toBeVisible();
    await button(p, "Protect").click();
    await expect(p.locator(".reader button[aria-pressed=true]", { hasText: "Protected" })).toBeVisible();
  },
  async "make and remove a key"(p) {
    await p.goto(`${p.url().split("#")[0]}#/agents`);
    await button(p, "New key").click();
    await p.getByLabel("Name").fill("flow");
    await button(p, "Make the key").click();
    await expect(p.locator(".secret").first()).toContainText("mm_");
    await button(p, "I have it").click();
    const row = p.locator("tr", { hasText: "flow" });
    await row.locator("button").click();
    await p.locator("dialog .solid").click();
    await expect(row).toHaveCount(0);
  },
  async "change a lifetime and take the default again"(p) {
    await p.goto(`${p.url().split("#")[0]}#/settings`);
    const row = p.locator(".lifetimes tr", { hasText: "lesson" });
    await row.locator(".select").click();
    await p.locator(".menu-item", { hasText: "90 days" }).click();
    await expect(row).toContainText("Reset");
    await row.locator(".text-button").click();
    await expect(row).not.toContainText("Reset");
    await p.getByRole("radio", { name: "Marble" }).click();
    await expect(p.locator("html")).toHaveAttribute("data-ground", "marble");
  },
  async "hidden results with one click, palette and keys"(p) {
    await p.keyboard.press("Control+k");
    await p.keyboard.type("axum");
    await p.waitForTimeout(400);
    await p.keyboard.press("Enter");
    await expect(p).toHaveURL(/#\/(journal|knowledge|search)/);
    await p.goto(`${p.url().split("#")[0]}#/search?q=changed`);
    await p.getByLabel("Include hidden items").click();
    await expect(p).toHaveURL(/hidden=1/);
    await p.keyboard.press("Escape");
    await p.locator("body").click({ position: { x: 5, y: 700 } });
    await p.keyboard.press("g");
    await p.keyboard.press("j");
    await expect(p).toHaveURL(/#\/journal/);
  },
  async "the graph with the keyboard only"(p) {
    await p.goto(`${p.url().split("#")[0]}#/graph`);
    await p.waitForFunction(() => document.querySelector(".graph-over")?.dataset.still === "true" && !document.querySelector(".graph-busy"), null, { timeout: 30_000 });
    await p.locator(".graph-over").focus();
    await p.keyboard.press("ArrowRight");
    await expect(p.locator(".graph-side .reader")).toBeVisible();
    const first = p.url();
    await p.keyboard.press("ArrowDown");
    await expect.poll(() => p.url()).not.toBe(first);
    await p.keyboard.press("Enter");
    await expect(p).toHaveURL(/#\/(journal|knowledge)\//);
  },
  async "delete an entry for ever"(p) {
    const e = await p.evaluate(() => {
      const { db } = mock;
      const { id, title } = db.entries.find((x) => x.title === "The NAS runs its own jobs at 03:00");
      localStorage.setItem(`monumentum.draft.new from ${id}`, "{}");
      localStorage.setItem("monumentum.draft.new", "{}");
      return { id, title };
    });
    await visit(p, `#/journal/${e.id}?state=all`);
    const dialog = p.locator("dialog[open].dialog");
    const ask = async () => { await button(p, "More actions").click(); await p.locator(".menu-item", { hasText: "Delete for ever" }).click(); };
    await ask();
    await expect(dialog).toContainText("Nothing brings it back");
    // What stays: the page that cites it, and the correction about it.
    await expect(dialog.locator(".removal-list a")).toHaveText(["When backups run", "The NAS starts its own jobs at 04:00"]);
    await expect(button(dialog, "Cancel")).toBeFocused();
    // The keys that end a dialog do not delete.
    for (const key of ["Enter", "Escape", "Control+Enter"]) {
      if (!(await dialog.count())) await ask();
      await p.keyboard.press(key);
      expect(await p.evaluate((id) => mock.db.entries.some((x) => x.id === id), e.id)).toBe(true);
    }
    // The milder way is one click away.
    if (!(await dialog.count())) await ask();
    await button(dialog, "Set an expiry date").click();
    await expect(dialog).toContainText("Last day");
    await p.keyboard.press("Escape");
    // And now for ever. No view asks for the entry again.
    await p.evaluate(() => ((mock.seen = []), (mock.delay = (path) => (mock.seen.push(path), 0))));
    await ask();
    await button(dialog, "Delete for ever").click();
    await says(p, "The entry is deleted");
    await expect(p.locator(".toast button", { hasText: "Undo" })).toHaveCount(0);
    await expect(p).toHaveURL(/#\/journal\?state=all$/);
    await expect(p.locator("#journal")).toBeFocused();
    await p.waitForTimeout(700);
    const seen = await p.evaluate((id) => mock.seen.filter((x) => x.includes(id)), e.id);
    expect(seen).toEqual([`/entries/${e.id}`]);
    expect(await p.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("monumentum.draft")))).toEqual(["monumentum.draft.new"]);
    // The page keeps only the id of its source, and the log has no title.
    await visit(p, `#/knowledge/${await pageId(p, "backups/schedule")}`);
    await expect(p.locator(".links li", { hasText: "deleted" })).toContainText(e.id);
    await expect(p.locator(".links li a", { hasText: e.id })).toHaveCount(0);
    await visit(p, "#/home");
    await expect(p.locator(".live .activity", { hasText: "deleted an entry" }).first()).toContainText(e.id);
  },
  async "delete a page for ever, also beside the graph"(p) {
    const id = await pageId(p, "http/errors");
    await visit(p, `#/knowledge/${id}?edit=1`);
    await p.getByLabel("Title", { exact: true }).fill("A title that nobody saved");
    await p.waitForTimeout(600);
    await visit(p, `#/knowledge/${id}`);
    await button(p, "More actions").click();
    await p.keyboard.press("End");
    await p.keyboard.press("Enter");
    const dialog = p.locator("dialog[open].dialog");
    await expect(dialog).toContainText("have a link to it");
    await button(dialog, "Retire the page").click();
    await expect(dialog).toContainText("Replaced by");
    await p.keyboard.press("Escape");
    await button(p, "More actions").click();
    await p.locator(".menu-item", { hasText: "Delete for ever" }).click();
    await button(dialog, "Delete for ever").click();
    await says(p, "The page is deleted");
    await expect(p).toHaveURL(/#\/knowledge$/);
    await expect(p.locator("#tree")).toBeFocused();
    await expect(p.locator(".tree-row", { hasText: "Errors" })).toHaveCount(0);
    expect(await p.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("monumentum.draft")))).toEqual([]);
    const next = await pageId(p, "http/pagination");
    await visit(p, `#/graph/${next}`);
    await button(p.locator(".graph-side"), "More actions").click();
    await p.locator(".menu-item", { hasText: "Delete for ever" }).click();
    await button(dialog, "Delete for ever").click();
    await says(p, "The page is deleted");
    await expect(p).toHaveURL(/#\/graph$/);
    await expect(p.locator(".graph-side")).toHaveCount(0);
    await expect(p.locator(".graph-over")).toBeFocused();
  },
  async "delete a workspace for ever"(p) {
    await p.evaluate(() => { localStorage.setItem("monumentum.draft.new", JSON.stringify({ workspace: "lumen-web" })); localStorage.setItem("monumentum.draft.new at a/b", JSON.stringify({ workspace: "atlas-api" })); });
    await pick(p, "lumen-web");
    await visit(p, "#/settings/shared");
    await expect(p.locator(".lifetimes")).toBeVisible();
    await expect(button(p, "Delete the workspace")).toHaveCount(0);
    await visit(p, "#/settings/lumen-web");
    await button(p, "Delete the workspace").click();
    const dialog = p.locator("dialog[open].dialog");
    const name = dialog.getByLabel("Type the name to confirm");
    const counts = await p.evaluate(() => [mock.db.entries.filter((e) => e.workspace === "lumen-web").length, mock.db.pages.filter((x) => x.workspace === "lumen-web" && x.status !== "deprecated").length]);
    await expect(dialog).toContainText(`${counts[0]} entries, ${counts[1]} pages`);
    await expect(name).toBeFocused();
    await expect(dialog).toContainText("The name is lumen-web");
    await name.fill("lumen");
    await expect(button(dialog, "Delete for ever")).toBeDisabled();
    await p.keyboard.press("Enter");
    expect(await p.evaluate(() => mock.db.workspaces.some((w) => w.name === "lumen-web"))).toBe(true);
    await name.fill("lumen-web");
    await p.evaluate(() => ((mock.seen = []), (mock.delay = (path) => (mock.seen.push(path), 0))));
    await p.keyboard.press("Enter");
    await says(p, "You see all workspaces now");
    await expect(p.locator(".toast")).toHaveCount(1);
    await expect(p.locator(".rail-workspace")).toContainText("All workspaces");
    await expect(p.locator(".workspace-title")).not.toContainText("lumen-web");
    await expect(button(p, "Change")).toBeFocused();
    await visit(p, "#/workspaces");
    await expect(p.locator(".ws-row", { hasText: "atlas-api" })).toHaveCount(1);
    await expect(p.locator(".ws-row", { hasText: "lumen-web" })).toHaveCount(0);
    for (const v of ["home", "journal", "knowledge", "review", "sessions", "health"]) { await visit(p, `#/${v}`); await expect(p.locator(".failure")).toHaveCount(0); }
    expect(await p.evaluate(() => mock.seen.filter((x) => x.includes("lumen-web")))).toEqual(["/workspaces/lumen-web"]);
    expect(await p.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("monumentum.draft")))).toEqual(["monumentum.draft.new at a/b"]);
  },
  async "somebody else deletes what is in view"(p) {
    const gone = (x) => p.evaluate((q) => {
      const { db } = mock;
      if (q.id) db.entries = db.entries.filter((e) => e.id !== q.id);
      else for (const k of ["entries", "pages", "links", "changes", "sessions", "activity"]) db[k] = db[k].filter((e) => e.workspace !== q.workspace);
      if (!q.id) db.workspaces = db.workspaces.filter((w) => w.name !== q.workspace);
      mock.act({ workspace: q.workspace, action: "delete", actor: "ben", items: q.id ? [q.id] : [] });
    }, x);
    const e = await p.evaluate(() => { const x = mock.db.entries.find((y) => y.title === "A pool of 100 is slower than a pool of 17"); return { id: x.id, workspace: x.workspace, content: x.content }; });
    await visit(p, `#/journal/${e.id}`);
    await expect(p.locator(".reader .prose")).toBeVisible();
    await gone({ id: e.id, workspace: e.workspace });
    await expect(p.locator(".split-detail .failure")).toContainText(`There is no entry ${e.id}`);
    await expect(p.locator(".reader")).toHaveCount(0);
    // A page that is open in the editor: the text stays.
    const id = await pageId(p, "http/rate-limits");
    await visit(p, `#/knowledge/${id}?edit=1`);
    await p.locator(".cm-content").click();
    await p.keyboard.type("My own words. ");
    await p.evaluate((x) => { mock.db.pages = mock.db.pages.filter((y) => y.id !== x); mock.act({ workspace: "atlas-api", action: "delete", actor: "ben", items: [x] }); }, id);
    await expect(p.locator(".notice.alert")).toContainText("Somebody deleted this page");
    await expect(p.locator(".cm-content")).toContainText("My own words.");
    await visit(p, "#/home");
    await pick(p, "harbor-infra");
    await gone({ workspace: "harbor-infra" });
    await says(p, "The workspace harbor-infra was deleted");
    await expect(p.locator(".rail-workspace")).toContainText("All workspaces");
    await expect(p.locator(".live")).toContainText("deleted the workspace harbor-infra");
  },
  async "workspaces: find one of many with the keyboard, and come back to the same view"(p) {
    const box = p.getByLabel("Find a workspace");
    const chosen = p.locator('#workspaces [aria-selected="true"]');
    await visit(p, "#/journal?type=lesson");
    await p.keyboard.press("g");
    await p.keyboard.press("w");
    await expect(box).toBeFocused();
    await expect(p.locator(".rail-workspace")).toHaveAttribute("aria-current", "page");
    await expect(p.locator(".rail-nav [aria-current]")).toHaveCount(0);
    await expect(p.locator(".search-info")).toContainText("124 workspaces");
    // Only what is in view is in the page.
    expect(await p.locator("#workspaces [role=option]").count()).toBeLessThan(40);
    await expect(chosen).toContainText("All workspaces");
    for (let i = 0; i < 30; i++) await p.keyboard.press("ArrowDown");
    await expect(chosen).toBeInViewport();
    await expect(box).toHaveAttribute("aria-activedescendant", "workspaces-30");
    // Escape changes nothing.
    await p.keyboard.press("Escape");
    await expect(p).toHaveURL(/#\/journal\?type=lesson$/);
    await expect(p.locator(".rail-workspace")).toContainText("All workspaces");
    // A choice keeps the view and its filter.
    await pick(p, "kestrel-api");
    await expect(p).toHaveURL(/#\/journal\?type=lesson$/);
    await p.goBack();
    await expect(p).not.toHaveURL(/workspaces/);
    // An open item of a different workspace does not stay.
    const e = await p.evaluate(() => mock.db.entries.find((x) => x.workspace === "atlas-api" && x.type === "lesson").id);
    await visit(p, `#/journal/${e}`);
    await pick(p, "juno-web");
    await expect(p).toHaveURL(/#\/home$/);
    // The names match also by a part of the letters, and nothing is a state too.
    await p.locator(".rail-workspace").click();
    await box.fill("zzzz");
    await expect(p.locator(".workspaces .empty")).toContainText('No workspace matches "zzzz"');
    await p.keyboard.press("Enter");
    await expect(p).toHaveURL(/#\/workspaces$/);
    await button(p.locator(".workspaces .empty"), "New workspace").click();
    const dialog = p.locator("dialog[open].dialog");
    await expect(dialog.locator("input").first()).toHaveValue("zzzz");
    await p.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await box.fill("");
    // Order, and it stays for the next time.
    await p.getByRole("radio", { name: "Name" }).click();
    await expect(p.locator("#workspaces .ws-row").nth(1)).toContainText("apolo-api");
    await p.reload();
    await expect(p.getByRole("radio", { name: "Name" })).toHaveAttribute("aria-checked", "true");
    await expect(chosen).toContainText("juno-web");
    await box.fill("invoice-archive");
    await p.locator(".ws-row", { hasText: "delta--" }).getByRole("button").click();
    await expect(p).toHaveURL(/#\/settings\/delta--/);
  },
  async "workspaces: the settings of one, without a change of the view"(p) {
    await visit(p, "#/settings/atlas-api");
    await button(p, "Change").click();
    await expect(p.locator(".ws-row", { hasText: "All workspaces" })).toHaveCount(0);
    await p.getByLabel("Find a workspace").fill("lumen");
    await p.keyboard.press("Enter");
    await expect(p).toHaveURL(/#\/settings\/lumen-web$/);
    await expect(p.locator(".workspace-title")).toContainText("lumen-web");
    await expect(p.locator(".rail-workspace")).toContainText("All workspaces");
    await button(p, "Change").click();
    await p.keyboard.press("Escape");
    await expect(p).toHaveURL(/#\/settings\/lumen-web$/);
    await button(p, "Open").click();
    await expect(p.locator(".rail-workspace")).toContainText("lumen-web");
  },
  async "home: the log ends with a whole row, at each height"(p) {
    const log = p.locator(".live > .timeline");
    /** The last row that shows, against the end of the box. */
    const cut = () => log.evaluate((el) => { const last = el.lastElementChild.getBoundingClientRect(); return last.bottom - el.getBoundingClientRect().bottom; });
    for (const [width, height] of [[1440, 900], [1440, 700], [1280, 720], [960, 600], [900, 600], [2048, 1122], [2560, 1440], [390, 844]]) {
      await p.setViewportSize({ width, height });
      await p.waitForTimeout(200);
      expect(await cut(), `${width}x${height}`).toBeLessThanOrEqual(1);
      expect(await log.locator(".activity").count(), `${width}x${height}`).toBeGreaterThan(1);
      const home = await p.locator(".home").evaluate((el) => [el.scrollHeight, el.clientHeight, el.scrollWidth - el.clientWidth]);
      expect(home[2], `${width}x${height}`).toBe(0);
      // On a wide window the page has no scroll at all.
      if (width >= 2048) expect(home[0], `${width}x${height}`).toBeLessThanOrEqual(home[1] + 1);
    }
    await p.setViewportSize({ width: 1440, height: 900 });
    await p.waitForTimeout(300);
    const few = await log.locator(".activity").count();
    await button(p, "Show older").click();
    await expect.poll(() => log.locator(".activity").count()).toBeGreaterThan(few + 10);
    await button(p, "Show less").click();
    await expect(log.locator(".activity")).toHaveCount(few);
    // Many new events push the first rows out of the overview. The log keeps them, without a hole.
    await button(p, "Show older").click();
    await p.waitForTimeout(300);
    const before = await log.locator(".activity").count();
    for (let i = 0; i < 6; i++) await saved(p, `Event ${i}`);
    await p.waitForTimeout(2200);
    await expect.poll(() => log.locator(".activity").count()).toBeGreaterThanOrEqual(before + 6);
  },
  async "the choice of a workspace keeps a typed purpose"(p) {
    await visit(p, "#/settings/atlas-api");
    await p.getByLabel("Purpose").fill("Not saved yet");
    await button(p, "Change").click();
    await p.locator(".workspaces").waitFor();
    await p.locator(".palette-foot").click();
    await p.keyboard.press("Escape");
    await expect(p.getByLabel("Purpose")).toHaveValue("Not saved yet");
    await button(p, "Cancel").click();
    await expect(p.getByLabel("Purpose")).not.toHaveValue("Not saved yet");
  },
  async "a page with a corrected source, and the two ways to end it"(p) {
    const id = await pageId(p, "backups/schedule");
    await visit(p, "#/knowledge");
    await expect(p.locator(".tree-row", { hasText: "outdated" })).toHaveCount(1);
    await visit(p, `#/knowledge/${id}`);
    const notice = p.locator(".outdated");
    await expect(notice).toContainText("A person corrected a source of this page");
    await expect(notice).toContainText("The NAS starts its own jobs at 04:00");
    await expect(p.locator(".links li", { hasText: "The NAS runs its own jobs" })).toContainText("corrected");
    await button(notice, "Edit with the correction").click();
    await expect(p.locator(".page-sources")).toContainText("The NAS starts its own jobs at 04:00");
    await p.locator(".cm-content").click();
    await p.keyboard.type("The NAS starts at 04:00. ");
    await button(p, "Save").click();
    await expect(p.locator(".reader .prose")).toContainText("The NAS starts at 04:00.");
    await expect(notice).toHaveCount(0);
    await expect(p.locator(".tree-row .tag")).toHaveCount(0);
    // A person corrects the correction. The page knows only the old one, and it is verified: verify it once more.
    await p.evaluate((x) => {
      const { db } = mock;
      const c = db.entries.find((e) => e.title === "The NAS starts its own jobs at 04:00");
      Object.assign(c, { revision: 2, updated_at: Date.now() });
      Object.assign(db.pages.find((y) => y.id === x), { verified_by: "ana", verified_at: Date.now() - 1000 });
      mock.act({ workspace: c.workspace, action: "revise", items: [c.id] });
    }, id);
    await expect(notice).toBeVisible();
    await button(notice, "The page is right").click();
    await says(p, "The notice is gone");
    await expect(notice).toHaveCount(0);
  },
  async "a change with a deleted part has no way back"(p) {
    await visit(p, "#/review?state=all");
    const row = p.locator(".entry-row", { hasText: "Write down how to reach" });
    await expect(row).toContainText("a part was deleted");
    await row.click();
    await expect(p.locator(".erased")).toContainText("nobody can take it back");
    await expect(button(p, "Take it back")).toHaveCount(0);
    await expect(p.locator(".operations")).toContainText("Nothing of it is left to show");
    // A change with a rest: delete one of three entries.
    await p.locator(".entry-row", { hasText: "Take three finished steps" }).click();
    await expect(p.locator(".operations")).toContainText("3 entries");
    await button(p, "Take it back").waitFor();
    await p.locator(".operations .item-link").first().click();
    await button(p, "More actions").click();
    await p.locator(".menu-item", { hasText: "Delete for ever" }).click();
    await button(p.locator("dialog[open].dialog"), "Delete for ever").click();
    await says(p, "The entry is deleted");
    await visit(p, "#/review?state=all");
    await p.locator(".entry-row", { hasText: "Take three finished steps" }).click();
    await expect(p.locator(".operations")).toContainText("2 entries");
    await expect(button(p, "Take it back")).toHaveCount(0);
  },
  async "a busy server: each place can try again"(p) {
    const again = () => button(p.locator(".failure"), "Try again").click();
    const busy = (n) => p.evaluate((x) => void (mock.busy = x), n);
    const e = await p.evaluate(() => mock.db.entries.find((x) => x.title === "Use 17 connections for each replica").id);
    const page = await pageId(p, "http/rate-limits");
    for (const [hash, there] of [["#/journal", ".entry-row"], [`#/journal/${e}`, ".reader .prose"], ["#/review?state=all", ".entry-row"], ["#/sessions", ".entry-row"], ["#/health", ".health-index"], ["#/search?q=pool", ".hit"], [`#/knowledge/${page}?edit=1`, ".page-editor .cm-content"]]) {
      await visit(p, "#/settings");
      await busy(hash.includes("/e_") ? 2 : 1);
      await visit(p, hash);
      await expect(p.locator(".failure").first()).toContainText("Send the same call again");
      await busy(0);
      while (await p.locator(".failure").count()) { await again(); await p.waitForTimeout(150); }
      await expect(p.locator(there).first()).toBeVisible();
    }
    // A form keeps its text, and a second try works. A delete too.
    await p.keyboard.press("Escape");
    await visit(p, `#/journal/${e}`);
    await button(p, "More actions").click();
    await p.locator(".menu-item", { hasText: "Delete for ever" }).click();
    await busy(1);
    const dialog = p.locator("dialog[open].dialog");
    await button(dialog, "Delete for ever").click();
    await expect(dialog.locator(".form-error")).toContainText("Send the same call again");
    await button(dialog, "Delete for ever").click();
    await says(p, "The entry is deleted");
  },
  async "a text that changed after a failed try is saved too"(p) {
    await p.keyboard.press("n");
    await p.getByLabel("Title").fill("First try");
    await p.getByLabel("Text", { exact: true }).fill("One");
    // The server saves it, but its answer does not arrive.
    await p.evaluate(() => (mock.delay = (path) => { if (path === "/entries") { mock.delay = undefined; throw new TypeError("Failed to fetch"); } return 0; }));
    await button(p, "Save").click();
    await expect(p.locator(".form-error")).toBeVisible();
    await button(p, "Save").click();
    await says(p, "It was saved before");
    await p.keyboard.press("n");
    await p.getByLabel("Title").fill("Second try");
    await p.getByLabel("Text", { exact: true }).fill("One");
    await p.evaluate(() => (mock.delay = (path) => { if (path === "/entries") { mock.delay = undefined; throw new TypeError("Failed to fetch"); } return 0; }));
    await button(p, "Save").click();
    await expect(p.locator(".form-error")).toBeVisible();
    await p.getByLabel("Text", { exact: true }).fill("Two");
    await button(p, "Save").click();
    await expect(p.locator("dialog[open]")).toHaveCount(0);
    expect(await p.evaluate(() => mock.db.entries.filter((e) => e.title === "Second try").map((e) => e.content))).toEqual(["One", "Two"]);
  },
  async "a reader has no delete"(p) {
    await visit(p, "#/settings/atlas-api");
    await expect(p.locator(".lifetimes")).toBeVisible();
    await expect(button(p, "Delete the workspace")).toHaveCount(0);
    for (const hash of ["#/journal", "#/knowledge"]) {
      await visit(p, hash);
      await p.locator(".entry-row, .page-list a").first().click();
      await button(p, "More actions").click();
      await expect(p.locator(".menu-item", { hasText: "graph" })).toBeVisible();
      await expect(p.locator(".menu-item", { hasText: "Delete" })).toHaveCount(0);
      await p.keyboard.press("Escape");
    }
  },
  async "a wrong key"(p) {
    await expect(p.locator(".door-error")).toContainText("not correct");
  },
  // ---- a memory in work: live events, long lists, slow answers, answers in the wrong order
  async "a live event keeps the text of a form"(p) {
    await visit(p, "#/settings/atlas-api");
    const purpose = p.getByLabel("Purpose");
    await purpose.fill("My new purpose");
    const written = Number.parseInt((await p.locator(".workspace-title small").textContent()).replace(",", ""), 10);
    await saved(p, "Somebody else");
    await expect(p.locator(".workspace-title")).toContainText(`${written + 1} entries written`);
    await p.waitForTimeout(900);
    await expect(purpose).toHaveValue("My new purpose");
    await button(p, "Save the purpose").click();
    await says(p, "saved");
    await expect(purpose).toHaveValue("My new purpose");
    await expect(button(p, "Save the purpose")).toHaveCount(0);
    // The boxes of a new key stay the same boxes.
    await visit(p, "#/agents");
    await button(p, "New key").click();
    await p.getByRole("switch", { name: "All workspaces" }).click();
    await p.locator(".checks input").first().focus();
    await saved(p, "One more");
    await p.waitForTimeout(900);
    await expect(p.locator(".checks input").first()).toBeFocused();
  },
  async "each new page has its own draft"(p) {
    const title = p.getByLabel("Title");
    const write = async (hash, name) => {
      await visit(p, hash);
      await title.fill(name);
      await p.waitForTimeout(600);
      await visit(p, "#/home");
    };
    const entry = await p.evaluate(() => mock.db.entries.find((e) => e.workspace === "atlas-api" && e.type === "decision").id);
    const at = { plain: "#/knowledge/new", address: "#/knowledge/new?address=broken/link", from: `#/knowledge/new?from=${entry}` };
    for (const [k, hash] of Object.entries(at)) await write(hash, `Draft ${k}`);
    // From one to the next, without a different view between them.
    for (const [k, hash] of Object.entries(at)) {
      await visit(p, hash);
      await expect(title).toHaveValue(`Draft ${k}`);
    }
    await p.locator(".notice button", { hasText: "Discard" }).click();
    await expect(title).not.toHaveValue("Draft from");
    await expect(p.locator(".source-chip")).toHaveCount(1);
    await visit(p, at.plain);
    await expect(title).toHaveValue("Draft plain");
  },
  async "a draft without a new text is kept too"(p) {
    const id = await pageId(p, "http/rate-limits");
    await visit(p, `#/knowledge/${id}?edit=1`);
    const type = p.locator(".page-meta .select").first();
    await type.click();
    await p.locator(".menu-item", { hasText: "incident" }).click();
    await p.getByLabel("Note about the change").fill("Because of June");
    await p.getByLabel("Add a source").fill("https://example.org/new");
    await p.getByLabel("Add a source").press("Enter");
    await p.waitForTimeout(600);
    await visit(p, "#/home");
    await visit(p, `#/knowledge/${id}?edit=1`);
    await expect(p.getByLabel("Note about the change")).toHaveValue("Because of June");
    await expect(type).toContainText("incident");
    await expect(p.locator(".page-sources")).toContainText("example.org/new");
  },
  async "keep mine does not take back the work of the other author"(p) {
    const id = await pageId(p, "http/rate-limits");
    await visit(p, `#/knowledge/${id}?edit=1`);
    await p.locator(".cm-content").click();
    await p.keyboard.press("Control+End");
    await p.keyboard.type("\nMy own line.");
    await p.evaluate((x) => {
      const page = mock.db.pages.find((y) => y.id === x);
      Object.assign(page, { title: "Their title", status: "draft", revision: page.revision + 1 });
      page.sources.push({ kind: "url", ref: "https://example.org/theirs", entry_revision: null });
      mock.act({ workspace: page.workspace, action: "change", items: [x] });
    }, id);
    await button(p, "Compare").click();
    const kept = p.locator(".kept-fields");
    await expect(kept.locator("[data-field=title]")).toContainText("Their title");
    await expect(kept.locator("[data-field=status]")).toContainText("draft");
    await expect(kept.locator("[data-field=sources]")).toContainText("example.org/theirs");
    await p.screenshot({ path: `${out}kept-fields.png` });
    await button(p, "Keep mine, and edit").click();
    await expect(p.getByLabel("Title", { exact: true })).toHaveValue("Their title");
    await button(p, "Save").click();
    await expect(p.locator(".reader h1")).toContainText("Their title");
    await expect(p.locator(".reader .prose")).toContainText("My own line.");
    const op = await p.evaluate(() => mock.db.changes[0].operations[0]);
    expect(Object.keys(op).sort()).toEqual(["address", "base_revision", "body", "op"]);
  },
  async "a change shows all that it does"(p) {
    const id = await p.evaluate(() => {
      const { db } = mock;
      const page = db.pages.find((x) => x.address === "http/rate-limits");
      const side = { title: page.title, body: page.body, status: page.status };
      const [a, b] = db.entries.filter((e) => e.workspace === "atlas-api");
      const operations = [
        { op: "create_page", address: "new/page", type: "incident", title: "A new title", body: "New text", status: "draft", sources: [a.id, "https://example.org/one"] },
        { op: "create_page", address: "new/other", type: "concept", title: "The other one", body: "Text", sources: [b.id] },
        { op: "update_page", address: page.address, base_revision: page.revision, type: "reference", title: "Limits, renamed", status: "draft", add_sources: ["https://example.org/added"], remove_sources: ["https://example.org/removed"] },
        { op: "retire_page", address: "build/ci", base_revision: 1, replaced_by: "database/migrations" },
        { op: "link", from: "new/page", to: "build/ci", kind: "contradicts" },
        { op: "skip", entries: [a.id], reason: "It is only a test" },
      ];
      db.changes.unshift({ ...db.changes.find((c) => c.state === "held"), id: "c_everything", note: "All kinds", operations, fingerprint: "f1", diffs: [{ address: "new/page", before: null, after: { title: "A new title", body: "New text", status: "draft" } }, { address: page.address, before: side, after: { ...side, title: "Limits, renamed", status: "draft" } }] });
      return "c_everything";
    });
    await visit(p, `#/review/${id}`);
    const all = p.locator(".operations");
    for (const t of ["A new title", "incident", "https://example.org/one", "The other one", "concept", "stable", "Limits, renamed", "reference", "https://example.org/added", "https://example.org/removed", "contradicts", "It is only a test"]) await expect(all).toContainText(t);
    await expect(all.locator("li", { hasText: "Retire" })).toContainText(/instead/);
    const same = p.locator(".page-diff", { hasText: "http/rate-limits" });
    await expect(same).not.toContainText("The text is the same.");
    await expect(same).toContainText("This changes: title, type, status, sources.");
    await p.screenshot({ path: `${out}change-fields.png` });
  },
  async "large: a selection far down stays, also when others write"(p) {
    await visit(p, "#/journal?state=all");
    const list = p.locator("#journal");
    await expect(list.locator(".entry-row").first()).toBeVisible();
    await list.evaluate((el) => (el.scrollTop = 54 * 620));
    const row = p.locator("#journal-625");
    await expect(row.locator(".entry-row")).toBeVisible();
    const title = await row.locator("p").innerText();
    await row.click();
    await p.waitForTimeout(500);
    expect(await list.evaluate((el) => el.scrollTop)).toBeGreaterThan(54 * 600);
    await expect(row).toHaveAttribute("aria-selected", "true");
    // Three new entries come: the same entry is now three rows lower.
    for (const n of [1, 2, 3]) await saved(p, `New one ${n}`);
    await expect(p.locator("#journal-628 p")).toHaveText(title);
    await expect(p.locator("#journal-628")).toHaveAttribute("aria-selected", "true");
    expect(await list.evaluate((el) => el.scrollTop)).toBeGreaterThan(54 * 600);
    // And the keys go on from there, to rows that are not loaded.
    await list.focus();
    const before = p.url();
    await p.keyboard.press("End");
    await expect.poll(() => p.url()).not.toBe(before);
    await expect(list.locator("[aria-selected=true]")).toHaveAttribute("aria-posinset", (await list.locator("[aria-selected=true]").getAttribute("aria-setsize")) ?? "");
  },
  async "answers in the wrong order do not bring old data back"(p) {
    await visit(p, "#/settings/atlas-api");
    const purpose = p.getByLabel("Purpose");
    // The first reads are late: they arrive after the reads that come next.
    await p.evaluate(() => {
      const seen = {};
      mock.delay = (path) => (/^\/(workspaces|graph)/.test(path) && !(seen[path.split("?")[0]]) ? ((seen[path.split("?")[0]] = true), 4500) : 0);
    });
    await saved(p, "First event");
    await p.waitForTimeout(600);
    await p.evaluate(() => (mock.db.workspaces.find((w) => w.name === "atlas-api").purpose = "The newest purpose"));
    await saved(p, "Found by its title");
    await expect(purpose).toHaveValue("The newest purpose");
    await p.waitForTimeout(4500);
    await expect(purpose).toHaveValue("The newest purpose");
    await p.keyboard.press("Escape");
    await p.keyboard.press("Control+k");
    await p.locator("dialog[open] input").fill("Found by its title");
    await expect(p.locator("dialog [role=option]", { hasText: "Found by its title" }).first()).toBeVisible();
    await expect(p.locator("dialog[open]")).toContainText("Titles");
  },
  async "a slow server with many events still shows the new data"(p) {
    await visit(p, "#/journal");
    await p.evaluate(() => (mock.delay = () => 2500));
    await p.evaluate(() => (globalThis.busy = setInterval(() => mock.act({ workspace: "atlas-api", action: "save", items: [] }), 300)));
    await saved(p, "Seen in spite of the noise");
    await expect(p.locator(".entry-row", { hasText: "Seen in spite of the noise" })).toBeVisible({ timeout: 6000 });
    await p.evaluate(() => clearInterval(globalThis.busy));
  },
  async "events that connect late: nothing is missing"(p) {
    // The first tries failed. Something was written without an event that this page saw.
    await visit(p, "#/journal");
    await expect(p.locator(".entry-row").first()).toBeVisible();
    await write(p, "Written in the gap");
    await expect(p.locator(".link-state")).toHaveAttribute("data-state", "live", { timeout: 15_000 });
    await expect(p.locator(".entry-row", { hasText: "Written in the gap" })).toBeVisible();
  },
  async "waits for you never opens a change of the old list"(p) {
    await p.evaluate(() => {
      const c = mock.db.changes.find((x) => x.state === "applied");
      mock.db.changes.unshift({ ...c, id: "c_applied", note: "Applied, and the first of all", created_at: Date.now() });
    });
    await visit(p, "#/review?state=all");
    await expect(p.locator("#changes-0")).toContainText("the first of all");
    await p.evaluate(() => (mock.delay = (path) => (path.startsWith("/changes?") ? 1200 : 0)));
    await p.getByRole("radio", { name: "Waits for you" }).click();
    await p.waitForTimeout(400);
    expect(p.url()).not.toContain("c_applied");
    await expect(p.locator(".entry-row", { hasText: "the first of all" })).toHaveCount(0);
    await expect(p.locator(".change-state")).toContainText("waits");
    expect(p.url()).not.toContain("c_applied");
  },
  async "the picture of the first page rests"(p) {
    await expect(p.locator(".section-canvas canvas")).toBeVisible();
    await p.waitForTimeout(500);
    await p.evaluate(() => {
      globalThis.frames_ = 0;
      const real = globalThis.requestAnimationFrame;
      globalThis.requestAnimationFrame = (f) => (globalThis.frames_++, real(f));
      mock.act({ workspace: "atlas-api", action: "read", items: ["e_not_drawn0"] });
    });
    await p.waitForTimeout(300);
    expect(await p.evaluate(() => globalThis.frames_)).toBeGreaterThan(2);
    await p.waitForTimeout(2200);
    const a = await p.evaluate(() => globalThis.frames_);
    await p.waitForTimeout(500);
    expect(await p.evaluate(() => globalThis.frames_) - a).toBeLessThan(4);
  },
  async "a text in a dialog is not lost by one key or click"(p) {
    await p.keyboard.press("n");
    const text = p.getByLabel("Text", { exact: true });
    // Nothing typed: it closes at once.
    await p.keyboard.press("Escape");
    await expect(p.locator("dialog[open]")).toHaveCount(0);
    await p.keyboard.press("n");
    await text.fill("A long text");
    const asks = p.locator("dialog[open]", { hasText: "Close without saving?" });
    for (const leave of [() => p.keyboard.press("Escape"), () => p.mouse.click(5, 450)]) {
      await leave();
      await expect(asks).toBeVisible();
      await p.keyboard.press("Escape");
      await expect(asks).toHaveCount(0);
      await expect(text).toHaveValue("A long text");
    }
    await p.keyboard.press("Escape");
    await button(asks, "Close it").click();
    await expect(p.locator("dialog[open]")).toHaveCount(0);
  },
  async "an undo that is refused keeps the comment"(p) {
    const id = await p.evaluate(() => {
      const c = mock.db.changes.find((x) => x.state === "applied" && x.diffs[0]?.before);
      const page = mock.db.pages.find((x) => x.workspace === c.workspace && x.address === c.diffs[0].address);
      Object.assign(page, { body: `${page.body}\nLater.`, revision: page.revision + 1 });
      return c.id;
    });
    await visit(p, `#/review/${id}?state=all`);
    await button(p, "Take it back").click();
    await p.locator("dialog textarea").fill("This comment was hard to write.");
    await p.locator("dialog .dialog-foot .solid").click();
    await expect(p.locator("dialog[open] .problem")).toContainText("changed after this change");
    await expect(p.locator("dialog textarea")).toHaveValue("This comment was hard to write.");
    await p.screenshot({ path: `${out}undo-refused.png` });
    // A look at the page, and back: the comment is here again.
    await p.locator("dialog .problem a").first().click();
    await expect(p.locator("dialog[open]")).toHaveCount(0);
    await visit(p, `#/review/${id}?state=all`);
    await button(p, "Take it back").click();
    await expect(p.locator("dialog textarea")).toHaveValue("This comment was hard to write.");
  },
  async "the graph comes back after the driver took it away"(p) {
    await visit(p, "#/graph");
    await p.waitForFunction(() => document.querySelector(".graph-over")?.dataset.still === "true" && !document.querySelector(".graph-busy"), null, { timeout: 30_000 });
    const canvas = p.locator(".graph canvas").first();
    // Only the picture of WebGL, without the names above it.
    await p.addStyleTag({ content: ".graph > :not(canvas:first-of-type), .graph canvas:not(:first-of-type) { visibility: hidden !important }" }).catch(() => {});
    const look = () => canvas.screenshot().then((b) => b.toString("base64"));
    const before = await look();
    await p.evaluate(() => {
      const gl = document.querySelector(".graph canvas").getContext("webgl2");
      globalThis.lose = gl.getExtension("WEBGL_lose_context");
      globalThis.lose.loseContext();
    });
    await p.waitForTimeout(300);
    expect((await look()) === before).toBe(false);
    await p.evaluate(() => globalThis.lose.restoreContext());
    await expect.poll(async () => (await look()) === before).toBe(true);
  },
  async "the focus stays in the change, and a message waits for the pointer"(p) {
    const inside = () => expect.poll(() => p.evaluate(() => document.activeElement?.tagName)).toBe("H1");
    await visit(p, "#/review");
    await p.locator(".entry-row", { hasText: "Raise the pool" }).click();
    await button(p, "Approve").click();
    await says(p, "Approved");
    await p.waitForTimeout(400);
    await inside();
    const message = p.locator(".toast", { hasText: "Approved" });
    await message.hover();
    await p.waitForTimeout(7500);
    await expect(message).toBeVisible();
    await p.mouse.move(400, 300);
    await expect(message).toHaveCount(0, { timeout: 9000 });
    await visit(p, "#/review");
    await p.locator(".entry-row", { hasText: "Describe the bucket" }).click();
    await button(p, "Reject").click();
    await p.locator("dialog .solid").click();
    await says(p, "Rejected");
    await p.waitForTimeout(400);
    await inside();
  },
  async "desktop: a key never goes to a different server"(p) {
    await visit(p, "#/settings?connection=1&server=1");
    const form = p.locator(".server-form");
    const [server, key] = [form.getByLabel("Server"), form.getByLabel("Key")];
    await expect(key).toHaveValue("mm_of_server_a");
    await server.fill("http://b.example:4748");
    await expect(key).toHaveValue("");
    await expect(form.locator("button[type=submit]")).toBeDisabled();
    await expect(form).toContainText("The old key is for a.example:4748");
    await server.fill("http://a.example:4748/");
    await expect(key).toHaveValue("mm_of_server_a");
  },
};
/** What a flow needs before the page starts. */
const MODES = { "edit a page, while": "rival", "approve a proposal about an old text": "rival", "a wrong key": "denied", "a reader has": "reader", "large:": "large", "workspaces: find": "many" };
const BEFORE = {
  "events that connect late": () => (globalThis.mock = { failEvents: 3 }),
  "desktop:": () => {
    globalThis.__TAURI_INTERNALS__ = { invoke: () => Promise.resolve(null), metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } } };
    localStorage.setItem("monumentum.server", JSON.stringify({ base: "http://a.example:4748", key: "mm_of_server_a" }));
  },
};
const of = (all, name) => Object.entries(all).find(([start]) => name.startsWith(start))?.[1];
const only = process.argv[2];
let bad = 0;
const queue = Object.entries(FLOWS).filter(([n]) => !only || n.includes(only));
async function check([name, run]) {
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  if (of(BEFORE, name)) await page.addInitScript(of(BEFORE, name));
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  try {
    await page.goto(`${base}?mock=${of(MODES, name) ?? "still"}#/home`);
    await page.waitForSelector(".home-head, .door form");
    await page.waitForTimeout(400);
    await run(page);
    if (errors.length) throw new Error(errors.join("; "));
    console.log(`ok    ${name}`);
  } catch (e) {
    bad++;
    console.log(`WRONG ${name}\n      ${String(e).replace(/\x1b\[[0-9;]*m/g, "").split("\n").slice(0, 7).join("\n      ")}`);
    await page.screenshot({ path: `${out}wrong-${bad}.png` });
  }
  await page.context().close();
}
// Each flow has its own page and its own data, so some run side by side. PARALLEL=1: one after the other.
await Promise.all(Array.from({ length: Number(process.env.PARALLEL ?? 4) }, async () => {
  for (let next; (next = queue.shift()); ) await check(next);
}));
await browser.close();
close();
process.exit(bad ? 1 : 0);
