// Invented projects with believable text. Only for development and screenshots.
import type { EntryType } from "../types";

export const WORKSPACES = [
  { name: "atlas-api", purpose: "The public REST API of Atlas: Rust, Axum and PostgreSQL. Correct first, then fast.", lifetimes: { note: 45 } },
  { name: "harbor-infra", purpose: "Servers, DNS, backups and deploys. A person approves each change on production.", lifetimes: {} },
  { name: "lumen-web", purpose: "The web app of Lumen: SolidJS, charts, and an offline mode.", lifetimes: { step: 3 } },
  { name: "shared", purpose: "Preferences and rules for all projects.", lifetimes: {} },
];

export interface MockPage {
  ws: string;
  address: string;
  type: string;
  title: string;
  status?: "draft" | "deprecated";
  protected?: boolean;
  verified?: boolean;
  pinned?: boolean;
  age: number;
  body: string;
}
export const PAGES: MockPage[] = [
  {
    ws: "atlas-api", address: "database/connection-pool", type: "guide", title: "Size of the connection pool", protected: true, verified: true, age: 3,
    body: `The API uses one \`PgPool\` for each process. The size is a decision, not a guess.

## The rule

Use \`(cores × 2) + 1\` connections for each replica, and keep the sum below 80% of \`max_connections\`. With 4 replicas on 8 cores, that is 17 connections each and 68 in total.

| Setting | Value | Reason |
|---|---:|---|
| \`max_connections\` (pool) | 17 | Two for each core, and one for the health check |
| \`acquire_timeout\` | 3 s | A slow answer is better than a queue that grows |
| \`idle_timeout\` | 10 min | The proxy closes idle connections after 15 min |

## What went wrong before

A pool of 100 made the database slower: it changed between connections and did less work. The p99 went from 40 ms to 900 ms. See [[incidents/pool-exhaustion]].

> [!note]
> The migrations use their own connection. They do not count here, see [[database/migrations]].

## How to check it

\`\`\`sql
select state, count(*)
from pg_stat_activity
where datname = 'atlas'
group by state;
\`\`\`

If \`idle in transaction\` is above 2 for more than a minute, a handler holds a transaction during a network call. The rule is in [[database/transactions|short transactions]].

- [x] The limit is in the configuration of each environment
- [x] An alert fires at 80%
- [ ] The dashboard shows the time to get a connection
`,
  },
  {
    ws: "atlas-api", address: "database/migrations", type: "guide", title: "Migrations without downtime", verified: true, age: 11,
    body: `Each migration must operate with the old and the new version of the code at the same time.

## Steps

1. **Expand.** Add the column as nullable. Never add a \`NOT NULL\` column with a default to a table of more than 1 M rows in one step.
2. **Write both.** Deploy code that writes the old and the new column.
3. **Fill.** Fill the old rows in groups of 5000, with a pause of 50 ms.
4. **Contract.** Remove the old column one release later.

## Locks

Set \`lock_timeout = '2s'\` at the start of each migration. If it fails, run it again: a migration that waits for a lock also stops all readers behind it. Read [[database/transactions]] first.
`,
  },
  {
    ws: "atlas-api", address: "database/transactions", type: "concept", title: "Short transactions", age: 19,
    body: `A transaction holds a connection of the pool ([[database/connection-pool]]). So it must be short.

- No network call in a transaction. Read first, then call, then open the transaction.
- One transaction for each request, at the end.
- \`SERIALIZABLE\` only for the ledger. Other parts use \`READ COMMITTED\` and a version column.
`,
  },
  { ws: "atlas-api", address: "http/errors", type: "reference", title: "Format of the errors", verified: true, age: 26, body: "All errors are JSON with `code`, `message` and `hint`.\n\n## Codes\n\n| Code | HTTP | Meaning |\n|---|---:|---|\n| `invalid` | 400 | The request is wrong. The hint names the field |\n| `conflict` | 409 | Something changed. Read it again |\n| `limited` | 429 | Too many requests, see [[http/rate-limits]] |\n\nA client must use the code. The message is for people and can change.\n" },
  { ws: "atlas-api", address: "http/rate-limits", type: "reference", title: "Rate limits", age: 8, body: "Each key has a bucket of 600 requests, and it fills with 10 for each second.\n\nThe answer always has `RateLimit-Remaining` and `RateLimit-Reset`. A client that gets `429` waits for the time in `Retry-After`, plus some chance.\n\nThe counters are in memory for each replica, so the real limit is about 4 times larger. This is accepted: see [[decisions/no-redis]].\n" },
  { ws: "atlas-api", address: "http/pagination", type: "guide", title: "Pages of a list use a cursor", age: 33, body: "All lists use a cursor, not an offset. An offset of 100,000 reads 100,000 rows.\n\nThe cursor is the last sort key and the id, in base64. A client must not read it. Errors follow [[http/errors]].\n" },
  { ws: "atlas-api", address: "decisions/no-redis", type: "decision", title: "No Redis until we need it", verified: true, pinned: true, age: 40, body: "**Decision:** the API has no Redis. Limits and caches are in memory.\n\n**Why:** one more service to operate costs more than exact limits are worth. The load is below 400 requests for each second.\n\n**When to look again:** more than 8 replicas, or a customer that needs exact limits ([[http/rate-limits]]).\n" },
  { ws: "atlas-api", address: "incidents/pool-exhaustion", type: "incident", title: "2 December: no free connections", age: 24, body: "For 14 minutes, 30% of the requests failed with `PoolTimedOut`.\n\n**Cause:** the export handler called the storage service inside a transaction. The storage was slow, and all connections waited.\n\n**Correction:** the call is now before the transaction ([[database/transactions]]). The limit of [[database/connection-pool]] was also set.\n\nThe runbook is in [[ops/on-call]].\n" },
  { ws: "atlas-api", address: "build/ci", type: "guide", title: "CI in less than six minutes", age: 5, body: "The slow part was the linker, not the compiler. `mold` made the link step go from 48 s to 6 s.\n\n1. `cargo nextest run` with 3 parts\n2. `sccache` with the bucket of the runner\n3. The database starts one time, and each test gets its own schema ([[database/migrations]])\n" },
  { ws: "atlas-api", address: "auth/keys", type: "reference", title: "API keys", protected: true, age: 15, body: "Only the SHA-256 of a key is stored. The prefix `ak_` lets scanners find a key that leaked.\n\nA key has a role and a list of projects. The check is in one function, `access::check`. Bad keys answer with [[http/errors|the usual error]].\n" },
  { ws: "atlas-api", address: "auth/sessions", type: "concept", title: "Sessions of the dashboard", status: "draft", age: 2, body: "Draft. The dashboard uses a cookie with `SameSite=Lax`, and keys are for programs ([[auth/keys]]).\n" },
  { ws: "atlas-api", address: "http/versioning", type: "decision", title: "Versions in the path", status: "deprecated", age: 58, body: "Old: versions were in the header `Accept`. Nobody could test them in a browser.\n" },

  { ws: "harbor-infra", address: "backups/restore", type: "guide", title: "Restore a backup", protected: true, verified: true, pinned: true, age: 6, body: "A backup that nobody restored is not a backup. We restore one each month.\n\n## Steps\n\n1. Stop the writer: `systemctl stop atlas-api`\n2. `restic restore latest --target /srv/restore --tag postgres`\n3. Check the size and the last row of `events`\n4. Change the link `/srv/pg/current`\n\n> Never restore on top of the running data. Always restore beside it.\n\nThe schedule is in [[backups/schedule]].\n" },
  { ws: "harbor-infra", address: "backups/schedule", type: "reference", title: "When backups run", age: 13, body: "| What | When | Stays |\n|---|---|---|\n| PostgreSQL | each hour | 7 days |\n| PostgreSQL, full | 03:10 | 90 days |\n| Volumes | 04:00 | 30 days |\n\nThe hour 03:00 has other jobs on the NAS, so the full backup starts ten minutes later.\n\nHow to use one: [[backups/restore]].\n" },
  { ws: "harbor-infra", address: "dns/split-horizon", type: "concept", title: "Two answers for one name", age: 21, body: "In the network, `*.harbor.example` points to the proxy at 10.0.0.2. Outside, the same names point to the tunnel.\n\nIf a phone shows the wrong page, it uses its own DNS (private DNS). See [[proxy/certificates]] for the certificates.\n" },
  { ws: "harbor-infra", address: "proxy/certificates", type: "guide", title: "One wildcard certificate", verified: true, age: 30, body: "The proxy has one wildcard certificate with the DNS challenge. No service has its own.\n\nIt renews 30 days before the end. The names are in [[dns/split-horizon]]. If the renewal fails, look at the token first: it ends after one year ([[secrets/rotation]]).\n" },
  { ws: "harbor-infra", address: "secrets/rotation", type: "guide", title: "Change the secrets", status: "draft", age: 4, body: "Draft from three attempts. A person must check the order.\n\n1. Create the new token\n2. Put it in the store\n3. Restart the proxy ([[proxy/certificates]])\n4. Delete the old token\n" },
  { ws: "harbor-infra", address: "ops/on-call", type: "guide", title: "When an alert fires", age: 17, body: "Look at three things, in this order: disk, connections, last deploy.\n\n- Disk above 90%: old images. `docker image prune -a --filter until=168h`\n- Connections: [[database/connection-pool]] in atlas-api\n- Last deploy: go back first, search the cause later ([[deploy/rollback]])\n" },
  { ws: "harbor-infra", address: "deploy/rollback", type: "guide", title: "Go back to the last version", age: 9, body: "`harbor deploy atlas-api --to previous`\n\nIt takes 40 seconds. A migration is never undone: this is why each migration operates with two versions of the code.\n" },

  { ws: "lumen-web", address: "state/stores", type: "concept", title: "One store for each view", verified: true, age: 7, body: "A view has one store, and the server is the truth. After a write, read again; do not copy the logic of the server.\n\n`hasOwnProperty` on a store is **not** tracked. Read the property directly.\n\nHow it reaches the screen: [[rendering/lists]].\n" },
  { ws: "lumen-web", address: "rendering/lists", type: "guide", title: "Long lists stay fast", age: 14, body: "More than 200 rows: use a virtual list. Rows have a fixed height, so no row is measured.\n\n- `contain: strict` on each row\n- `reconcile` with a key, so the rows stay the same elements ([[state/stores]])\n- Never read a size in a loop that also writes a style\n" },
  { ws: "lumen-web", address: "offline/sync", type: "concept", title: "Offline mode", age: 28, body: "The app keeps a queue of writes. Each has a request key, so a retry never counts twice.\n\nConflicts are shown to the person. See [[state/stores]] and [[offline/storage]].\n" },
  { ws: "lumen-web", address: "design/colour", type: "reference", title: "Colours of the charts", verified: true, age: 36, body: "Colour is only for data. The order of the colours is fixed, so a filter never changes the colour of a series.\n\nEach pair was tested for the three common types of colour blindness.\n" },
  { ws: "lumen-web", address: "testing/end-to-end", type: "guide", title: "Browser tests that do not flake", age: 10, body: "- Wait for a thing that the person sees, never for a time\n- Each test has its own user and its own data\n- `forcedColors: 'active'` in one test, so that the focus is visible in high contrast ([[design/colour]])\n" },

  { ws: "shared", address: "writing/style", type: "reference", title: "How we write", verified: true, pinned: true, age: 45, body: "Short sentences. One idea in each. The reader is busy, and can be a model.\n\n- Say what a thing does before you say how\n- An error message tells the next step\n- No jokes in logs\n" },
  { ws: "shared", address: "git/commits", type: "guide", title: "Commits", age: 31, body: "One change for each commit. The title is an order: \"Add the limit\", not \"Added\".\n\nNever push to `main` without a review. Text follows [[writing/style]].\n" },
];

