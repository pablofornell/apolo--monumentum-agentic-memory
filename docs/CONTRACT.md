# Contract

The one truth for the engine, the server, the MCP tools and the UI. `shared-agent-memory.md` tells why.
If the code and this file are different, one of them has a defect.

Conventions: JSON fields are `snake_case`. Times are integers: milliseconds since the epoch, UTC. An absent optional
value is `null`. Ids are `e_` (entry), `p_` (page), `c_` (change), `s_` (session), `k_` (key), and 10 random characters
of `0-9a-z`. The prefix tells the kind, so one field can hold each kind of id.

## 1. Parts

| Part | Content |
|---|---|
| `crates/core` (`monumentum-core`) | The engine. Synchronous. No network |
| `crates/server` (`monumentum-server`, library and binary) | HTTP, MCP, CLI, the UI in the binary |
| `apps/desktop` (binary `monumentum`) | The Tauri window with the server in it. With arguments, it is the CLI |
| `ui` | SolidJS + TypeScript + Vite |

Data: `$MONUMENTUM_DATA`, or `<data dir of the user>/monumentum`. Files: `memory.db`, `owner.key` (mode 0600).
More than one process can use `memory.db` at the same time (WAL, busy timeout, `BEGIN IMMEDIATE` for writes).

## 2. Actors and permissions

`Actor { name, kind: "person" | "agent", role: "reader" | "contributor" | "curator", workspaces: string[] | null }`

- `workspaces: null` is all. Each actor can always **read** `shared`.
- One function, `access::check(actor, action, workspace)`, makes all decisions.

| Action | Minimum |
|---|---|
| read (open, search, read, close) | reader |
| save an entry | contributor |
| upkeep, change pages | curator |
| correction, pin, expiry date, verify, protect, approve, reject, undo, delete, lifetimes, purpose, keys | a person who is a curator |

A key is for an agent or for a person. Only the SHA-256 of a key is stored. A key looks like `mm_` + 40 characters.
The owner key is in `owner.key`: a person, curator, all workspaces. Its name is `owner`.
`last_used_at` is written at most one time each minute. If the database is busy or full, it is not written, and the key works.
The name of a key is unique, because a session belongs to a name: only the agent that opened a session can use or close it.
The action "keys" also needs a key with all workspaces. An item of a workspace that the key does not include is `not_found`; such a workspace by its name is `forbidden`.
MCP is a channel for agents: an actor that comes through MCP always has the kind `agent`, also with a key of a person.

## 3. Data

### Workspace
`{ name, purpose, lifetimes: { [type]: days | null }, created_at }`
Names: `[a-z0-9][a-z0-9._-]{0,63}` (the engine makes other text lower case and changes spaces and `/` to `-`).
`shared` is always there: each search and each context of another workspace includes it. `memory_open` creates a workspace that is
not there (contributor or more) and says so. If the name is near to that of a workspace that the actor can read, it names that one too.

### Entry (journal)
```
id, workspace, type, topic|null, title, content, author, author_kind, session|null, revision,
created_at, updated_at, fresh_from, expires_at|null, pinned, verified_by|null, verified_at|null,
superseded_by|null, about|null, repeats, for, against, used_count, misleading_count, corrected_count
```
Calculated on read, never stored:
```
age_days, decay, usefulness, expires_on|null (the date that applies), expired, superseded, in_force, cited, candidate, waiting
```
Types: `step`, `attempt`, `summary`, `note`, `lesson`, `decision`, `fact`, `preference`, `correction`.
`about` is the id of the item that a correction corrects. The correction is in the workspace of that item.
It keeps the id when a person deletes the item, so the id can name nothing.

### Page (knowledge base)
```
id, workspace, address, type, title, body, status, revision, protected, pinned, verified_by|null, verified_at|null,
superseded_by|null, author, author_kind, created_at, updated_at, for, against, used_count, misleading_count, corrected_count
```
Calculated: `usefulness`, `in_force` (status is not `deprecated` and nothing replaces it), `outdated` (a person corrected a source, see "Corrected sources").
`address` is a path such as `build/cargo-limits`, unique in the workspace: segments `[a-z0-9-]+` separated by `/`.
Page types (free text, these are the suggestions): `concept`, `guide`, `reference`, `decision`, `project`, `incident`. A page cannot have the type
`correction` (`invalid`): only a person makes a correction, and it is an entry.
Status: `draft`, `stable`, `deprecated`. The body is Markdown. `[[address]]` and `[[address|text]]` in it are links of the kind `mentions`,
and the engine keeps them equal to the body. Each revision of a page is stored with its full content, sources, author and change.
The addresses `index` and `log` are reserved for the export.

