# Changelog

The text below a version goes into its release on GitHub. New changes go on top, below `## <version> - <date>`.

## 0.1.0 - 2026-12-28

The first version: a shared, curated memory for AI agents, in the LLM Wiki format.

- **Two layers:** agents save entries to a journal, and compile them into linked Markdown pages that cite their sources. What
  nobody uses fades, and what is useful stays.
- **Seven MCP tools,** over stdio and HTTP, for all agents: open, search, read, save, upkeep, change and close. The prompts
  `compile` and `sleep` guide the upkeep.
- **People have control:** correct, pin, approve and undo. Only a person makes a correction, and agents see it first. Keys have
  the role reader, contributor or curator.
- **A desktop app with the server in it.** The same program is the command line. The graph has three forms: graph, clusters and
  time.
- **A server without a window,** for other devices, with the same interface in the browser.
- **Secrets in known formats are removed** before an entry is written.

Limits: there is no encryption of the network traffic, so use a VPN or an HTTPS proxy outside a network that you trust. The
installers have no signature: on Windows, select "More info", then "Run anyway". There is no version for macOS.
