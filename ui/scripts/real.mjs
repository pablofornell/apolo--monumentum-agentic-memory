// The interface against the real server, with a memory that this script fills: `npm run real`.
//   MONUMENTUM_BIN   the program (default: target/debug/monumentum-server). It has the interface in it, so build the UI first.
// The memory is in a new temporary folder. The pictures are in test-results/real.
import { execFileSync, spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer as createProxy, request } from "node:http";
import { createInterface } from "node:readline";
import { chromium, expect } from "@playwright/test";
import { serve as serveFiles } from "./serve.mjs";

const BIN = process.env.MONUMENTUM_BIN ?? new URL("../../target/debug/monumentum-server", import.meta.url).pathname;
const out = new URL("../test-results/real/", import.meta.url).pathname;
await mkdir(out, { recursive: true });
const { MONUMENTUM_DATA: _d, MONUMENTUM_KEY: _k, ...env } = process.env;

async function serve() {
  const dir = await mkdtemp(join(tmpdir(), "monumentum-ui-"));
  let child;
  let url = "";
  const start = async () => {
    child = spawn(BIN, ["serve", "--bind", url.replace("http://", "") || "127.0.0.1:0", "--data", dir], { env, stdio: ["ignore", "pipe", "inherit"] });
    url = await new Promise((done, fail) => {
      createInterface({ input: child.stdout }).once("line", (l) => done(/http:\/\/[^\s/]+/.exec(l)[0]));
      child.once("exit", (code) => fail(new Error(`the server ended with ${code}`)));
    });
  };
  const stop = async () => {
    const gone = new Promise((done) => (child.exitCode === null && child.signalCode === null ? child.once("exit", done) : done()));
    child.kill("SIGTERM");
    await gone;
  };
  await start();
  const owner = (await readFile(join(dir, "owner.key"), "utf8")).trim();
  const api = async (method, path, body, key = owner) => {
    const a = await fetch(`${url}/api${path}`, { method, headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
    const json = await a.json();
    if (!a.ok) throw new Error(`${method} ${path}: ${JSON.stringify(json)}`);
    return json;
  };
  const agents = [];
  /** An agent over stdio, as on this computer. */
  const agent = async (name) => {
    const p = spawn(BIN, ["mcp", "--data", dir, "--name", name, "--role", "curator"], { env, stdio: ["pipe", "pipe", "inherit"] });
    agents.push(p);
    const waits = new Map();
    createInterface({ input: p.stdout }).on("line", (l) => { const m = JSON.parse(l); waits.get(m.id)?.(m); });
    let n = 0;
    const send = (method, params) => new Promise((done) => (waits.set(++n, done), p.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: n, method, params })}\n`)));
    await send("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name, version: "1" } });
    p.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
    const call = async (tool, args) => {
      const m = await send("tools/call", { name: tool, arguments: args });
      const text = m.result?.content?.[0]?.text ?? JSON.stringify(m.error);
      if (m.error || m.result.isError) throw new Error(`${tool}: ${text}`);
      return text;
    };
    return {
      call,
      open: async (workspace, task) => /s_[0-9a-z]{10}/.exec(await call("memory_open", { workspace, task }))[0],
      save: async (session, type, title, content, topic) => JSON.parse(await call("memory_save", { session, type, title, content, ...(topic && { topic }) })).id,
      change: async (session, note, operations) => JSON.parse(await call("memory_change", { session, note, operations })),
    };
  };
  const close = async () => {
    for (const p of agents) p.kill("SIGTERM");
    await stop();
    await rm(dir, { recursive: true, force: true });
  };
  return { url, owner, api, agent, start, stop, close, dir };
}

const problems = [];
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
async function visit(m, name, hash, act, { key = m.owner, allow, init, size = [1440, 900], ground = "basalt" } = {}) {
  const context = await browser.newContext({ viewport: { width: size[0], height: size[1] } });
  await context.addInitScript((g) => localStorage.setItem("monumentum.settings", JSON.stringify({ ground: g })), ground);
  if (init) await context.addInitScript(init);
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  page.on("console", (x) => x.type() === "error" && !allow?.test(x.text()) && problems.push(`${name}: ${x.text()}`));
  page.on("pageerror", (e) => problems.push(`${name}: ${e.stack}`));
  try {
    await page.goto(`${m.url}/#key=${key}`);
    await page.locator(".app, .door form").first().waitFor();
    await page.evaluate((h) => void (location.hash = h), hash);
    await page.waitForTimeout(500);
    if (hash.startsWith("#/graph")) await page.waitForFunction(() => (document.querySelector(".graph-over")?.dataset.still === "true" && !document.querySelector(".graph-busy")) || document.querySelector(".empty"), null, { timeout: 40_000 });
    await act?.(page);
    await page.waitForTimeout(400);
    if (await page.locator(".failure").count()) problems.push(`${name}: shows a failure`);
    console.log(`ok    ${name}`);
  } catch (e) {
    problems.push(`${name}: ${String(e).slice(0, 600)}`);
    console.log(`WRONG ${name}`);
  }
  await page.screenshot({ path: `${out}${name}.png` });
  await context.close();
}
const press = (p, name) => p.getByRole("button", { name, exact: true }).first().click();
const VIEWS = { home: "#/home", graph: "#/graph", "graph-time": "#/graph?form=time", "graph-clusters": "#/graph?form=clusters", knowledge: "#/knowledge", journal: "#/journal", search: "#/search?q=pool", review: "#/review", sessions: "#/sessions", health: "#/health", agents: "#/agents", settings: "#/settings" };

/** The desktop window with a simulated Tauri: `m` is this computer, and a second server is the different one. */
async function desktop(m) {
  const there = await serve();
  const name = "real-desktop";
  const allow = /Failed to load|ERR_/;
  await there.api("POST", "/workspaces", { name: "faraway", purpose: "On a different computer." });
  await there.api("POST", "/entries", { workspace: "faraway", type: "fact", title: "Only on the other server", content: "It is far away." });
  const { secret } = await there.api("POST", "/keys", { name: "ana", kind: "person", role: "curator", workspaces: null });
  const agent = (await there.api("POST", "/keys", { name: "a robot", kind: "agent", role: "curator", workspaces: null })).secret;
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  // The page comes from a third origin, without the policy of the server, as in the window.
  const files = new URL("../dist", import.meta.url).pathname;
  const { base: pageAt, close } = await serveFiles(files, "connect-src 'self' http: https:");
  await context.addInitScript((own) => {
    window.__TAURI_INTERNALS__ = {
      invoke: (c) => (c === "connection" ? (sessionStorage.getItem("locked") ? Promise.reject("The file is locked.") : Promise.resolve(own)) : Promise.resolve(null)),
      metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
    };
  }, { base: m.url, key: m.owner });
  const p = await context.newPage();
  p.setDefaultTimeout(10_000);
  p.on("console", (x) => x.type() === "error" && !allow.test(x.text()) && problems.push(`${name}: ${x.text()}`));
  p.on("pageerror", (e) => problems.push(`${name}: ${e.stack}`));
  const shot = (n) => p.waitForTimeout(400).then(() => p.screenshot({ path: `${out}real-desktop-${n}.png` }));
  const step = async (n, run) => {
    try {
      await run();
      // The rule for all steps: the owner key of this computer is never in the storage.
      expect(await p.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }))).not.toContain(m.owner);
      console.log(`ok    desktop: ${n}`);
    } catch (e) {
      problems.push(`desktop: ${n}: ${String(e).slice(0, 700)}`);
      console.log(`WRONG desktop: ${n}`);
      await shot(`wrong-${problems.length}`);
    }
  };
  const form = p.locator(".server-form");
  const fill = async (server, key) => { await form.getByLabel("Server").fill(server); await form.getByLabel("Key").fill(key); };
  const send = () => form.locator("button[type=submit]").click();
  const host = there.url.replace("http://", "");
  const saved = () => p.evaluate(() => JSON.parse(localStorage.getItem("monumentum.server")));
  const atHome = async (text) => { await p.evaluate(() => void (location.hash = "#/journal")); await expect(p.locator(".entry-row", { hasText: text }).first()).toBeVisible(); };

  await step("starts with this computer, and the rail is quiet", async () => {
    await p.goto(pageAt);
    await expect(p.locator(".app")).toBeVisible();
    await expect(p.locator(".rail-server")).toHaveCount(0);
    await atHome("Written in the browser");
  });
  await step("the palette opens the form, and errors change nothing", async () => {
    await p.route("**/Palette-*.js", (r) => setTimeout(() => r.continue(), 700));
    await p.keyboard.press("Control+k");
    await p.keyboard.type("different server");
    await expect(p.locator("dialog[open] input")).toHaveValue("different server");
    await p.locator("dialog [role=option]", { hasText: "Open a different server" }).click();
    for (const [server, key, text] of [["ftp://x", secret, "not an address"], [there.url, `mm_${"x".repeat(40)}`, "key is not correct"], [there.url, agent, "key of an agent"], ["http://127.0.0.1:9", secret, "does not answer"], [pageAt, secret, "Monumentum"]]) {
      await fill(server, key);
      await send();
      await expect(form.locator(".form-error")).toContainText(text);
    }
    await shot("error");
    await fill("192.168.1.10:4748", secret);
    await expect(form).toContainText("not encrypted");
    await expect(p.locator(".link-state")).toHaveAttribute("data-state", "live");
    expect(await saved()).toBeNull();
    await expect(p.locator(".rail-server")).toHaveCount(0);
  });
  await step("opens a different server from its link", async () => {
    await form.getByLabel("Server").fill(`${there.url}/#key=${secret}`);
    await expect(form.getByLabel("Server")).toHaveValue(there.url);
    await send();
    await expect(p.locator(".rail-server")).toContainText(host);
    expect(await saved()).toEqual({ base: there.url, key: secret });
    await shot("settings");
    await atHome("Only on the other server");
    await expect(p.locator(".entry-row", { hasText: "Written in the browser" })).toHaveCount(0);
    await p.evaluate(() => void (location.hash = "#/agents"));
    await expect(p.locator(".code-box pre").first()).toContainText(`${there.url}/mcp`);
  });
  await step("the next start opens it directly", async () => {
    await p.reload();
    await expect(p.locator(".rail-server")).toContainText(host);
    await atHome("Only on the other server");
  });
  await step("the palette goes back to this computer", async () => {
    await p.keyboard.press("Control+k");
    await expect(p.locator(".rail-server")).toBeVisible();
    await p.locator("dialog[open] input").fill("> this computer");
    await p.keyboard.press("Enter");
    await expect(p.locator(".rail-server")).toHaveCount(0);
    expect(await saved()).toBeNull();
    await atHome("Written in the browser");
  });
  await step("the owner key of this computer is not saved", async () => {
    await p.evaluate(() => void (location.hash = "#/settings?connection=1&server=1"));
    await fill(m.url.replace("127.0.0.1", "localhost"), m.owner);
    await send();
    await expect(p.locator(".toast", { hasText: "not saved" })).toBeVisible();
    expect((await saved()).key).toBeUndefined();
    await p.reload();
    await expect(p.locator(".door-error")).toContainText("not saved");
    await fill(m.url, m.owner);
    await send();
    await expect(p.locator(".app")).toBeVisible();
    await expect(p.locator(".rail-server")).toHaveCount(0);
    expect(await saved()).toBeNull();
  });
  await step("a server that is away: the door tries again, and it opens when it is back", async () => {
    await p.evaluate(() => void (location.hash = "#/settings?connection=1&server=1"));
    await fill(there.url, secret);
    await send();
    await expect(p.locator(".rail-server")).toBeVisible();
    await there.stop();
    await p.reload();
    await expect(p.locator(".door-error")).toContainText("does not answer");
    await expect(p.locator(".door-error")).toContainText(/next try|Trying/);
    await shot("away");
    await there.start();
    await expect(p.locator(".rail-server")).toContainText(host, { timeout: 40_000 });
  });
  await step("one click in Settings opens this computer", async () => {
    await p.evaluate(() => void (location.hash = "#/settings?connection=1"));
    await p.getByRole("radio", { name: "This computer" }).last().click();
    await expect(p.locator(".rail-server")).toHaveCount(0);
    expect(await saved()).toBeNull();
  });
  await step("one click in the door opens this computer", async () => {
    await p.evaluate(() => void (location.hash = "#/settings?connection=1&server=1"));
    await fill(there.url, secret);
    await send();
    await expect(p.locator(".rail-server")).toBeVisible();
    await there.stop();
    await p.reload();
    await p.locator(".door").getByRole("button", { name: "Open the memory of this computer" }).click();
    await expect(p.locator(".app")).toBeVisible();
    await expect(p.locator(".rail-server")).toHaveCount(0);
    expect(await saved()).toBeNull();
    await there.start();
  });
  await step("a memory of this computer that does not open", async () => {
    await p.evaluate(() => sessionStorage.setItem("locked", "1"));
    await p.reload();
    await expect(p.locator(".door-error")).toContainText("The file is locked.");
    await shot("locked");
    // Without the memory of this computer, nobody can tell whose owner key this is. So it is not saved.
    await fill(there.url, there.owner);
    await send();
    await expect(p.locator(".rail-server")).toBeVisible();
    expect((await saved()).key).toBeUndefined();
  });
  await step("a key that was removed", async () => {
    await p.evaluate(() => sessionStorage.removeItem("locked"));
    await p.evaluate(() => void (location.hash = "#/settings?connection=1"));
    await fill(there.url, secret);
    await send();
    await expect.poll(async () => (await saved()).key).toBe(secret);
    const { items } = await there.api("GET", "/keys");
    await there.api("DELETE", `/keys/${items.find((k) => k.name === "ana").id}`);
    await expect(p.locator(".door-error")).toContainText("key is not correct", { timeout: 40_000 });
    expect((await saved()).key).toBeUndefined();
  });
  await context.close();
  close();
  await there.close();
}

