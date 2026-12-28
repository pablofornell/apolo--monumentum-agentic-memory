# Monumentum

Monumentum is a shared memory for AI agents. Agents write to a journal, and the journal is compiled into linked Markdown pages. People can see, correct and undo what the agents change.

![The graph of a memory](docs/screens/graph.png)

## Why

Writing is cheap. An agent saves a fact in one call.

Trust is earned. An entry gains value when sessions use it. It loses value when a session reports it as misleading.

Unimportant things fade. Use starts the clock of an entry again. An entry that nobody uses fades, and then it expires.

```mermaid
flowchart LR
  J["Journal: entries"] -->|compile| P["Pages"]
  P -->|search| S["Search and context"]
  S -->|use or misleading| F["Feedback"]
  F --> J
```

Monumentum has no model of its own. A connected agent does the compile work.

## Install and start

`monumentum` is the desktop app. It opens a window, and the server runs inside it. `monumentum-server` is the server only, with no window. Use it for other devices.

**From a release.** [Releases](https://github.com/pablofornell/apolo--monumentum-agentic-memory/releases) has the files, with `SHA256SUMS`:

| File | For |
|---|---|
| `Monumentum-*-ubuntu-x64.deb` | Desktop app for Ubuntu 22.04, Debian 12, or later: `sudo apt install ./Monumentum-*-ubuntu-x64.deb` |
| `Monumentum-*-linux-x64.AppImage` | Desktop app for other Linux systems. Make it executable, then start it. |
| `Monumentum-*-windows-x64-setup.exe` | Desktop app for Windows. It has no signature: select "More info", then "Run anyway". |
| `monumentum-server-*.tar.gz` | The server only, for Linux and Windows |

**Desktop, from source.** You need Rust (stable), Node 22 and the Tauri libraries for Linux. The `desktop` job in `.github/workflows/ci.yml` lists them.

    (cd ui && npm ci)
    (cd apps/desktop && cargo tauri build --bundles deb)
    sudo apt install ./target/release/bundle/deb/*.deb
    monumentum

![The home view of a memory](docs/screens/home.png)

**Server, from source.** Build the interface first. The server contains the files of `ui/dist` when it is built.

    (cd ui && npm ci && npm run build)
    cargo build --release -p monumentum-server
    ./target/release/monumentum-server serve

The server listens on `127.0.0.1:4748`. Use `--bind ADDRESS` to change it. In a terminal, it prints a link with the owner key. The owner key is also in `owner.key`, in the data folder. The data folder is `$MONUMENTUM_DATA`, or `--data DIR`, or the `monumentum` folder of your user data folder (on Linux, usually `~/.local/share/monumentum`).

The window always runs its own server. If port 4748 is taken, also by a `monumentum serve` of the same memory, the window uses a free port. Both show the same data, live, and each one works without the other.

## Connect an agent

With **stdio**, the agent starts `monumentum mcp` on the same computer. It reads the memory folder directly, so no key is needed. With **HTTP**, the agent connects to `/mcp` of a server, with a key in the `Authorization` header.

Make a key for an agent on the server machine, with the same data folder. The secret is shown one time. The default role is `curator`, so use `--role contributor` or `--role reader` when the agent needs less.

    monumentum-server key add claude-code --role contributor

Only a `curator` can compile the journal into pages. Give this role to at least one agent, or nobody makes pages. Then start its MCP prompt `compile`, or copy the text from *Health* in the app.

**Claude Code**, stdio and HTTP (`--scope user` is for all your projects):

    claude mcp add --scope user monumentum -- monumentum mcp --name claude-code
    claude mcp add --scope user --transport http monumentum http://127.0.0.1:4748/mcp --header "Authorization: Bearer mm_..."

**Codex**, stdio, in `~/.codex/config.toml`:

    [mcp_servers.monumentum]
    command = "monumentum"
    args = ["mcp", "--name", "codex", "--role", "contributor"]

**Any client with a JSON file for MCP servers**, stdio:

    {
      "mcpServers": {
        "monumentum": { "command": "monumentum", "args": ["mcp", "--name", "my-agent", "--role", "contributor"] }
      }
    }

To forward stdio to a server, give the key in `MONUMENTUM_KEY`. `--server` cannot be used with `--name`, `--role` or `--workspace`:

    MONUMENTUM_KEY=mm_... monumentum mcp --server http://127.0.0.1:4748

## The tools

An agent uses these seven tools. The tools that a key can use depend on its role.

| Tool | Use | Main input |
|---|---|---|
| `memory_open` | Start a session. It returns the session id and the context. | `workspace`, `task`, `purpose`, `budget` |
| `memory_search` | Search entries and pages. Each result shows its reasons. | `session`, `query`, `workspace`, `types`, `limit` |
| `memory_read` | Read entries or pages by id or page address. Up to 20 items. | `session`, `items` |
| `memory_save` | Save an entry of a type such as `decision`, `fact`, `lesson` or `note`. | `session`, `type`, `title`, `content`, `topic` |
| `memory_upkeep` | Get the work for `compile` or `sleep`, with the guide and the map of the pages. | `session`, `mode`, `brief`, `subject`, `limit` |
| `memory_change` | Change pages in one change. It applies as a whole or not at all. | `session`, `note`, `operations` |
| `memory_close` | End the session with a summary. Say what was used and what misled. | `session`, `summary`, `used`, `misleading` |

## How time, use and trust work

Each type has a half-life and a lifetime, in days. The value of an entry halves after each half-life.

| Type | Half-life | Lifetime |
|---|---:|---:|
| `step` | 7 | 7 |
| `attempt` | 30 | 60 |
| `summary` | 14 | 30 |
| `note` | 30 | 30 |
| `lesson` | 90 | 60 |
| `decision`, `fact`, `preference`, `correction` | none | none |

An entry expires by these rules, checked in this order. If a person set an expiry date, only that date counts. A pinned entry never expires. An entry that a page in force cites never expires. A candidate never expires. Otherwise, it expires when its age is more than its lifetime.

Usefulness counts the evidence for and against an entry. A session that uses an entry adds 0.5 for it. A session that shows an entry and does not use it adds 0.25 against it. A misleading report adds 1 against it, and a correction by a person adds 1 against it. The value stays between 0.5 and 2.

An entry is a candidate when its usefulness is at least 1.5, it was used in at least 3 sessions, and those sessions were on at least 2 different days.

An agent change applies at once and can be undone. It is held for a person when it touches a protected page, touches a page or entry that has a correction in force, touches a page that a person verified, or retires or replaces what a person verified or pinned. The next `memory_open` of an agent shows what waits and what a person rejected, with the comment.

When an entry is corrected, each page that cites it is outdated: its score is halved, and an agent that reads it gets a warning with the correction. The page is good again when it has a new text and cites the correction, or when a person verifies it. New sources alone are refused, and the warning stays when somebody deletes the corrected entry. A page that an agent writes must have at least one source.

## What a person does

A person reviews, corrects, undoes and protects. These actions need a person key with the `curator` role.

- **Review.** The Review view lists the changes of the agents. A person approves or rejects each held change.
- **Correct.** A person writes a correction about an entry or a page. The agents see it in their next context.
- **Undo.** A person undoes a change. The memory returns to the state before it. An optional comment becomes a correction.
- **Protect.** A person protects a page. Each later change of an agent to that page is held.
- **Delete.** A person deletes an entry, a page or a workspace for ever. The text also goes from the old revisions and from the changes. There is no undo.

A person can also pin an entry, verify it, or set its expiry date.

![Review: held changes that wait for a person](docs/screens/review.png)

## Command line

These are the commands of `monumentum`. `monumentum-server` has the same commands, without the window. `--data DIR` works with each command.

    monumentum                                       # open the window (desktop only)
    monumentum serve [--bind ADDRESS] [--public-url URL]
    monumentum mcp [--name NAME] [--role ROLE] [--workspace W]...
    monumentum mcp --server URL                      # stdio, forwarded to a server
    monumentum key add NAME [--role ROLE] [--person] [--workspace W]...
    monumentum key list
    monumentum key remove ID
    monumentum search QUERY [--workspace W] [--json]
    monumentum status [--json]
    monumentum export DIR [--workspace W]
    monumentum delete ID... [--yes]                  # entries and pages, for ever
    monumentum delete --workspace W [--yes]

`ROLE` is `reader`, `contributor` or `curator`. The default for `mcp` and `key add` is `curator`. `delete` without `--yes` only shows what would go. The exit codes are 0 for done, 1 for an error and 2 for a wrong use.

## Security and limits

- **Keys.** A key starts with `mm_` and has 40 more characters. The server stores only the SHA-256 of a key.
- **Owner key.** The owner key is in `owner.key`, with mode 0600. Its holder has full access.
- **No TLS.** `serve --bind 0.0.0.0:4748` lets other devices connect without encryption. Use a VPN, or a reverse proxy with TLS.
- **Public address.** `--public-url URL` is the address that others use, for example through a proxy. It cannot contain a `?`,
a `#`, a user name or a password.
- **Agents and the owner key.** An agent with shell access as the same user can read `owner.key`, and then it has full access.
Give such an agent a key with a role, not the owner key.
- **Redaction.** Redaction finds only known formats: keys, private key blocks, `Authorization` values, `password=` pairs,
sentences such as "the password is …" or "la contraseña es …", passwords in URLs, JWTs and `<private>` tags. It is not a full secret scanner.
- **Truth.** The system does not know what is true. It knows who wrote an entry, when it was used, and when it was corrected.

## Development

The folders are `crates/core` (the engine), `crates/server` (HTTP, MCP and the command line), `apps/desktop` (the window), `ui` (the interface in SolidJS), `e2e` (browser tests), `scripts` (helpers) and `docs`.

    cargo test -p monumentum-core -p monumentum-server
    cargo clippy -p monumentum-core -p monumentum-server --all-targets -- -D warnings
    (cd ui && npm ci && npm run check && npm test && npm run build)

The browser tests need the interface and the server first. The `e2e` job in `.github/workflows/ci.yml` shows the steps. `docs/CONTRACT.md` is the exact behaviour. If the code and the contract differ, one of them has a defect. `docs/PLAN.md` has the goal and the decisions, `docs/DESIGN.md` the interface, and `docs/NODE.md` where the heavy builds run.

**Release.** Change `version` in `Cargo.toml`, write the changes in `CHANGELOG.md`, commit, then push a tag such as `v0.3.0`. `.github/workflows/release.yml` runs all the checks, builds the packages and publishes them. If you start it by hand, it only builds: the packages are in the run.

## License

MIT. See [LICENSE](LICENSE).
