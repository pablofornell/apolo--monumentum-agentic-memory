// The text that connects an agent. All of it comes from `/api/status` and one key.
export interface Snippet {
  id: string;
  name: string;
  /** Where to put it. */
  where: string;
  text: string;
}
const HOLDER = "YOUR_KEY";
const toml = (s: string) => JSON.stringify(s);
/** Cuts a command as a shell does, for the clients that want a list. */
export function words(command: string): string[] {
  const out: string[] = [];
  let word = "";
  let quote = "";
  let open = false;
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!;
    if (quote) {
      if (c === quote) quote = "";
      else if (c === "\\" && quote === '"' && /["\\$`]/.test(command[i + 1] ?? "")) word += command[++i];
      else word += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      open = true;
    } else if (c === "\\" && i + 1 < command.length) {
      word += command[++i];
      open = true;
    } else if (/\s/.test(c)) {
      if (open || word) out.push(word);
      word = "";
      open = false;
    } else word += c;
  }
  if (open || word) out.push(word);
  return out;
}

export function snippets(s: { mcp_url: string; stdio_command: string }, key: string | null): { local: Snippet[]; http: Snippet[] } {
  const secret = key ?? HOLDER;
  const [command = "monumentum", ...args] = words(s.stdio_command);
  const json = (server: unknown) => JSON.stringify({ mcpServers: { monumentum: server } }, null, 2);
  return {
    local: [
      { id: "claude", name: "Claude Code", where: "Run it in a terminal.", text: `claude mcp add monumentum -- ${s.stdio_command}` },
      { id: "codex", name: "Codex", where: "Add it to ~/.codex/config.toml.", text: `[mcp_servers.monumentum]\ncommand = ${toml(command)}\nargs = [${args.map(toml).join(", ")}]` },
      { id: "json", name: "Cursor and others", where: "Add it to ~/.cursor/mcp.json, or to the MCP file of your client.", text: json({ command, args }) },
    ],
    http: [
      { id: "claude", name: "Claude Code", where: "Run it in a terminal.", text: `claude mcp add --transport http monumentum ${s.mcp_url} --header "Authorization: Bearer ${secret}"` },
      { id: "codex", name: "Codex", where: "Add it to ~/.codex/config.toml, and set the key in the environment.", text: `# export MONUMENTUM_KEY=${secret}\n[mcp_servers.monumentum]\nurl = ${toml(s.mcp_url)}\nbearer_token_env_var = "MONUMENTUM_KEY"` },
      { id: "json", name: "Cursor and others", where: "Add it to ~/.cursor/mcp.json, or to the MCP file of your client.", text: json({ url: s.mcp_url, headers: { Authorization: `Bearer ${secret}` } }) },
    ],
  };
}
/** The text that starts the upkeep in an agent. */
export const upkeep = (mode: "compile" | "sleep", workspace: string) =>
  mode === "compile"
    ? `Compile the memory of the workspace "${workspace}". Open Monumentum with memory_open (purpose "maintenance"), call memory_upkeep with the mode "compile", follow the guide, send your changes with memory_change, and close the session.`
    : `Tidy the memory of the workspace "${workspace}". Open Monumentum with memory_open (purpose "maintenance"), call memory_upkeep with the mode "sleep", follow the guide, send your changes with memory_change, and close the session.`;