/** The server behind a proxy, below a path: `https://host/memory/`. */
async function belowPath(m) {
  const outside = [];
  const target = new URL(m.url);
  const proxy = createProxy((q, a) => {
    if (!q.url.startsWith("/memory/")) return outside.push(q.url), void a.writeHead(404).end();
    const to = request({ host: target.hostname, port: target.port, path: q.url.slice(7), method: q.method, headers: q.headers }, (r) => (a.writeHead(r.statusCode, r.headers), r.pipe(a)));
    to.on("error", () => a.destroy());
    a.on("close", () => to.destroy());
    q.pipe(to);
  }).listen(0, "127.0.0.1");
  await new Promise((r) => proxy.once("listening", r));
  const url = `http://127.0.0.1:${proxy.address().port}/memory`;
  await visit({ url, owner: m.owner }, "real-below-a-path", "#/knowledge", async (p) => {
    await expect(p.locator(".tree-row").first()).toBeVisible();
    await expect(p.locator(".link-state")).toHaveAttribute("data-state", "live");
    // The parts that load later, the worker, the fonts, and a start with the saved key.
    for (const h of ["#/graph", "#/knowledge/new", "#/settings"]) { await p.evaluate((x) => void (location.hash = x), h); await p.waitForTimeout(500); }
    await expect(p.locator(".facts")).toContainText(url);
    await p.reload();
    await expect(p.locator(".app")).toBeVisible();
    expect(await p.evaluate(() => document.fonts.check("14px 'Inter Variable'"))).toBe(true);
    expect(outside.filter((u) => u !== "/favicon.ico")).toEqual([]);
  });
  proxy.closeAllConnections();
  proxy.close();
}