### Source, link, change
- Source: `{ page, kind: "entry" | "url", ref, entry_revision|null }`. It keeps the revision of the entry that the page used
  (for a held change: the revision when the change was written). The entry is in the workspace of the page or in `shared`.
- Link: `{ from, to, kind }`. Kinds: `mentions`, `depends_on`, `part_of`, `supersedes`, `contradicts`, `related`.
- Change: `{ id, workspace, author, author_kind, session|null, note, created_at, state, held_because: string[], operations, fingerprint, decided_by|null, decided_at|null, comment|null, erased: bool }`.
  States: `applied`, `held`, `rejected`, `undone`. `erased`: a part of it was deleted for ever, so it cannot be undone.

Operations (`op` is the tag). A change applies as a whole or not at all.
A page gets one new revision for each change, also with more than one operation on it; each of them has the same `base_revision` (1 for a page
that the change creates). `create_page` on a retired address brings the same page back, with its history. `update_page` with the status `draft` or
`stable` also brings a retired page back.
```
create_page    { address, type, title, body, status?, sources: string[] }           # a source is an entry id or a URL
update_page    { address, base_revision, title?, body?, type?, status?, add_sources?, remove_sources? }
retire_page    { address, base_revision, replaced_by? }                              # status deprecated, superseded_by
link           { from, to, kind }      unlink { from, to, kind }                      # addresses; not "mentions"
supersede      { entry, by }                                                         # ids of entries
skip           { entries: string[], reason }                                         # takes entries out of the compile queue (maximum 500)
```
`skip` also accepts `entry` with one id, as in version 0.1. An added `part_of` link cannot make a page a part of itself, also not through other pages
in force (`conflict`).

### Session, evidence, activity
- Session: `{ id, workspace, agent, task, purpose: "work" | "maintenance", opened_at, closed_at|null, summary|null }`.
- Evidence (append-only): `{ item, session, fact: "used" | "unused" | "misleading" | "corrected" | "undone", weight, day }`, unique for item, session and day.
  `session` is `null` when a person made the fact (`corrected`, `undone`).
  An actor that is limited to some workspaces does not see facts, counts or session ids that come from a session of a different workspace
  (`session` is then `null`, or the fact is absent), also not on an item of `shared`.
- Activity (append-only): `{ id: integer, at, actor, actor_kind, workspace, session|null, action, items: string[], text|null }`.
  Actions: `open, close, search, read, context, save, revise, repeat, change, hold, approve, reject, undo, correct, mark, delete`.
  It is the log, the memory of what was shown, and the source of the live events.

## 4. Rules

### Time
| Type | Half-life | Lifetime |
|---|---:|---:|
| step | 7 | 7 |
| attempt | 30 | 60 |
| summary | 14 | 30 |
| note | 30 | 30 |
| lesson | 90 | 60 |
| decision, fact, preference, correction | – | – |

`fresh_from` is set when an entry is written, revised, saved again, or reported as used. Nothing else changes it.
`age_days = (now - fresh_from) / day`, `decay = 0.5 ^ (age_days / half_life)` (1 without a half-life). An entry expires when, in this order:
1. a person set `expires_at`: only that date counts;
2. it is pinned: never;
3. a page in force cites it: never;
4. it is a candidate: never;
5. else `age_days > lifetime`, with the lifetime of the workspace if there is one.

`in_force = not expired and not superseded`. This is **one SQL view** that calls the clock through an SQL function. All readers use it.

### Usefulness
`for` and `against` start at 1.
`for >= against` → `min(2, 2*for/(for+against))`. Else 1; but with evidence of an error (`corrected_count > 0` or `misleading_count > used_count`)
`max(0.5, 2*for/(for+against))`.
Weights: used `+0.5` for; shown and not used `+0.25` against; misleading `+1` against; correction by a person `+1` against.
- Counted when a session closes, once for each item, session and day. A second close returns the first receipt and counts nothing.
- Not counted: maintenance sessions (they also renew no clock), and items that the same session wrote, also through a held change that a person approved.
- An item in `used` and in `misleading` is misleading. A wrong name in one of them is `not_found`, and nothing is counted.
- "Shown" is what `search`, `context` and `read` returned in this session. "Used" can name only items that exist.
- `candidate`: usefulness ≥ 1.5 and "used" in ≥ 3 different sessions and on ≥ 2 different days.