/** Links that are not in a text. */
export const LINKS: [string, string, string, "depends_on" | "part_of" | "contradicts" | "related"][] = [
  ["atlas-api", "http/rate-limits", "auth/keys", "depends_on"],
  ["atlas-api", "http/pagination", "http/errors", "related"],
  ["atlas-api", "build/ci", "database/migrations", "depends_on"],
  ["harbor-infra", "deploy/rollback", "backups/restore", "related"],
  ["lumen-web", "rendering/lists", "state/stores", "part_of"],
  ["lumen-web", "testing/end-to-end", "offline/sync", "related"],
];

type Text = [title: string, content: string];
/** Entries by workspace and type. The generator uses each one time, then makes variants. */
export const ENTRIES: Record<string, Partial<Record<EntryType, Text[]>>> = {
  "atlas-api": {
    decision: [
      ["Use 17 connections for each replica", "Two for each core and one for the health check. Measured with 4 replicas: p99 is 40 ms, and the database is at 55%."],
      ["The API has no Redis for now", "The limits are in memory for each replica. We look at this again above 8 replicas."],
      ["Cursors, not offsets, for all lists", "An offset of 100,000 took 1.8 s. A cursor takes 3 ms at each depth."],
      ["Errors always have a code and a hint", "Clients read the code. The hint tells the next step."],
      ["Money is stored as an integer of cents", "Floating point gave a difference of 0.01 in 3 of 10,000 invoices."],
      ["Only one crate can open a transaction", "`atlas-db` owns them, so that no handler holds one during a network call."],
    ],
    fact: [
      ["The proxy closes idle connections after 15 minutes", "So `idle_timeout` of the pool must be shorter. It is 10 minutes."],
      ["`max_connections` of the database is 100", "20 of them are for backups, migrations and people."],
      ["Requests have a limit of 2 MB", "The proxy answers 413 before the API sees the request."],
      ["The ledger table has 41 M rows", "A full scan takes 70 s. Always use the index on `(account_id, created_at)`."],
      ["The staging database is a copy from each Monday", "New columns can be missing there until the next copy."],
      ["Webhooks are sent 6 times, during 24 hours", "The time between them grows. The receiver must accept the same event twice."],
    ],
    lesson: [
      ["A pool of 100 is slower than a pool of 17", "More connections did less work, because the database changed between them. The p99 went from 40 ms to 900 ms."],
      ["Set `lock_timeout` before each `ALTER TABLE`", "Without it, a migration waited for a lock, and all readers waited behind it for 4 minutes."],
      ["The linker was the slow part of CI", "`mold` made the link step go from 48 s to 6 s. The compiler was never the problem."],
      ["`sqlx` checks queries against the schema at build time", "Run `cargo sqlx prepare` after each migration, or CI fails with a strange message."],
      ["Do not call the storage service in a transaction", "It was slow one time, and all connections waited. 30% of the requests failed."],
      ["Log the id of the request in each line", "The search for the last incident took 2 hours without it, and 5 minutes with it."],
      ["Retry only what is safe to repeat", "A retry of `POST /invoices` made 12 double invoices. A request key prevents this."],
      ["Test the empty table", "The report divided by the number of rows. New customers got an error 500."],
    ],
    note: [
      ["The export needs 1.2 GB for the largest customer", "It reads all rows first. A stream would need about 20 MB."],
      ["`/v1/search` has no test for accents", "It works by hand. Someone should add the test."],
      ["Two handlers still use the old error type", "`billing::close` and `billing::void`. They answer with plain text."],
      ["The health check opens a connection each second", "It uses 1 of the 17. This is on purpose."],
      ["The report of November took 9 minutes", "The index on `created_at` was not used, because of a cast to `date`."],
      ["The customer Northwind sends 40 requests at 08:00", "Their job starts for all shops at the same time. The limit is not reached."],
      ["`tower-http` 0.7 changes the order of the layers", "Read its notes before the update. The CORS layer must be outside."],
      ["The new trace view shows the time in the pool", "The span has the name `acquire`."],
      ["The seed data has 3 currencies", "EUR, USD and JPY. JPY has no cents, which finds errors early."],
    ],
    attempt: [
      ["Tried `SERIALIZABLE` for all transactions", "8% of the writes had to run again. Too much. Only the ledger keeps it."],
      ["Tried to split the tests into 6 parts", "The start of the database took longer than the tests. 3 parts are the best."],
      ["Tried a prepared statement cache in the proxy", "It broke with transactions. Turned off again."],
      ["Tried to fill the new column in one statement", "It held a lock for 3 minutes on staging. Use groups of 5000."],
      ["Tried `jemalloc`", "The memory went down 6%, and the time did not change. Not worth it."],
    ],
    step: [
      ["Added the index on `(account_id, created_at)`", "Migration 0412. It was built with `CONCURRENTLY`."],
      ["Changed `acquire_timeout` from 30 s to 3 s", "In all three environments."],
      ["Moved the storage call before the transaction", "In `export::run`. The test `export_does_not_hold_connection` proves it."],
      ["Ran the migration 0413 on staging", "It took 12 s. No locks."],
      ["Updated `axum` to 0.9", "Only the extractors of two handlers changed."],
      ["Removed the old column `total_float`", "One release after the code stopped to read it."],
    ],
  },
  "harbor-infra": {
    decision: [
      ["One wildcard certificate for all services", "One renewal to watch. No service has its own certificate."],
      ["A person approves each deploy to production", "Staging is automatic. Production needs a click."],
      ["Backups stay on two machines and one other place", "The NAS, the second server, and the bucket."],
    ],
    fact: [
      ["The NAS runs its own jobs at 03:00", "The full backup starts at 03:10, or both are slow."],
      ["The DNS token ends after one year", "The next end is on 3 March. The renewal of the certificate fails after it."],
      ["The proxy is at 10.0.0.2", "All names in the network point to it."],
      ["The second server has 64 GB of memory", "The build runner uses up to 40 GB of it."],
    ],
    preference: [["Show the command before you run it on a server", "Also when it only reads."]],
    lesson: [
      ["Phones with private DNS see the outside address", "The page of the tunnel appears, although the phone is in the network."],
      ["Restore beside the data, never on top of it", "The restore of June deleted 20 minutes of new rows."],
      ["Old images fill the disk in about 6 weeks", "`docker image prune -a --filter until=168h` each Sunday solves it."],
      ["Restart the proxy after a new token", "It reads the token only at the start."],
      ["Check the size of a backup, not only its exit code", "An empty file also ends with 0."],
    ],
    note: [
      ["The disk of the second server is at 71%", "It grows about 1% each week."],
      ["The alert for the disk fires at 90%", "The person on call wants it at 80%. Not decided."],
      ["The log of the tunnel is noisy", "It writes a line for each reconnect. 40 MB each day."],
      ["The runner needs 3 minutes to start after a reboot", "The cache mounts late."],
      ["The old wiki is still online", "Two pages have links to it."],
      ["Port 4748 is free on all hosts", "Checked with `ss -ltn`."],
      ["The backup of the volumes takes 22 minutes", "It took 14 in October."],
    ],
    attempt: [
      ["Tried to renew the certificate with the HTTP challenge", "It does not operate behind the tunnel. The DNS challenge is the only way."],
      ["Tried to restart the proxy without a pause", "`reload` keeps the old token in memory. A restart is necessary."],
      ["Tried ZFS on the second server", "The kernel module broke with the update. Back to ext4."],
    ],
    step: [
      ["Moved the full backup to 03:10", "Before, it started at 03:00."],
      ["Created the new DNS token", "It is in the secret store with the name `dns-2027`."],
      ["Deleted 48 old images", "38 GB are free again."],
      ["Restored the backup of Sunday on the test machine", "The last row is from 02:59. Good."],
    ],
  },
  "lumen-web": {
    decision: [
      ["The server is the truth, the store is a copy", "After a write, read again. No logic of the server in the app."],
      ["No chart library", "We draw 4 forms. A library was 180 kB."],
      ["Fixed order of the colours", "A filter never changes the colour of a series."],
    ],
    fact: [
      ["WebKit gives a popover the full height", "Set `height: auto` on each popover. Chromium does not show the problem."],
      ["The main bundle must stay below 90 kB", "CI fails above it. It is at 71 kB."],
      ["The chart data has at most 2000 points", "The API makes groups above it."],
    ],
    preference: [["Tables before charts for exact numbers", "Ana reads the values, not the shape."]],
    lesson: [
      ["`hasOwnProperty` on a store is not tracked", "The preview never changed for a new key. Read the property directly."],
      ["Never wait for a time in a browser test", "Wait for something that the person sees. 11 tests were unstable, and now none is."],
      ["Fixed heights make long lists simple", "We removed 300 lines of measure code."],
      ["High contrast mode removes shadows", "The focus was only a shadow, so it was gone. Use a transparent outline."],
      ["Read all sizes first, then write all styles", "The table made 400 layouts for each scroll event."],
    ],
    note: [
      ["The date picker does not work with a screen reader", "The days have no names. A native input could replace it."],
      ["Safari keeps only 7 days of storage", "The offline queue must be sent before."],
      ["The icon for export is not in the font", "It is an inline SVG now."],
      ["The dark theme has 3 greys that are almost equal", "Two are enough."],
      ["The onboarding has 5 steps, and most people leave at 3", "From the numbers of November."],
      ["The first paint is at 0.9 s on a slow phone", "The fonts take 0.3 s of it."],
    ],
    attempt: [
      ["Tried `content-visibility` for the table", "The scroll bar jumped. A virtual list is better."],
      ["Tried to send the queue in the background", "The browser stops the worker after 30 s."],
      ["Tried WebGL for the small charts", "8 contexts are the limit of the browser. Canvas 2D is enough."],
    ],
    step: [
      ["Replaced the table with a virtual list", "10,000 rows scroll without a pause."],
      ["Removed the third grey", "Tokens and 14 components."],
      ["Added the test for high contrast", "It reads the outline after a Tab."],
      ["Split the editor from the main bundle", "The main bundle went from 96 kB to 71 kB."],
    ],
  },
  shared: {
    preference: [
      ["Answer in short sentences", "Ana reads on a phone. The result first, then the reason."],
      ["Ask before you delete data", "Also in staging. A list of what goes away is enough."],
      ["Use British spelling in the text of the app", "Colour, not color. Code keeps the American words."],
      ["Show the output of a failed test", "Not only that it failed."],
    ],
    decision: [["All projects use the same error format", "Code, message and hint. See the page of atlas-api."]],
    fact: [["The team works from 08:00 to 17:00, in Lisbon", "No deploys on Friday afternoon."]],
    lesson: [["Small changes get a review on the same day", "Those with more than 400 lines waited 3 days."]],
    note: [["The offsite is in the second week of March", "No releases in that week."]],
  },
};
export const CORRECTIONS: { ws: string; about: { address?: string; title?: string }; title: string; content: string }[] = [
  { ws: "atlas-api", about: { address: "http/rate-limits" }, title: "The bucket has 600 requests, not 1000", content: "The old number was from the first plan. The code and the contract with the customers say 600." },
  { ws: "atlas-api", about: { title: "Tried `jemalloc`" }, title: "`jemalloc` helped the export", content: "For the export the memory went down 40%. The test was with the small customer." },
  { ws: "harbor-infra", about: { address: "deploy/rollback" }, title: "Do not go back over a migration that removed a column", content: "The old code still reads the column. Look at the last migration before you go back." },
  { ws: "lumen-web", about: { title: "The date picker does not work with a screen reader" }, title: "Keep our date picker", content: "The native input has no weeks. Add names to the days instead." },
  { ws: "shared", about: {}, title: "Never write the names of customers in a memory", content: "Use their number. This is for all projects." },
];
export const TASKS: Record<string, string[]> = {
  "atlas-api": ["Find why the export is slow", "Add request keys to the invoices", "Review the pool settings before the release", "Write the migration for `total_cents`", "Update axum to 0.9", "Fix the 500 of the empty report"],
  "harbor-infra": ["Renew the DNS token", "Test the restore of December", "Make space on the second server", "Move the full backup"],
  "lumen-web": ["Make the invoice table fast", "Remove unstable browser tests", "Check the app in high contrast mode", "Reduce the main bundle"],
  shared: ["Collect the writing rules"],
};
