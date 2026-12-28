// One memory for one test: the real server on a free port with its own data folder. It stops exactly the process
// that it started.
import { type ChildProcessByStdio, execFileSync, spawn } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { Readable } from "node:stream";
import { Agent, type Role } from "./agent.ts";

export function binary(): string {
  const path = process.env.MONUMENTUM_BIN;
  if (!path) throw new Error("Set MONUMENTUM_BIN to the server binary. See e2e/run.sh.");
  return path;
}

/** The environment of the program, without what could change which memory it opens. */
export function cleanEnv(more: Record<string, string> = {}): Record<string, string> {
  const env = { ...process.env, ...more } as Record<string, string>;
  delete env.MONUMENTUM_DATA;
  delete env.MONUMENTUM_KEY;
  if (!("RUST_LOG" in more)) delete env.RUST_LOG;
  return env;
}

export class Memory {
  url = "";
  owner = "";
  /** All that the server wrote, also before a restart. */
  output = "";
  private child: ChildProcessByStdio<null, Readable, Readable> | null = null;
  private agents: Agent[] = [];

  private constructor(readonly dir: string, private readonly env: Record<string, string>) {}

  static async start(env: Record<string, string> = {}): Promise<Memory> {
    const memory = new Memory(await mkdtemp(join(tmpdir(), "monumentum-e2e-")), env);
    await memory.boot("127.0.0.1:0");
    return memory;
  }

  private async boot(bind: string): Promise<void> {
    const child = spawn(binary(), ["serve", "--bind", bind, "--data", this.dir], { env: cleanEnv(this.env), stdio: ["ignore", "pipe", "pipe"] });
    this.child = child;
    let errors = "";
    child.stderr.on("data", (d) => ((errors += d), (this.output += d)));
    child.stdout.on("data", (d) => (this.output += d));
    const lines = createInterface({ input: child.stdout });
    const first = await new Promise<string>((done, fail) => {
      const timer = setTimeout(() => fail(new Error(`the server did not start in 20 s: ${errors}`)), 20_000);
      lines.once("line", (l) => (clearTimeout(timer), done(l)));
      child.once("error", (e) => (clearTimeout(timer), fail(e)));
      child.once("exit", (code) => (clearTimeout(timer), fail(new Error(`the server ended with ${code}: ${errors}`))));
    });
    const url = /^Monumentum runs at (http:\/\/\S+?)\/?$/.exec(first)?.[1];
    if (!url) throw new Error(`unexpected first line: ${first}`);
    this.url = url;
    this.owner = (await readFile(join(this.dir, "owner.key"), "utf8")).trim();
  }

  async stop(): Promise<void> {
    const child = this.child;
    this.child = null;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const gone = new Promise<void>((done) => child.once("exit", () => done()));
    child.kill("SIGTERM");
    const hard = setTimeout(() => child.kill("SIGKILL"), 10_000);
    await gone;
    clearTimeout(hard);
  }

  /** The same memory at the same address. */
  async restart(): Promise<void> {
    await this.stop();
    await this.boot(new URL(this.url).host);
  }

  async close(): Promise<void> {
    await Promise.all(this.agents.map((a) => a.close().catch(() => {})));
    await this.stop();
    // Only the folder that `mkdtemp` made for this test.
    await rm(this.dir, { recursive: true, force: true });
  }

  /** The HTTP API with the owner key, as a person. */
  async api<T = any>(method: string, path: string, body?: unknown): Promise<T> {
    const answer = await fetch(`${this.url}/api${path}`, {
      method,
      headers: { Authorization: `Bearer ${this.owner}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await answer.text();
    if (!answer.ok) throw new Error(`${method} ${path} -> ${answer.status} ${text}`);
    return JSON.parse(text) as T;
  }

  /** A new key for an agent, and the official MCP client connected with it over HTTP. */
  async agent(name: string, role: Role = "curator"): Promise<Agent> {
    const key = await this.api<{ secret: string }>("POST", "/keys", { name, kind: "agent", role, workspaces: null });
    return this.track(await Agent.http(this.url, key.secret, name));
  }
  async agentWithKey(secret: string, name: string): Promise<Agent> {
    return this.track(await Agent.http(this.url, secret, name));
  }
  /** `monumentum mcp` on the data folder of this memory, as an agent on this computer starts it. */
  async stdioAgent(name: string): Promise<Agent> {
    return this.track(await Agent.stdio(this.dir, name, cleanEnv()));
  }
  private track(agent: Agent): Agent {
    this.agents.push(agent);
    return agent;
  }

  /**
   * The server has the clock of the system, so a test cannot move it. This makes items older instead: it moves the
   * start of their clock back in the database.
   */
  async age(ids: string[], days: number): Promise<void> {
    const sql = "UPDATE item SET fresh_from = fresh_from - ?, created_at = created_at - ?, updated_at = updated_at - ? WHERE id = ?";
    const db = join(this.dir, "memory.db");
    const ms = days * 86_400_000;
    // Node 24 (the image of Playwright) has SQLite and no Python. Node 20 has no SQLite, so Python does it there.
    const sqlite = await import("node:sqlite" as string).catch(() => null);
    if (sqlite) {
      const open = new sqlite.DatabaseSync(db, { timeout: 5000 });
      try {
        for (const id of ids) if (Number(open.prepare(sql).run(ms, ms, ms, id).changes) !== 1) throw new Error(`no item ${id}`);
      } finally {
        open.close();
      }
      return;
    }
    const script = [
      "import sqlite3, sys",
      "db = sqlite3.connect(sys.argv[1], timeout=5)",
      "ms = int(sys.argv[3])",
      "for id in sys.argv[4:]:",
      "    if db.execute(sys.argv[2], (ms, ms, ms, id)).rowcount != 1: sys.exit('no item ' + id)",
      "db.commit()",
    ].join("\n");
    execFileSync("python3", ["-I", "-c", script, db, sql, String(ms), ...ids]);
  }

  /** All files of the data folder, with their bytes. */
  async files(): Promise<{ path: string; bytes: Buffer }[]> {
    const entries = await readdir(this.dir, { recursive: true, withFileTypes: true });
    return Promise.all(entries.filter((e) => e.isFile()).map(async (e) => ({ path: join(e.parentPath, e.name), bytes: await readFile(join(e.parentPath, e.name)) })));
  }
}
