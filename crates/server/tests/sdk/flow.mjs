// Runs the official MCP client against the real program: HTTP, stdio and the bridge.
//   scripts/test-sdk.sh builds the program and runs this: node flow.mjs [path of monumentum-server]
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const binary = resolve(process.argv[2] ?? join(import.meta.dirname, "../../../../target/debug/monumentum-server"));
const data = mkdtempSync(join(tmpdir(), "monumentum-sdk-"));
const server = spawn(binary, ["serve", "--bind", "127.0.0.1:0", "--data", data], { stdio: ["ignore", "pipe", "inherit"] });

const CURATOR = ["memory_open", "memory_search", "memory_read", "memory_save", "memory_upkeep", "memory_change", "memory_close"];

/** The text of a tool result. It has one text block and no structured content. */
async function call(client, name, args, isError = false) {
  const result = await client.callTool({ name, arguments: args });
  assert.equal(result.content.length, 1);
  assert.equal(result.structuredContent, undefined);
  assert.equal(Boolean(result.isError), isError, `${name}: ${result.content[0].text}`);
  return result.content[0].text;
}

async function flow(label, transport) {
  const client = new Client({ name: `sdk-${label}`, version: "1.0.0" });
  await client.connect(transport);
  assert.equal(client.getServerVersion().name, "monumentum");
  assert.match(client.getInstructions(), /memory_open/);
  await client.ping();
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name), CURATOR);

  const context = await call(client, "memory_open", { workspace: `sdk-${label}`, task: "Check the client" });
  const session = context.split("\n")[0].replace("session: ", "");
  assert.match(session, /^s_/);
  const receipt = JSON.parse(await call(client, "memory_save", { session, type: "fact", title: "Client works", content: `The ${label} client works.` }));
  assert.equal(receipt.outcome, "created");
  assert.match(await call(client, "memory_search", { session, query: "client" }), new RegExp(receipt.id));
  assert.match(await call(client, "memory_read", { session, items: [receipt.id] }), /client works/);
  assert.match(await call(client, "memory_upkeep", { session, mode: "compile" }), /How to compile/);
  const change = JSON.parse(await call(client, "memory_change", {
    session,
    note: "first page",
    operations: [{ op: "create_page", address: "test/client", type: "guide", title: "Client", body: "It works.", sources: [receipt.id] }],
  }));
  assert.equal(change.state, "applied");

  // Each kind of tool error arrives as a result, not as an exception of the client.
  assert.match(await call(client, "memory_read", { session, items: ["e_0000000000"] }, true), /"not_found"/);
  assert.match(await call(client, "memory_save", { session, type: "wrong" }, true), /"invalid"/);
  assert.match(await call(client, "memory_change", { session, note: "n", operations: [{ op: "retire_page", address: "test/client", base_revision: 9 }] }, true), /"stale_revision"/);
  await call(client, "memory_close", { session, summary: "Checked.", used: [receipt.id] });
  assert.match(await call(client, "memory_search", { session, query: "client" }, true), /"wrong_state"/);

  const { prompts } = await client.listPrompts();
  assert.deepEqual(prompts.map((p) => p.name), ["compile", "sleep"]);
  const prompt = await client.getPrompt({ name: "sleep", arguments: { workspace: "x" } });
  assert.match(prompt.messages[0].content.text, /memory_upkeep/);
  await client.close();
  console.log(`PASS ${label}: full flow`);
}

async function main() {
  const lines = createInterface({ input: server.stdout });
  const first = await new Promise((done, fail) => {
    lines.once("line", done);
    server.once("exit", () => fail(new Error("the server did not start")));
  });
  const url = first.replace("Monumentum runs at ", "").replace(/\/$/, "");
  const owner = readFileSync(join(data, "owner.key"), "utf8").trim();
  const key = async (name, role) => {
    const answer = await fetch(`${url}/api/keys`, {
      method: "POST",
      headers: { Authorization: `Bearer ${owner}`, "Content-Type": "application/json" },
      body: JSON.stringify({ name, kind: "agent", role, workspaces: null }),
    });
    assert.equal(answer.status, 200);
    return (await answer.json()).secret;
  };
  const http = (secret) =>
    new StreamableHTTPClientTransport(new URL(`${url}/mcp`), secret ? { requestInit: { headers: { Authorization: `Bearer ${secret}` } } } : {});
  const agent = await key("sdk-agent", "curator");

  await flow("http", http(agent));

  for (const [label, secret] of [["no key", null], ["bad key", "mm_wrong"]]) {
    const client = new Client({ name: "sdk-bad", version: "1.0.0" });
    await client.connect(http(secret));
    assert.equal((await client.listTools()).tools.length, CURATOR.length);
    assert.match(await call(client, "memory_open", { workspace: "w" }, true), /"unauthorized"/);
    await client.close();
    console.log(`PASS http, ${label}: connects, and each tool tells what is wrong`);
  }

  const reader = new Client({ name: "sdk-reader", version: "1.0.0" });
  await reader.connect(http(await key("sdk-reader", "reader")));
  assert.deepEqual((await reader.listTools()).tools.map((t) => t.name), ["memory_open", "memory_search", "memory_read", "memory_close"]);
  await reader.close();
  console.log("PASS http: the tools of a reader");

  await flow("stdio", new StdioClientTransport({ command: binary, args: ["mcp", "--data", data], stderr: "inherit" }));
  await flow("bridge", new StdioClientTransport({ command: binary, args: ["mcp", "--server", url], env: { MONUMENTUM_KEY: agent }, stderr: "inherit" }));
}

try {
  await main();
} finally {
  server.kill("SIGTERM");
  rmSync(data, { recursive: true, force: true });
}
