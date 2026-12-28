// An agent: the official MCP client of the TypeScript SDK, over Streamable HTTP or over stdio.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";

export type Role = "reader" | "contributor" | "curator";
export interface Receipt {
  id: string;
  outcome: string;
  revision: number;
  redacted: number;
}
export interface ChangeReceipt {
  id: string;
  state: "applied" | "held";
  held_because: string[];
  revisions: Record<string, number>;
  redacted: number;
  /** A page of the change is still outdated, and how to end it. */
  note?: string;
}
export interface ToolError {
  code: string;
  message: string;
  hint: string;
}

export class Agent {
  private constructor(private readonly client: Client) {}

  private static async connect(transport: Transport, name: string): Promise<Agent> {
    const client = new Client({ name, version: "1.0.0" });
    await client.connect(transport);
    return new Agent(client);
  }
  static http(url: string, secret: string, name: string): Promise<Agent> {
    return Agent.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${secret}` } } }), name);
  }
  static stdio(dir: string, name: string, env: Record<string, string>): Promise<Agent> {
    return Agent.connect(new StdioClientTransport({ command: process.env.MONUMENTUM_BIN!, args: ["mcp", "--data", dir], env, stderr: "inherit" }), name);
  }
  /** Ends the connection. With stdio, this also ends the process that the client started. */
  close(): Promise<void> {
    return this.client.close();
  }

  async tools(): Promise<string[]> {
    return (await this.client.listTools()).tools.map((t) => t.name);
  }
  private async raw(name: string, args: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
    const result = await this.client.callTool({ name, arguments: args });
    const content = result.content as { type: string; text: string }[];
    return { text: content.map((c) => c.text).join("\n"), isError: Boolean(result.isError) };
  }
  /** The text of a tool that must work. */
  async call(name: string, args: Record<string, unknown>): Promise<string> {
    const { text, isError } = await this.raw(name, args);
    if (isError) throw new Error(`${name} failed: ${text}`);
    return text;
  }
  /** The error of a tool that must fail. */
  async fail(name: string, args: Record<string, unknown>): Promise<ToolError> {
    const { text, isError } = await this.raw(name, args);
    if (!isError) throw new Error(`${name} did not fail: ${text}`);
    return (JSON.parse(text) as { error: ToolError }).error;
  }

  async open(workspace: string, more: { task?: string; purpose?: "work" | "maintenance"; budget?: number } = {}): Promise<{ session: string; context: string }> {
    const context = await this.call("memory_open", { workspace, ...more });
    const session = /^session: (s_[0-9a-z]{10})$/m.exec(context)?.[1];
    if (!session) throw new Error(`no session in: ${context}`);
    return { session, context };
  }
  async save(session: string, type: string, title: string, content: string, more: Record<string, unknown> = {}): Promise<Receipt> {
    return JSON.parse(await this.call("memory_save", { session, type, title, content, ...more })) as Receipt;
  }
  async change(session: string, note: string, operations: Record<string, unknown>[]): Promise<ChangeReceipt> {
    return JSON.parse(await this.call("memory_change", { session, note, operations })) as ChangeReceipt;
  }
}