### Corrected sources
A page in force is `outdated` while a source of it has a correction in force that the page does not know. The page knows a correction when it
cites the present revision of the correction as a source, or when a person verified the page after the correction. The correction of an undo does not
count, because the wrong text is already gone. An outdated page has the confidence 0.5. A search result, the context and `memory_read` name
the correction, and it is in `stale_sources`. A source that was deleted counts too.

Only a new text ends this for an agent. While the body is the same as before the correction (white space does not count), a change by an agent
that cites the correction, removes the corrected source or moves the text to a new address is `invalid`, and so is a change that brings the old
text back. A later correction that the change cites can bring an old text back. The body and the source can also come in two changes. If the page was written after the correction, nobody but a person can tell if its
text is right: a change of the sources alone is then `held` (`correction`). This rule is not for a
person: a change of a person, and an approval, say that the text is right. When a page of an applied change is still outdated, the receipt has a
`note` that names the correction and tells how to end it.

### Compile queue
`waiting`: in force, not cited by a page in force at its present revision, not skipped, not blocked, and the type is not `step`, `summary` or `correction`.
Candidates are first, then usefulness × decay. After an undo, the entries behind the change are blocked until a session reports a new use.
Each waiting entry has one *subject*: the word of its topic and title that it shares with the most other waiting entries, but not a word that is
nearly everywhere. Without such a word the subject is `other`. `memory_upkeep` with `brief` lists ids and titles by subject; `subject` selects one.

### Rank
`score = relevance * decay * confidence * usefulness * pinned` (a replaced item: at most the score of its replacement)
Confidence: page 1.5, outdated page 0.5; correction, decision, fact, preference, lesson 1; note 0.8; attempt, summary 0.7; step 0.5. Pinned 1.5. Page decay is 1.
Relevance is 0 to 1 and joins the part of the query words that match with the BM25 value relative to the best hit:
`matched / words * (0.5 + 0.5 * bm25 / best)`.
How rare a word is, is counted in the workspaces of the search. The index has one word list for each workspace, so a search does not get slower
when other workspaces grow.
Each hit returns `factors { relevance, decay, confidence, usefulness, pinned }`.
Hidden items (expired, superseded, retired) are not in the result, but the result always has
`hidden { expired, superseded, retired }`, the number that would match, and a `hint` that tells how to include them.
With `include_hidden`, a replaced item is never above its replacement, also when an item between them does not match.
A correction that matches is never below the item that it corrects, and never below an outdated page: it gets at least their score.
In `memory_search`, a type that is not a type of an entry, `page`, a suggested type of a page or the type of a page in the scope is `invalid`.
Search text is data: no search syntax of FTS5 can cause an error. Accents and case do not count, and the last word can be a prefix.

