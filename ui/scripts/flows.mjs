// Does each important action in a real browser against the mock: `npm run flows`.
import { mkdir } from "node:fs/promises";
import { chromium, expect } from "@playwright/test";
import { serve } from "./serve.mjs";

// One flow: `npm run flows -- "part of its name"`.

const out = new URL("../test-results/flows/", import.meta.url).pathname;
await mkdir(out, { recursive: true });
const { base, close } = await serve();
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const says = (p, t) => expect(p.locator(".toast", { hasText: t }).first()).toBeVisible();
const button = (p, name) => p.getByRole("button", { name, exact: true }).first();
/** Goes to a view as a link does, without a new start of the page. */
const visit = async (p, hash) => { await p.evaluate((h) => void (location.hash = h), hash); await p.waitForTimeout(150); };
/** Another agent writes an entry. `write`: and this page gets no event about it. */
const write = (p, title) => p.evaluate((t) => { const { db } = mock; const like = db.entries.find((e) => e.workspace === "atlas-api" && e.type === "note"); const now = Date.now(); db.entries.push({ ...like, id: `e_${Math.random().toString(36).slice(2, 12).padEnd(10, "0")}`, title: t, content: "Written by another agent.", topic: null, superseded_by: null, expires_at: null, history: [], created_at: now, updated_at: now, fresh_from: now }); return db.entries.at(-1).id; }, title);
const saved = async (p, title) => { const id = await write(p, title); await p.evaluate((x) => mock.act({ workspace: "atlas-api", action: "save", items: [x] }), id); };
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
  async "a wrong key"(p) {
    await expect(p.locator(".door-error")).toContainText("not correct");
  },
  // ---- a memory in work: live events, long lists, slow answers, answers in the wrong order
  async "a live event keeps the text of a form"(p) {
    await visit(p, "#/settings/atlas-api");
    const purpose = p.getByLabel("Purpose");
    await purpose.fill("My new purpose");
    await saved(p, "Somebody else");
    await expect(p.locator(".workspace-list li", { hasText: "atlas-api" })).toContainText("written");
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
        { op: "skip", entry: a.id, reason: "It is only a test" },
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
const MODES = { "edit a page, while": "rival", "approve a proposal about an old text": "rival", "a wrong key": "denied", "large:": "large" };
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
for (const [name, run] of Object.entries(FLOWS).filter(([n]) => !only || n.includes(only))) {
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
await browser.close();
close();
process.exit(bad ? 1 : 0);
