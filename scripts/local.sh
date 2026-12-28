#!/usr/bin/env bash
# Runs one heavy command on this computer, with hard limits. At most two run at a time, for all agents.
#   scripts/local.sh cargo clippy -p monumentum-server
# If the command uses too much memory, the kernel kills only the command. No MemoryHigh and no swap: they make memory
# pressure, and then systemd-oomd selects a process of the user session to kill.
set -euo pipefail
[ $# -gt 0 ] || { sed -n '2,5p' "$0"; exit 2; }
lock="${XDG_RUNTIME_DIR:-/tmp}/monumentum-local"
free_mib() { awk '/MemAvailable/ {print int($2/1024)}' /proc/meminfo; }

# A slot, and room for a full job (5 GiB) with 2 GiB left for the user.
tries=0
while :; do
  for slot in 1 2; do
    exec 9>"$lock.$slot"
    if flock -n 9; then
      [ "$(free_mib)" -lt 7168 ] || break 2
      flock -u 9
    fi
  done
  tries=$((tries + 1))
  [ "$tries" -le 300 ] || { echo "local.sh: no free slot or memory for 10 minutes, not started" >&2; exit 75; }
  sleep 2
done
export CARGO_INCREMENTAL=0 CARGO_BUILD_JOBS=6 CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$PWD/target}" NODE_OPTIONS="${NODE_OPTIONS:---max-old-space-size=3072}"
# 9>&-: a child that stays alive does not keep the lock. This shell keeps it until the command ends.
code=0
systemd-run --user --scope --quiet --collect \
  -p MemoryMax=5G -p MemorySwapMax=0 -p CPUQuota=600% -p TasksMax=1024 \
  nice -n 15 ionice -c2 -n7 "$@" 9>&- || code=$?
exit "$code"