// ---- 1. an empty memory
const empty = await serve();
try {
  for (const [name, hash] of Object.entries(VIEWS)) await visit(empty, `empty-${name}`, hash);
} finally {
  await empty.close();
}

// ---- 2. a memory with data
const m = await serve();
try {
  await m.api("POST", "/workspaces", { name: "atlas", purpose: "The API of the shop: orders, invoices and reports." });
  await m.api("POST", "/workspaces", { name: "harbor", purpose: "The servers and their backups." });
  const codex = await m.agent("codex");
  const claude = await m.agent("claude-code");
  const s1 = await codex.open("atlas", "Set up the database layer");
  const E = {
    pool: await codex.save(s1, "decision", "The pool has 16 connections", "Each worker needs one."),
    timeout: await codex.save(s1, "lesson", "A slow query holds its connection", "Set a **statement timeout** of 5 seconds."),
    retry: await codex.save(s1, "attempt", "Retry of writes made double invoices", "The write was not idempotent."),
    note: await codex.save(s1, "note", "The deploy takes 4 minutes", "Most of it is the image build.", "deploy-time"),
    old: await codex.save(s1, "fact", "The database permits 100 connections", "For all services.", "db-limit"),
    fresh: await codex.save(s1, "fact", "The database permits 200 connections", "Since the last update."),
    third: await codex.save(s1, "fact", "The database permits 300 connections", "After the move to the new server."),
    x: await codex.save(s1, "note", "Reports run at 07:00", "Before the shops open."),
    y: await codex.save(s1, "note", "Reports run at 06:00", "They need one hour."),
    held: await codex.save(s1, "lesson", "Restores need 30 minutes", "Measured in June.", "restore-time"),
    heldBy: await codex.save(s1, "lesson", "Restores need 12 minutes", "Measured in November."),
    step: await codex.save(s1, "step", "Ran the migration on staging", "No errors."),
  };
  const update = (address, base_revision, body) => ({ op: "update_page", address, base_revision, body });
  await codex.change(s1, "Compile the database notes", [
    { op: "create_page", address: "database/pool", type: "guide", title: "Size of the pool", body: "The service keeps **16 connections**.\n\nSee [[database/timeouts]] and [[database/missing]].", sources: [E.pool, E.timeout] },
    { op: "create_page", address: "database/timeouts", type: "reference", title: "Statement timeouts", body: "A query ends after 5 seconds.", sources: [E.timeout, "https://example.org/timeouts"] },
    { op: "create_page", address: "ops/deploy", type: "guide", title: "Deploy", body: "It takes 4 minutes.", sources: [E.note] },
    { op: "create_page", address: "ops/old", type: "guide", title: "The old way", body: "Not used.", sources: [E.note] },
  ]);
  await codex.call("memory_close", { session: s1, summary: "The database layer is there.", used: [] });
  const s2 = await claude.open("atlas", "Make the reports faster");
  await claude.call("memory_search", { session: s2, query: "timeout pool" });
  await claude.call("memory_read", { session: s2, items: [E.pool, E.timeout, E.note] });
  await claude.call("memory_close", { session: s2, summary: "The reports are fast.", used: [E.pool, E.timeout], misleading: [{ item: E.note, why: "It is 9 minutes." }] });
  const s3 = await claude.open("atlas", "Look at the backups");
  const s4 = await codex.open("harbor", "Check the disks");
  await codex.save(s4, "fact", "The NAS has 8 TB", "Half of it is free.");

  // A change that cannot be taken back, for each reason of the contract.
  const wide = await claude.change(s3, "Join the numbers of the database", [
    update("database/pool", 1, "The service keeps **24 connections**.\n\nSee [[database/timeouts]] and [[database/missing]]."),
    { op: "link", from: "database/pool", to: "ops/deploy", kind: "related" },
    { op: "supersede", entry: E.old, by: E.fresh },
    { op: "supersede", entry: E.x, by: E.y },
  ]);
  const page = async (address) => (await m.api("GET", "/pages")).items.find((p) => p.address === address);
  await m.api("POST", "/changes", { workspace: "atlas", note: "The number is 32", operations: [update("database/pool", 2, "The service keeps **32 connections**.\n\nSee [[database/timeouts]] and [[database/missing]]."), { op: "unlink", from: "database/pool", to: "ops/deploy", kind: "related" }] });
  await claude.save(s3, "fact", "The limit of the database is 250", "It changed again.", "db-limit");
  // A replacement that is no longer possible when a person looks at it.
  await m.api("PATCH", `/entries/${E.third}`, { verified: true });
  const loop = await claude.change(s3, "The move is not done yet", [{ op: "supersede", entry: E.third, by: E.pool }]);
  await claude.change(s3, "The pool follows the database", [{ op: "supersede", entry: E.pool, by: E.third }]);
  // Proposals: one is good, and two are about an old text.
  await m.api("PATCH", `/pages/${(await page("ops/deploy")).id}`, { protected: true, pinned: true });
  await m.api("PATCH", `/pages/${(await page("database/timeouts")).id}`, { protected: true });
  await claude.change(s3, "The deploy takes 9 minutes", [update("ops/deploy", 1, "It takes 9 minutes: the tests run first.")]);
  const stale = await claude.change(s3, "Raise the timeout to 10 seconds", [update("database/timeouts", 1, "A query ends after 10 seconds.")]);
  await m.api("POST", "/changes", { workspace: "atlas", note: "Reports have their own limit", operations: [update("database/timeouts", 1, "A query ends after 5 seconds. Reports have 60 seconds.")] });
  await m.api("PATCH", `/entries/${E.held}`, { verified: true });
  const replace = await claude.change(s3, "The new measurement is better", [{ op: "supersede", entry: E.held, by: E.heldBy }]);
  await m.api("POST", "/entries", { workspace: "atlas", type: "correction", title: "The deploy takes 9 minutes", content: "Not 4: the tests run first.", about: E.note });
  await m.api("POST", "/changes", { workspace: "atlas", note: "Nobody uses it", operations: [{ op: "retire_page", address: "ops/old", base_revision: 1, replaced_by: "ops/deploy" }] });
  // An entry that a person ended, and its topic is in use again.
  const ended = (await m.api("POST", "/entries", { workspace: "atlas", type: "fact", title: "The key ends in March", content: "Renew it.", topic: "key-end" })).id;
  await m.api("PATCH", `/entries/${ended}`, { expires_at: Date.now() - 1000 });
  await m.api("POST", "/entries", { workspace: "atlas", type: "fact", title: "The key ends in May", content: "It was renewed.", topic: "key-end" });
  for (let i = 0; i < 120; i++) await m.api("POST", "/keys", { name: `runner ${i + 1}`, kind: "agent", role: "contributor", workspaces: ["atlas"] });
  // The server has the clock of the system. So the items get older in the database, as in e2e/support/memory.ts.
  execFileSync("python3", ["-I", "-c", "import sqlite3,sys\ndb=sqlite3.connect(sys.argv[1],timeout=5)\nfor a in sys.argv[2:]:\n  i,d=a.split(':'); ms=int(d)*86400000\n  db.execute('UPDATE item SET fresh_from=fresh_from-?,created_at=created_at-?,updated_at=updated_at-? WHERE id=?',(ms,ms,ms,i))\ndb.commit()", join(m.dir, "memory.db"), `${E.retry}:10`, `${E.step}:9`, `${E.y}:20`, `${E.heldBy}:40`, `${E.timeout}:3`]);

  for (const [name, hash] of Object.entries(VIEWS)) await visit(m, `real-${name}`, hash);
  await visit(m, "real-review-first", "#/review", (p) => expect(p.locator(".reader h1")).toBeVisible());
  await visit(m, "real-home-marble", "#/home", null, { ground: "marble" });
  await visit(m, "real-page", `#/knowledge/${(await page("database/pool")).id}`, (p) => expect(p.locator(".reader h1")).toContainText("Size of the pool"));
  await visit(m, "real-entry", `#/journal/${E.note}`, (p) => expect(p.locator(".corrections")).toContainText("9 minutes"));
  await visit(m, "real-hidden", "#/search?q=reports&hidden=1", (p) => expect(p.locator(".hit").first()).toBeVisible());
  await visit(m, "real-session", `#/sessions/${s2}`, (p) => expect(p.locator(".split-detail")).toContainText("Make the reports faster"));
  await visit(m, "real-keys", "#/agents", async (p) => { await expect(p.locator(".keys-table tbody tr")).toHaveCount(120); await p.locator(".keys-table tbody tr").last().scrollIntoViewIfNeeded(); });
  const refused = { allow: /status of 409/ };
  await visit(m, "real-replace", `#/review/${replace.id}`, async (p) => { await expect(p.locator(".page-diff")).toContainText("Measured in June"); await expect(p.locator(`.page-diff a[href="#/journal/${E.held}"]`)).toBeVisible(); });
  await visit(m, "real-conflict", `#/review/${wide.id}?state=all`, async (p) => {
    await press(p, "Take it back");
    await p.locator("dialog .solid").click();
    await expect(p.locator(".problem-list > li")).toHaveCount(3);
    for (const t of ["32 connections", "was removed after this change", "has its topic now"]) await expect(p.locator(".problem-list")).toContainText(t);
  }, refused);
  // The server refuses the steps that lead to these differences today. So the answer is made here, with the shapes of the contract.
  await visit(m, "real-conflict-rare", `#/review/${wide.id}?state=all`, async (p) => {
    const differences = [{ id: E.x, superseded_by: E.timeout, expected: E.y }, { id: E.old, superseded_by: null, expected: E.fresh }, { id: E.third }, { id: E.note, later: true }];
    await p.route("**/undo", (r) => r.fulfill({ status: 409, json: { error: { code: "conflict", message: "Something changed.", hint: "Look at it.", details: { differences } } } }));
    await press(p, "Take it back");
    await p.locator("dialog .solid").click();
    for (const t of ["is now replaced by", "is no longer replaced", "would replace itself", "is different now"]) await expect(p.locator(".problem-list")).toContainText(t);
  }, refused);
  await visit(m, "real-loop", `#/review/${loop.id}`, async (p) => { await press(p, "Approve"); await expect(p.locator(".problem")).toContainText("not in force"); }, { allow: /status of 400/ });
  await visit(m, "real-topic", `#/journal/${ended}`, async (p) => { await press(p, "More actions"); await p.locator(".menu-item", { hasText: "expiry date" }).click(); await press(p, "Remove the date"); await p.locator(".toast button", { hasText: "Show the other" }).click(); await expect(p.locator(".reader h1")).toContainText("in May"); }, refused);
  await visit(m, "real-stale", `#/review/${stale.id}`, async (p) => {
    await press(p, "Approve");
    await expect(p.locator(".problem")).toContainText("The proposal is old");
    await expect(p.locator(".problem .diff")).toContainText("Reports have 60 seconds");
    await p.screenshot({ path: `${out}real-stale-open.png` });
    await p.locator(".problem button", { hasText: "Reject" }).click();
    await p.locator("dialog .solid").click();
    await expect(p.locator(".problem")).toHaveCount(0);
    await expect(p.locator(".change-state")).toContainText("rejected");
  }, refused);
  await m.api("POST", "/entries", { workspace: "atlas", type: "lesson", title: "Restores need 35 minutes", content: "Measured in July.", topic: "restore-time" });
  await visit(m, "real-stale-entry", `#/review/${replace.id}`, async (p) => { await press(p, "Approve"); await expect(p.locator(".problem")).toContainText("The proposal is old"); await expect(p.locator(".problem .diff")).toContainText("July"); }, refused);
  await visit(m, "real-write", "#/journal", async (p) => {
    await p.keyboard.press("n");
    await p.getByLabel("Title").fill("Written in the browser");
    await p.getByLabel("Text", { exact: true }).fill("password=hunter2hunter2 is not kept");
    await press(p, "Save");
    await expect(p.locator(".toast").first()).toContainText("removed");
    await p.evaluate(() => void (location.hash = "#/knowledge/new"));
    await p.getByLabel("Title").fill("Invoices");
    await p.getByPlaceholder("area/name").fill("billing/invoices");
    await p.locator(".cm-content").click();
    await p.keyboard.type("Round each line.");
    await press(p, "Save");
    await expect(p.locator(".reader h1")).toContainText("Invoices");
  });
  // "Use the newest" replaces the text of a person: Ctrl Z and the toast bring it back.
  const invoices = await page("billing/invoices");
  await visit(m, "real-use-newest", `#/knowledge/${invoices.id}?edit=1`, async (p) => {
    const text = p.locator(".cm-content");
    const back = p.locator(".toast button", { hasText: "Bring my text back" });
    const only = async (yes, no) => { await expect(text).toContainText(yes); await expect(text).not.toContainText(no); };
    await text.click();
    await p.keyboard.press("Control+End");
    await p.keyboard.type(" MINE");
    await p.getByLabel("Title", { exact: true }).fill("My title");
    await m.api("POST", "/changes", { workspace: invoices.workspace, note: "A change by somebody else", operations: [update("billing/invoices", invoices.revision, "THEIRS")] });
    await p.locator(".notice", { hasText: "changed while you write" }).getByRole("button").click();
    await press(p, "Use the newest");
    await only("THEIRS", "MINE");
    await expect(p.getByLabel("Title", { exact: true })).toHaveValue("Invoices");
    // One step back, and one step forward.
    await text.click();
    await p.keyboard.press("Control+z");
    await only("MINE", "THEIRS");
    await p.keyboard.press("Control+Shift+z");
    await only("THEIRS", "MINE");
    await back.click();
    await only("MINE", "THEIRS");
    await expect(p.getByLabel("Title", { exact: true })).toHaveValue("My title");
    // That is a step too.
    await text.click();
    await p.keyboard.press("Control+z");
    await only("THEIRS", "MINE");
    await p.keyboard.press("Control+Shift+z");
    await only("MINE", "THEIRS");
    await press(p, "Save");
    await expect(p.locator(".reader h1")).toContainText("My title");
    await expect(p.locator(".reader .prose")).toContainText("MINE");
  });
  // The person left the editor before the click: the text comes back as a draft, beside the newest.
  const again = await page("billing/invoices");
  await visit(m, "real-use-newest-left", `#/knowledge/${again.id}?edit=1`, async (p) => {
    await p.locator(".cm-content").click();
    await p.keyboard.type("LATER ");
    await m.api("POST", "/changes", { workspace: again.workspace, note: "One more change", operations: [update("billing/invoices", again.revision, "NEWER")] });
    await p.locator(".notice", { hasText: "changed while you write" }).getByRole("button").click();
    await press(p, "Use the newest");
    await expect(p.locator(".cm-content")).toContainText("NEWER");
    await p.locator(".page-editor .bar").getByRole("button", { name: "Close" }).click();
    await expect(p.locator(".reader .prose")).toContainText("NEWER");
    await p.locator(".toast button", { hasText: "Bring my text back" }).click();
    await expect(p.locator(".stale")).toContainText("LATER");
    await press(p, "Keep mine, and edit");
    await expect(p.locator(".cm-content")).toContainText("LATER");
  });
  await visit(m, "real-live", "#/journal", async (p) => { await claude.save(s3, "note", "Seen without a reload", "By the event stream."); await expect(p.locator(".entry-row", { hasText: "Seen without a reload" })).toBeVisible(); });
  await visit(m, "real-palette-again", "#/home", async (p) => {
    const file = "**/Palette-*.js";
    await p.route(file, (r) => r.abort());
    await p.keyboard.press("Control+k");
    await expect(p.locator(".toast")).toContainText("did not open");
    await p.unroute(file);
    await p.keyboard.press("Control+k");
    await expect(p.locator(".palette, dialog[open]").first()).toBeVisible();
  }, { allow: /Failed to load/ });
  const reader = await m.api("POST", "/keys", { name: "a person who reads", kind: "person", role: "reader", workspaces: ["atlas"] });
  await desktop(m);
  await belowPath(m);
  await visit(m, "real-reader", "#/agents", (p) => expect(p.locator(".keys-table")).toHaveCount(0), { key: reader.secret });
  await visit(m, "real-reader-review", `#/review/${loop.id}`, (p) => expect(p.getByRole("button", { name: "Approve" })).toHaveCount(0), { key: reader.secret });
  await visit(m, "real-door", "#/home", async (p) => { await expect(p.locator(".door-server")).toContainText(m.url); await expect(p.getByLabel("Server")).toHaveCount(0); }, { key: `mm_${"x".repeat(40)}`, allow: /status of 401/ });
} finally {
  await m.close();
  await browser.close();
}
console.log(problems.length ? `PROBLEMS\n${problems.join("\n")}` : "no problems");
process.exitCode = problems.length ? 1 : 0;
