# Changelog

The text below a version goes into its release on GitHub. New changes go on top, below `## <version> - <date>`.

## 0.4.0 - 2026-12-29

The interface: its size, large screens, many workspaces, and the start.

- **The size of the interface.** `Ctrl +`, `Ctrl -` and `Ctrl 0`, or Ctrl and the wheel, change it in the desktop app, from 80% to 200%.
  It is also in Settings → Look. The default is automatic: 125% on a 2K screen and 175% on a 4K screen, if the system does not
  enlarge the applications itself. A browser keeps its own zoom.
- **Large screens.** The views use the space of 2K and 4K screens, and the first window is larger there.
- **A smallest window** of 960 x 600. All views are tested at this size, and the interface never grows more than the window permits.
- **Home.** The activity takes the height that is left, with whole rows, and does not make the page long. "Show older" opens more.
  In a small window the page scrolls, but no longer because of the activity.
- **Workspaces have a view of their own** (`g w`, or the button in the rail), with search, sorting and the facts of each one.
- **A banner while the app starts.** The window comes when it has something to show.

## 0.3.0 - 2026-12-28

The faults that a full test of 0.2.0 found. The memory file is changed to the new version at the first start. 0.2.0 cannot open
it after that, so make a copy first if you want to go back. Close all programs of 0.2.0 before the first start, also the
`monumentum mcp` of your agents: an old program that stays open cannot save.

- **The warning of a page stays until its text changes.** An agent that only cites the correction, only removes the wrong source,
  moves the old text to a new address or brings it back now gets an error. If the page was written after the correction, a change that
  only cites it waits for a person. If a page is still marked after a change, the answer says why and how to end it.
- **The warning also stays when the corrected entry is deleted.** The correction keeps the id of the entry. `monumentum delete`
  and the dialog of the app list the corrections that stay.
- **More passwords are removed:** "usuario admin y contraseña …", "entra con admin/…", `curl -u`, `mysql -p` and `sshpass -p`.
  A password of normal words in a sentence is still not found.
- **A search does not get slower when other workspaces grow.** Each workspace has its own word lists in the index.
- **Failed attempts live longer:** 60 days without use, not 14. This also applies to the entries that are already there.
- **Shorter search results for agents:** the factors of a score only show with `explain: true`.

## 0.2.0 - 2026-12-28

The faults that a full test of 0.1.0 found. The memory file is changed to the new version at the first start. 0.1.0 cannot open
it after that, so make a copy first if you want to go back. Close all programs of 0.1.0 before the first start, also the
`monumentum mcp` of your agents: an old program that stays open can show errors and miss data.

- **A verified page is safe.** A change by an agent to a page that a person verified now waits for a person.
- **A correction reaches the pages.** A page that cites a corrected entry is outdated: a lower score, a warning with the correction
  when an agent reads it, and a finding in Health. In a search, the correction comes before what it corrects.
- **Agents see the decisions.** `memory_open` shows the changes that wait and those that a person rejected, with the comment.
- **Delete.** A person can delete an entry, a page or a workspace for ever, in the app, with the API or with `monumentum delete`.
  The text also goes from the old revisions and the changes.
- **A mistyped workspace is visible.** `memory_open` names the workspaces with a name like the new one.
- **Passwords in sentences** are removed, in English, Spanish and some other languages: "la contraseña es …".
- **Saves are faster:** about 2 ms, not 33 ms, in a workspace of 6000 entries. The search for similar entries stays in its workspace.
- **Many writers at the same time** wait in a fair way. If the memory stays locked, the error is `busy`, with a hint to try again.
- **A long compile queue** has subjects: `brief` gives ids and titles by subject, `subject` gives one of them, and one `skip`
  takes many entries.
- **Nothing is silent:** a `request_key` or a `memory_close` that is used again with a different text, evidence that does not
  count, and a `limit` or `budget` that is too large all give a note. An unknown type in a search is an error.
- **Also:** `memory_read` reads an old text with `id@revision`, `part_of` links cannot make a circle, and `similar` warns less.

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