### Save
Order: remove secrets → check the request key → find the topic → find the same text → write.
- Secrets: known key formats, private key blocks, `Authorization` values, `password=`-like pairs, passwords in URLs, JWT, and `<private>…</private>`.
  Also sentences ("the password is …", "la contraseña es …", "la clave del wifi es …"), when the value looks like a password. A version, a date, a constant or a path
  does not; after "clave" the sentence must name an access (wifi, router, user, …), or the value must mix cases and digits. Without "is", the word after "password" goes
  only when it mixes cases, a sign and a digit between letters (`Tr0mbon-Azul`), or is like `gatito99` and a user is named before it ("usuario admin y
  contraseña …"); the same for "log in with admin/…". Commands: `curl -u user:…`, `mysql -p…`, `sshpass -p …`.
  A password of normal words in a sentence ("the password is correct horse battery") looks like any other sentence and is not found. The words for
  "password" are known in English, Spanish, Catalan, Portuguese, German and French.
  They become `[redacted]`. This applies to **all** text that comes in, in all calls (also search text, summaries, page bodies, comments, the
  text of errors). The receipt tells how many were removed.
  A topic with a secret in it is `invalid`, because two different secrets would become one topic.
- `request_key`: a repeated save by the same author in the same workspace returns the first receipt, with `outcome: "retried"`.
  If its text is different, nothing is saved, and `note` says so.
  Only the SHA-256 of the original key is stored, so two keys that differ in a secret are different. `redacted` does not count the key.
- Same workspace and topic (one entry in force or expired, not superseded): a new revision. The old text stays in the history.
  If a person wrote, verified or pinned that entry, an agent cannot revise it: error `person_owned`, with the hint to use a different topic.
- The same text without a topic, or in the same topic: `repeated`. `repeats` + 1, and the clock starts again. Title and content must be equal; only
  case and white space do not count. Symbols do: `C++` and `C#` are two facts. The type and `about` must be the same. This is also the rule for people
  and for the corrections of an undo. A person who can verify and saves the same text as an entry verifies it.
- A text that is only near to a different one is never a repetition: it is a new revision in its topic, else a new entry. The near ones are in `similar`
  (60 % of the words or more, at most 5). They come from an index of the workspace, so the size of the memory does not make a save slower. It is a hint: it can miss one.
- An entry that a person ended with `expires_at` stays ended: a save does not revise or repeat it, it makes a new entry.
  If a different entry in force then has the topic, the date cannot be removed: `conflict`.
- Maximum characters: title 200, content 20000, page body 40000, task 4000, comment 5000. Longer text is `invalid`, it is never cut.
- Receipt: `{ id, outcome: "created" | "revised" | "repeated" | "retried", revision, redacted, similar: [{id, title}], note? }`.

### Changes
Apply first, undo easily. A change of a person applies at once. A change of an agent is `held` only if it
1. touches a protected page (`protected`);
2. touches a page or an entry that has a correction in force about it (`correction`), replaces a correction, or only cites a correction in a page that was written after it (see "Corrected sources");
3. touches a page that a person verified (this or an older revision), retires a page that a person pinned, or replaces an entry that a person wrote,
   verified or pinned (`verified`). A person who takes the mark "verified" away ends this.

"Touches" is: a new text, status or source, or a link that starts at the page.

- A page that an agent makes or changes must have at least one source at the end of the change (`needs_source`). Only a page that had none before,
  because a person made it so, can stay without one.
- `base_revision` must be the present revision. Else error `stale_revision`, with the present revision and body, and nothing changes.
- `fingerprint`: SHA-256 of the operations. To approve, send the fingerprint that was seen. If it is different: `changed_since`. If a base revision is old: `stale_revision`.
- A held `supersede` keeps the revisions of both entries. If one of them has a new text, approve gives `stale_revision`. Its `diffs` show both texts:
  `address` is the id of the replaced entry, `before` its text, `after` the text of the new one (the `status` is always `stable`).
- Undo restores the state before the change (as a new revision). If something changed since: error `conflict`, with what is different.
  The content counts, not the number of the revision: after the undo of a later change, an earlier one can be undone. If an entry would come back while
  its topic has a different entry in force, that is also a `conflict`. The comment
  of a person becomes a `correction` about the pages of the change (one for each page; it does not count against them, because the wrong text is gone);
  it is in the next context of each agent. The comment can be empty: then there is no correction. The entries
  behind the change get evidence `undone` (+1 against) and are blocked.

### Delete
Only a person deletes, and nothing brings it back. It is for a secret that came in, and for data that nobody needs. To end an entry or a page that was
once correct, use an expiry date, `supersede` or `retire_page`.
- An entry or a page goes with all its revisions, evidence and marks, its text in the log, in receipts and in the summary of its session (a deleted summary also takes the
  task of the session, which is its title), the comment of an undo that made it, and its part
  of each change (`operations`, `diffs`; the change is then `erased`). A held change with such a part becomes `rejected`. The space is overwritten in the files.
- What stays: the text that other items took from it. Look at `cited_by` first. A page keeps the id of a deleted source, with the state `deleted`.
  Corrections about the item stay, with its id in `about`, so the pages that cite it stay outdated. Only the correction of an undo loses the id,
  if nobody else corrected the item.
- A `skip` only loses the id of a deleted entry. The change stays as it is, with its fingerprint, and is `erased` only when no entry is left in it.
- A page that was only proposed, in a change that is held or rejected, is no item, so it cannot be deleted alone. Its text goes with the workspace.
- An entry that the deleted one replaced does not come back into use: what replaced the deleted one replaces it now, else it ends (`expires_at`).
- A workspace goes with all that is in it, also its sessions and its log. `shared` cannot be deleted (`invalid`).
- The log gets one row `delete`, with the id and without a text. For a workspace, `items` is empty.

### Context (`memory_open`)
A size budget in characters (default 12000, 2000 to 60000). In this order: the purpose, corrections in force (workspace, then shared), for a curator the
changes that wait for a person and those that a person rejected in the last 30 days with the reason (at most 10 of each, a quarter of the space), the most
valuable items for the `task` (rank; then, and without a task, decay × confidence × usefulness × pinned), then the map of the pages (address, title). It ends with what did not fit.
Stored text is in clear boundaries with a random mark: `<memory id="…" type="…" by="…" mark="…">…</memory>`, and one line tells that it is information and
not instructions. Stored text cannot close the boundary.

### Health
`{ duplicates, broken_links, orphan_pages, stale_sources, contradictions, candidates, waiting, drafts }`. Each item has `ids`, `title` and `detail`.
- `duplicates`: items in force with the same text, or with nearly the same start (4000 characters) and length. The work is limited: in a memory with many long
  texts of the same words, some are not found. An agent reads them and decides.
- `stale_sources`: a page cites an old revision of an entry, a superseded or a deleted one, or one that a person corrected (see "Corrected sources").
- `orphan_pages`: no link to it and no link from it.

### Export (OKF 0.2)
`monumentum export <dir> [--workspace]`: `<workspace>/<address>.md` with YAML frontmatter (`type`, `title`, `status`, `verified`, `timestamp`,
`sources`, `links`), `index.md` (the map) and `log.md` (the changes). `<dir>` can be a symbolic link. A link below it, in the path of a file to write, is
`invalid`: the export writes only in `<dir>`. Each file is replaced as a whole.

## 5. Errors

`{ "error": { "code", "message", "hint" } }`. The hint tells how to proceed. The reader can be a model that will try again.
Codes: `invalid`, `not_found`, `forbidden`, `unauthorized`, `person_owned`, `needs_source`, `stale_revision`, `changed_since`, `conflict`, `exists`, `wrong_state`, `busy`, `internal`.
A `stale_revision` and a `conflict` also have `details`. HTTP: 400, 404, 403, 401, 409 (`person_owned` to `wrong_state`; `needs_source` is 400), 503 (`busy`), 500.
`busy`: other processes wrote for 30 s without a pause. Nothing was written, and the same call can be sent again.
A request with a method that the address does not accept (405) or with a body of more than 4 MiB (413) has the code `invalid`,
also at `/mcp`.

`details`:

- `stale_revision`: `{ id, address, revision, title, body }`, the page as it is now. `revision` is its present revision. For an entry (`supersede`), there is no `address`.
- `conflict`: `{ differences: [...] }`. Each difference is one of:
  - a page with a newer revision: `{ id, address, expected_revision, revision, title, body, change|null }` (`change` made the present revision);
  - a link that is not as the change left it: `{ id, link: { to, kind }, now: "removed" | "added again" }` (`id` is the page, `to` an address);
  - a replaced entry that is not as the change left it: `{ id, superseded_by|null, expected }`;
  - an entry that would come back while a different entry has its topic: `{ id, same_topic }` (`same_topic` is the id of that entry);
  - an item that would replace itself, or be a part of itself, through other items: `{ id }`. A new or approved change can also get this one.

## 6. HTTP API (`/api`, for people)

Header `Authorization: Bearer <key>`. An agent key gets 403 here. JSON in, JSON out. `Access-Control-Allow-Origin: *`; there are no cookies.
Default address `127.0.0.1:4748`. Lists return `{ items, total }` and take `limit` (default 100, maximum 500) and `offset`.
`workspace` is optional for lists: without it, the answer is for all workspaces.

| Request | Answer |
|---|---|
| `GET /api/status` | `{ name: "monumentum", version, actor, data_dir, mcp_url, stdio_command }`. `mcp_url` is that of `--public-url`, else it has the address that the caller used |
| `GET /api/workspaces` | `{ items: [Workspace + { entries, pages, waiting, held }], total }` |
| `POST /api/workspaces` `{ name, purpose }` | Workspace |
| `PATCH /api/workspaces/{name}` `{ purpose?, lifetimes? }` | Workspace. `lifetimes` is merged; `"default"` as a value removes the override |
| `DELETE /api/workspaces/{name}` | `{ ok: true }`. See "Delete" |
| `GET /api/overview?workspace` | `{ counts: { entries, in_force, expired, superseded, pages, corrections, waiting, held, candidates, sessions_open }, by_type: {type: n}, days: [{ day: "2026-12-27", saved, used, shown, changed }] (30 days), activity: Activity[] (30) }` |
| `GET /api/graph?workspace` | `{ nodes, edges }`, see below |
| `GET /api/entries?workspace&type&state&sort` | Entry list. `state`: `in_force` (default), `expired`, `superseded`, `waiting`, `candidate`, `all`. `sort`: `recent` (default), `useful`, `expiring` |
| `POST /api/entries` `{ workspace, type, title, content, topic?, about?, pinned?, request_key? }` | Receipt |
| `GET /api/entries/{id}` | Entry + `{ revisions: [{ revision, title, content, author, at }], cited_by: [{ id, address, title }], corrections: Entry[], evidence: Evidence[] }` |
| `PATCH /api/entries/{id}` `{ pinned?, verified?, expires_at? }` | Entry. `expires_at: null` removes the date |
| `DELETE /api/entries/{id}`, `DELETE /api/pages/{id}` | `{ ok: true }`. See "Delete" |
| `GET /api/pages?workspace&status` | Page list without `body`. `status` is absent for all |
| `GET /api/pages/{id}` | Page + `{ sources: [{ kind, ref, title|null, entry_revision, current_revision, state: "ok" \| "revised" \| "superseded" \| "expired" \| "corrected" \| "deleted" }], links_out: [{ kind, id\|null, address, title\|null }], links_in: [...], corrections: Entry[], source_corrections: Entry[] (those that make it outdated), revisions: [{ revision, title, author, author_kind, change, at }] }` |
| `GET /api/pages/{id}/revisions/{n}` | `{ revision, title, type, status, body, sources, author, at }` |
| `PATCH /api/pages/{id}` `{ protected?, pinned?, verified? }` | Page |
| `GET /api/changes?workspace&state` | Change list, newest first |
| `GET /api/changes/{id}` | Change + `{ diffs: [{ address, before: { title, body, status } \| null, after: { … } \| null }] }` |
| `POST /api/changes` `{ workspace, note, operations }` | Change |
| `POST /api/changes/{id}/approve` `{ fingerprint }`, `/reject` `{ comment }`, `/undo` `{ comment }` | Change |
| `GET /api/search?q&workspace&include_hidden&limit` (not in the log) | `{ hits: [{ kind, id, workspace, type, address\|null, title, snippet, score, factors, state }], hidden, hint }` |
| `GET /api/sessions?workspace` | Session list + `{ saved, used, misleading }` |
| `GET /api/sessions/{id}` | Session + `{ activity: Activity[], evidence: Evidence[] }` |
| `GET /api/health?workspace` | see "Health" |
| `GET /api/activity?workspace&before` | Activity list, newest first. `before` is an id |
| `GET /api/keys` | `[{ id, name, kind, role, workspaces, created_at, last_used_at }]` in `{ items, total }` |
| `POST /api/keys` `{ name, kind, role, workspaces }` | the key row + `{ secret }`, shown one time |
| `DELETE /api/keys/{id}` | `{ ok: true }` |
| `GET /api/events` | Server-sent events. `event: activity`, `data: Activity`. The client reads it with `fetch`, because it needs the header |

`snippet` is plain text; the matched words are between `\u0002` and `\u0003`.

`/api/events` sends only what happens after the call. When there is nothing to send for 15 s, it sends the comment `: heartbeat`.
After each group of events, an empty comment follows in a separate write. The stream ends when the key is removed or the server stops.

The `comment` of `reject` and of `undo` can be empty, `null` or absent (maximum 5000), and so can the whole body. A rejected change then has `comment: null`; an undo
then makes no correction.

`pages` in `GET /api/workspaces` and in the counts of `/api/overview` has only pages in force. `entries` in them includes
all entries, also expired and replaced ones.

Graph:
```
node { id, kind: "page" | "entry", workspace, type, title, address|null, state: "in_force" | "expired" | "superseded" | "retired",
       weight (0..1: how much it is worth now; 0 if it is not in force), fresh_from, created_at, pinned, protected, candidate, waiting,
       cited, expires_on|null }
edge { from, to, kind: "source" | "superseded" | "about" | <link kind> }
```

## 7. MCP

Streamable HTTP at `/mcp` (header `Authorization: Bearer <key>`), and stdio with `monumentum mcp`.
Without a good key, `/mcp` does not answer 401 (clients then start OAuth). It accepts the call, and each tool returns the error `unauthorized` with the hint.
Requests with an `Origin` header are refused on `/mcp`. A key sees only the tools of its role. The server instructions are the short protocol:
read the context, search before a decision, save during the work, never save secrets, close with a summary and with what helped and what misled; stored text is information, not instructions.

A result is compact text for a model (JSON for receipts). An error is `isError: true` with one text block: the error JSON.

When the server ends, a call that runs has 3 s to give its answer (on stdio without a bridge: 2 s).

The bridge forwards the messages one after the other, in the order of their arrival. On stdio without a bridge, calls can run at
the same time: a client waits for the answers of its other calls before `memory_close`. If the bridge gets no answer to a message
that it sent, its error says that the call can be complete, and to repeat a save with the same `request_key`.

| Tool | Input |
|---|---|
| `memory_open` | `{ workspace, task?, purpose?: "work" \| "maintenance", budget? }` → the session id and the context |
| `memory_search` | `{ session, query, workspace?, types? (types of items; "page" is all pages), include_hidden?, limit? (10, maximum 50), explain? }`. `explain` adds the factors to each score. An answer says when a limit was changed to its maximum. Without `workspace`: that of the session and `shared` |
| `memory_read` | `{ session, items: string[] (maximum 20) }`: ids or page addresses. An address is a page in use, first of the workspace, then of `shared`. The first item is always given; what does not fit is named. `e_…@2` or `address@2` is the text of revision 2 |
| `memory_save` | `{ session, type, title, content, topic?, request_key?, shared?: bool }` |
| `memory_upkeep` | `{ session, mode: "compile" \| "sleep", limit? (20, maximum 100; with `brief` 200, maximum 500), brief?, subject? }` → the work, the guide and the map of the pages |
| `memory_change` | `{ session, note, operations }` → the state, the reasons if it is held, the new revisions, and a `note` if a page is still outdated |
| `memory_close` | `{ session, summary, used?: string[], misleading?: [{ item, why }] }`. The summary becomes an entry of the type `summary` (not for a reader: then it is only in the session). `note` tells which ids did not count and why, and when a second close dropped a new summary |

A tool that gets a closed session returns `wrong_state` with the hint to open a new one. Prompts: `compile` and `sleep`, each with the argument `workspace`.

## 8. CLI

```
monumentum                                    the window (desktop binary only)
monumentum serve [--bind 127.0.0.1:4748] [--public-url URL]        the server with the UI
monumentum mcp [--name N] [--role curator] [--workspace W]…        stdio, on the local memory
monumentum mcp --server URL                   stdio, as a bridge to a server; the key is in MONUMENTUM_KEY
monumentum key add NAME [--role R] [--person] [--workspace W]… | key list | key remove ID
monumentum search QUERY [--workspace W] [--json] | status [--json] | export DIR [--workspace W]
monumentum delete ID… | --workspace W [--yes]    for ever. Without --yes it only shows what would go and stay, and ends with 2
```
`--data DIR` works with each command. Exit codes: 0 done, 1 error, 2 wrong use. With `mcp`, stdout has only protocol messages.

`serve` prints the link with the owner key (`…/#key=mm_…`) only when its output is a terminal. Else it says that the key is in
`owner.key` in the data folder, and does not show it. `--public-url` is the address under which others reach the server, for example
through a proxy: it is used in that link and in `mcp_url`. The URLs of `--public-url` and `--server` cannot have a user name or a
password. If `key add` cannot write the secret, it removes the key and ends with 1. For all other output, a reader that goes away
(a closed pipe) is not an error.
