# Where builds and tests run

Two places. Share the load, and do not overload either of them.

**This computer**, always through `scripts/local.sh <command>` (two heavy jobs at a time for all agents, 5 GiB and 6 CPUs each, low priority; it waits for a slot and for
free memory). Never start cargo, npm, a browser or a build here without it. Good for: fmt, clippy, tests of one crate, `tsc`, vitest, small builds.

**The Barbecue node**: for release builds, the Tauri application and package, and the browser tests. **At most one job at a time for each agent.** Look at
`dccs status` first: if jobs are in the queue, use this computer or wait. Do not use more workspaces than you need: each one is a cold build.

On both: run the smallest check that proves your last change, and the full suite one time at the end.

## The node

    .dccs/bin/dccs run --profile rust  --workspace <yours> --timeout 1200 --label "Test core" -- 'cargo test -p monumentum-core'
    .dccs/bin/dccs run --profile tauri --workspace <yours> --timeout 1800 --label "Build UI" -- 'cd ui && npm ci && npm run build'
    .dccs/bin/dccs status | job <id> | logs <id> | cancel <id>     # `dccs run --help` has all options
    scripts/node.py fetch <yours> <path>...                         # copies files from the node into .dccs/artifacts/

- Each agent has its **own** `--workspace` name. A run copies the project first (without the files that git ignores, and without `.git`).
- Give the whole script as **one** quoted argument. The shell is `sh`. Do not add `| tail` after `dccs run`: it hides a failure.
- `node_modules` and `target` stay on the node between runs. The disk of `/workspace` is slow for many small files.
- Files that a job makes or changes (`Cargo.lock`, `package-lock.json`, formatted code, screenshots) are only on the node: fetch them and copy them
  into the project. Run `cargo fmt` on the node, then fetch the files that changed.
- Browser: `--image mcr.microsoft.com/playwright:v<version of @playwright/test>-noble`. Vitest: use the Node environment, not jsdom, if possible.
- Always give a `--timeout`. There are 3 slots for all agents: run focused tests, and the full suite one time at the end.
- If the node does not answer, use `scripts/local.sh`, and report it.
