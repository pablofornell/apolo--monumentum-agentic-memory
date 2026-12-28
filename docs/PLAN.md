# Plan

The product, the reasons and the test list are in `shared-agent-memory.md`. The exact behaviour is in `docs/CONTRACT.md`.

Monumentum is a shared, curated memory for AI agents. Agents write to a journal and compile it into linked Markdown
pages (the LLM Wiki pattern). People see, correct and undo. Writing is cheap, trust is earned, unimportant things fade.

    agent --stdio--> monumentum mcp ---+
    agent --HTTP---> /mcp ---+         |
                             v         v
    UI ----HTTP----> /api -> server -> core engine -> one SQLite file (WAL, FTS5)
                             ^
    Tauri window ------------+ (the server is in the same process)

## Rules of the engine

1. One SQL view calculates decay, expiry, usefulness and "in force". All queries read it. No job marks entries as expired.
2. One function checks permissions. One function removes secrets, before all other work.
3. One path changes pages: a `change` with operations. Agents, people, approval and undo use it.
4. One append-only activity table gives the log, the "shown" facts and the live events.
5. The engine gets the time from a clock that a test can move.

## Decisions

| # | Decision | Reason |
|---|---|---|
| D1 | SQLite in WAL mode, no other database | One file. Stdio agents and the app can use it at the same time |
| D2 | Keyword search only (FTS5) | The brief starts with this. The rank function has one place to add semantic search |
| D3 | The official Rust MCP SDK (`rmcp`) | We do not maintain the protocol |
| D4 | A session is an explicit id in each call | It operates with stateless clients |
| D5 | A workspace `shared` is always there; each search and context includes it | Preferences apply to all projects |
| D6 | People use the API. A caller through MCP is always an agent | An agent cannot make a correction |
| D7 | Only bearer tokens, no cookies | No CSRF |
| D8 | OKF is the export format; the live clocks stay in the database | The brief recommends this |
| D9 | No model in the product: compile and sleep give work to a connected agent | The brief states this |
| D10 | Graph with three forms: graph, clusters, time | Typical and useful; no decoration without data |
| D11 | UI language: simple English | The same as Mindcorpus |
| D12 | Not in the MVP: semantic search, TLS, passwords, a scheduler | Not necessary to prove the core |
| D13 | Builds and tests run on the Barbecue node and on this computer, with limits (`docs/NODE.md`) | The user asked for this; neither of them gets too much load |

## Tasks

Each subagent continues until its task is complete and checked.

| Task | Subagent (model) | Reason | Inputs | Outputs | Depends on |
|---|---|---|---|---|---|
| T1 Contract and roles | coordinator | One author keeps it consistent | brief, Mindcorpus design | `docs/CONTRACT.md`, `.claude/agents/` | – |
| T2 Core engine | `rust-engineer` (opus) | Time, trust and undo rules interact | contract, brief | `crates/core` and tests | T1 |
| T3 Interface | `ux-ui-designer` (opus) | Design and graphics work | contract, Mindcorpus `ui/` | `ui/`, `docs/DESIGN.md` | T1 |
| T4 Server, MCP, CLI | `implementer` (sonnet) | Large, but the contract is clear | contract, `crates/core` | `crates/server` and tests | T2 |
| T5 Desktop and package | `implementer` (sonnet) | A proven pattern exists | server, UI, Mindcorpus `apps/desktop` | `apps/desktop`, `.deb`, smoke test | T3, T4 |
| T6 End-to-end test | `implementer` (sonnet) | Clear pass criteria | server, UI | `e2e/` | T3, T4 |
| T7 Independent review | 2 × `reviewer` (opus) | The author does not see their own errors | code, contract | ranked defects | T4, T5, T6 |
| T8 Corrections | the author of each part | The author has the context | confirmed defects | fixes and regression tests | T7 |
| T9 README and CI | `general-purpose` (haiku) | Simple text work | finished code | `README.md`, CI file | T5, T6 |
| T10 Final check | coordinator | A report is a claim, not a result | all | results of all checks | T8, T9 |

## Result

All tasks are complete (27 December 2026). The reviews found 46 defects in the engine, the server, the interface and the desktop
application, and all are corrected. The window always starts its own server (a decision from the review): many processes can use one memory.

Not proven yet: Windows and macOS, the CI file on GitHub, and a server behind a proxy with HTTPS.
