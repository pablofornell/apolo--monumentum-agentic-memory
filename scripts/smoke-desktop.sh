#!/usr/bin/env bash
# Smoke test of the desktop app, for the build node (profile tauri). It starts the release binary on a virtual
# screen with a clean home folder. The window must show the interface of an empty memory, then get the entries
# that a second process writes with `monumentum mcp`, and show the views. It must stop clean, keep its place,
# open a different server from its settings (also at the next start) and come back to the memory of this
# computer, and take a free port when the usual one is taken. The server and its log prove each step, the screenshots
# show it. Without a display it must say so.
#
#   .dccs/bin/dccs run --profile tauri --workspace <yours> --timeout 1800 --label "Smoke test desktop" -- \
#     '(cd ui && npm ci) && (cd apps/desktop && cargo tauri build --no-bundle) && scripts/smoke-desktop.sh'
#
# BIN: the binary [target/release/monumentum]. SHOTS: the folder of the screenshots [test-results/desktop].
set -euo pipefail

# A second start of the app needs a session bus, so the whole test runs in one.
if [ -z "${SMOKE_BUS:-}" ]; then
  if command -v dbus-run-session >/dev/null; then
    SMOKE_BUS=1 exec dbus-run-session -- "$0" "$@"
  fi
  echo "dbus-run-session is missing"
  exit 2
fi
cd "$(dirname "$0")/.."

BIN=${BIN:-target/release/monumentum}
SHOTS=${SHOTS:-test-results/desktop}
STEPS=15

step() { echo "[$1/$STEPS] $2"; }
failed=0
check() { # check <message> <command...>
  local message=$1
  shift
  if "$@"; then echo "  ok   $message"; else echo "  FAIL $message"; failed=$((failed + 1)); fi
}
# wait_for <seconds> <command...>: tries every 0.2 s.
wait_for() {
  local tries=$(($1 * 5))
  shift
  for _ in $(seq 1 "$tries"); do "$@" && return 0; sleep 0.2; done
  return 1
}

step 1 "tools"
[ -x "$BIN" ] || { echo "no binary at $BIN: run 'cargo tauri build --no-bundle' in apps/desktop"; exit 2; }
BIN=$(realpath "$BIN")
missing=()
for tool in Xvfb xdotool import convert curl python3 tesseract; do command -v "$tool" >/dev/null || missing+=("$tool"); done
if [ ${#missing[@]} -gt 0 ]; then
  echo "  installing packages for: ${missing[*]}"
  apt-get update -qq
  apt-get install -y -qq --no-install-recommends xvfb xdotool imagemagick curl python3 tesseract-ocr >/dev/null
fi

step 2 "clean home folder"
TMP=$(mktemp -d)
APP_PID=""
XVFB_PID=""
XVFB_4K_PID=""
OTHER_PID=""
EVENTS_PID=""
cleanup() {
  for pid in "$APP_PID" "$OTHER_PID" "$EVENTS_PID" "$XVFB_4K_PID"; do
    if [ -n "$pid" ]; then kill -KILL "$pid" 2>/dev/null || true; fi
  done
  if [ -n "$XVFB_PID" ]; then kill "$XVFB_PID" 2>/dev/null || true; fi
  # Only the folder that this script made.
  if [ -n "$TMP" ] && [ -d "$TMP/home" ]; then rm -rf -- "$TMP"; fi
}
trap cleanup EXIT
export HOME="$TMP/home" XDG_CONFIG_HOME="$TMP/config" XDG_DATA_HOME="$TMP/data" XDG_CACHE_HOME="$TMP/cache" XDG_RUNTIME_DIR="$TMP/run"
mkdir -p "$HOME" "$XDG_CONFIG_HOME" "$XDG_DATA_HOME" "$XDG_CACHE_HOME"
mkdir -m 700 "$XDG_RUNTIME_DIR"
unset MONUMENTUM_DATA MONUMENTUM_KEY APPIMAGE APPDIR
DATA="$XDG_DATA_HOME/monumentum"
rm -f -- "$SHOTS"/*.png
mkdir -p "$SHOTS"

step 3 "the command line, without a display"
no_display() { env -u DISPLAY -u WAYLAND_DISPLAY "$BIN" "$@"; }
check "--help lists the commands" bash -c "env -u DISPLAY -u WAYLAND_DISPLAY '$BIN' --help | grep -qE '^ +mcp +Serve MCP'"
echo "  version: $(no_display --version)"
check "a wrong command ends with 2" bash -c "env -u DISPLAY -u WAYLAND_DISPLAY '$BIN' nonsense >/dev/null 2>&1; test \$? = 2"
check "status of a new memory" bash -c "env -u DISPLAY -u WAYLAND_DISPLAY '$BIN' status --data '$TMP/elsewhere' | grep -q 'Entries: 0'"
no_window() { # no_window <env option...>: the start of the window without a display to use
  local code=0
  env -u WAYLAND_DISPLAY "$@" timeout 20 "$BIN" >"$TMP/no-display.log" 2>&1 || code=$?
  [ "$code" = 1 ] && grep -q 'there is no display' "$TMP/no-display.log" && grep -q 'monumentum --help' "$TMP/no-display.log" &&
    ! grep -qi panic "$TMP/no-display.log"
}
check "the window without a display says why, names the command line and ends with 1" no_window -u DISPLAY
sed 's/^/       /' "$TMP/no-display.log"
check "with a display that is not there, the same" no_window DISPLAY=:12345

step 4 "virtual screen"
export DISPLAY=:97
Xvfb "$DISPLAY" -screen 0 1600x1000x24 >"$TMP/xvfb.log" 2>&1 &
XVFB_PID=$!
wait_for 10 xdotool getdisplaygeometry >/dev/null 2>&1
# Software rendering: there is no GPU in a container. The theme of the system is dark.
# WebKit keeps its normal renderer: with WEBKIT_DISABLE_DMABUF_RENDERER=1 the screen loses what WebGL drew last,
# and the graph shows its names only.
export GDK_BACKEND=x11 LIBGL_ALWAYS_SOFTWARE=1 GTK_THEME=Adwaita:dark NO_AT_BRIDGE=1
unset WEBKIT_DISABLE_DMABUF_RENDERER WEBKIT_DISABLE_COMPOSITING_MODE

# The window of the app: GTK has a second, tiny one with the same name.
window_id() {
  # shellcheck disable=SC2034 # `eval` sets all of them
  local id best="" size=0 WIDTH HEIGHT X Y SCREEN WINDOW
  for id in $(xdotool search --onlyvisible --name '^Monumentum$' 2>/dev/null); do
    eval "$(xdotool getwindowgeometry --shell "$id")"
    if [ $((WIDTH * HEIGHT)) -gt "$size" ]; then size=$((WIDTH * HEIGHT)) best=$id; fi
  done
  [ "$size" -gt 10000 ] && echo "$best"
}
has_window() { window_id >/dev/null; }
geometry() { # sets WIDTH HEIGHT X Y
  eval "$(xdotool getwindowgeometry --shell "$(window_id)")"
}
# The window on the screen, into a file.
grab() {
  geometry
  import -window root "$TMP/screen.png"
  convert "$TMP/screen.png" -crop "${WIDTH}x${HEIGHT}+${X}+${Y}" +repage "$1"
}
shot() { # shot <name>
  grab "$SHOTS/$1.png"
  local colours
  colours=$(convert "$SHOTS/$1.png" -format '%k' info:)
  echo "  screenshot: $SHOTS/$1.png (${WIDTH}x${HEIGHT}, $colours colours)"
  check "$1 is not blank" test "$colours" -gt 40
}
brightness() { convert "$1" -colorspace Gray -format '%[fx:int(mean*1000)]' info:; }
# More than 2000 pixels are different between two screenshots.
differ() {
  local pixels
  pixels=$(compare -metric AE -fuzz 5% "$SHOTS/$1.png" "$SHOTS/$2.png" null: 2>&1 || true)
  awk -v n="${pixels%% *}" 'BEGIN { exit !(n + 0 > 2000) }'
}

# The pixels with a strong colour right of the panel of the graph. Its names are grey: only the nodes, which
# WebGL draws, have the colours of the types.
coloured() {
  convert "$SHOTS/$1.png" -crop 900x800+500+60 +repage -depth 8 rgb:- |
    python3 -I -c 'import sys; d = sys.stdin.buffer.read(); print(sum(max(d[i:i+3]) - min(d[i:i+3]) > 60 for i in range(0, len(d), 3)))'
}

# How often the window asked the server for a path. Only the own server writes this log.
asked() { grep -c -F "GET $2 200" "$TMP/$1.log" || true; }
ui_ready() { [ "$(asked "$1" /api/events)" -gt 0 ] && [ "$(asked "$1" /api/overview)" -gt 0 ]; }
start_app() { # start_app <name of the log>
  RUST_LOG=monumentum_server=debug "$BIN" >"$TMP/$1.log" 2>&1 &
  APP_PID=$!
}
# Waits until the app ends, and puts its exit code into CODE.
ended() {
  CODE="still running"
  for _ in $(seq 1 100); do
    if ! kill -0 "$APP_PID" 2>/dev/null; then
      wait "$APP_PID" && CODE=0 || CODE=$?
      APP_PID=""
      return 0
    fi
    sleep 0.1
  done
}
# The names of the processes of the app and of its web view that still live.
left_over() {
  local stat
  for stat in /proc/[0-9]*/stat; do
    awk '$3 != "Z"' "$stat" 2>/dev/null | grep -oE '\((monumentum|WebKit[A-Za-z]*)\)' || true
  done
}
nothing_left() { test -z "$(left_over)"; }
port_closed() { ! curl -s --max-time 2 -o /dev/null "http://127.0.0.1:$1/"; }
api() { # api <port> <path>
  curl -fsS --max-time 5 -H "Authorization: Bearer $(cat "$DATA/owner.key")" "http://127.0.0.1:$1/api/$2"
}
answers() { api "$1" status >/dev/null 2>&1; }
# shellcheck disable=SC2034
windows() { # how many windows of the app are on the screen
  local id count=0 WIDTH HEIGHT X Y SCREEN WINDOW
  for id in $(xdotool search --onlyvisible --name '^Monumentum$' 2>/dev/null); do
    eval "$(xdotool getwindowgeometry --shell "$id")"
    if [ $((WIDTH * HEIGHT)) -gt 10000 ]; then count=$((count + 1)); fi
  done
  echo "$count"
}
json() { python3 -I -c "import json,sys; v=json.load(sys.stdin); print(eval(sys.argv[1]))" "$1"; }
own_port() { sed -n 's/^monumentum: the server of the window is on 127\.0\.0\.1:\([0-9]*\)$/\1/p' "$TMP/$1.log" | head -1; }
stop_app() { # stop_app <message>
  kill -TERM "$APP_PID"
  ended
  check "$1: a stop from the system ends with 0 (got: $CODE)" test "$CODE" = 0
}

step 5 "the window of an empty memory"
start_app first
has_banner() { xdotool search --onlyvisible --name '^Monumentum \(starting\)$' >/dev/null 2>&1; }
check "the banner shows first" wait_for 20 has_banner
check "the window waits behind it" test -z "$(window_id)"
# It stays 1.6 s after its page is there. A slow computer needs a moment before that, and shows only the black ground.
banner_painted() {
  has_banner || return 1
  import -window root "$TMP/banner.png"
  has_banner || return 1 # it can be the main window already
  [ "$(convert "$TMP/banner.png" -format '%k' info:)" -gt 40 ] && cp "$TMP/banner.png" "$SHOTS/banner.png"
}
check "the banner has a picture" wait_for 10 banner_painted
check "the window shows" wait_for 30 has_window
# From the first moment on, nothing that is bright can show.
brightest=0
for i in $(seq 1 60); do
  grab "$TMP/early.png"
  level=$(brightness "$TMP/early.png")
  [ "$level" -gt "$brightest" ] && brightest=$level
  if ui_ready first && [ "$i" -gt 5 ]; then break; fi
done
check "no white flash at the start (brightest frame: $brightest of 1000)" test "$brightest" -lt 250
check "the interface is there: it follows the events and read the overview" wait_for 30 ui_ready first
check "the server is on the usual port" test "$(own_port first)" = 4748
sleep 3
geometry
check "the window is 1440x900 (got ${WIDTH}x${HEIGHT})" test "${WIDTH}x${HEIGHT}" = 1440x900
check "the server says who it is" test "$(api 4748 status | json 'v["name"], v["actor"]["name"], v["data_dir"]')" = "('monumentum', 'owner', '$DATA')"
check "the memory is empty" test "$(api 4748 overview | json 'v["counts"]["entries"]')" = 0
shot home-empty
if command -v ss >/dev/null; then
  check "the server listens only on this machine" bash -c "! ss -Hltn 'sport = :4748' | grep -vq '127.0.0.1:4748'"
fi

step 6 "a second start, and the command line while the window is open"
check "a second start ends with 0" timeout 20 "$BIN"
check "the first one still runs" kill -0 "$APP_PID"
check "there is one window" test "$(windows)" = 1
check "the command line works beside it" bash -c "'$BIN' status | grep -q 'Entries: 0'"

step 7 "an agent writes with 'monumentum mcp', and the open window gets it"
cat >"$TMP/agent.py" <<'PY'
import json, re, subprocess, sys

proc = subprocess.Popen([sys.argv[1], "mcp", "--name", "smoke-agent"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
ids = iter(range(1, 1000))


def request(method, params):
    number = next(ids)
    proc.stdin.write(json.dumps({"jsonrpc": "2.0", "id": number, "method": method, "params": params}) + "\n")
    proc.stdin.flush()
    while True:
        answer = json.loads(proc.stdout.readline())  # each line of stdout must be a message
        if answer.get("id") == number:
            return answer["result"]


def tool(name, **arguments):
    result = request("tools/call", {"name": name, "arguments": arguments})
    text = result["content"][0]["text"]
    if result.get("isError"):
        sys.exit(f"{name}: {text}")
    return text


request("initialize", {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "smoke", "version": "1"}})
proc.stdin.write(json.dumps({"jsonrpc": "2.0", "method": "notifications/initialized"}) + "\n")
context = tool("memory_open", workspace="atlas-api", task="Make the connection pool stable")
session = re.search(r"s_[0-9a-z]{10}", context).group(0)
if len(sys.argv) > 2:  # only one entry, with the title of the caller
    tool("memory_save", session=session, type="decision", title=sys.argv[2], content=f"Written for this check: {sys.argv[2]}.")
    tool("memory_close", session=session, summary=f"Saved: {sys.argv[2]}.")
    proc.stdin.close()
    sys.exit(proc.wait(timeout=20))
entries = [
    ("decision", "Use 17 connections for each replica", "Two for each core and one for the health check. A larger pool made the database slower."),
    ("decision", "PostgreSQL is the only store", "No second database. One backup, one thing to run."),
    ("fact", "max_connections of the database is 100", "20 of them are for backups, migrations and people."),
    ("fact", "The proxy closes idle connections after 15 minutes", "So the idle timeout of the pool must be shorter. It is 10 minutes."),
    ("lesson", "Do not call the storage service in a transaction", "It was slow one time, and all connections waited. 30% of the requests failed."),
    ("lesson", "Measure before you raise a limit", "A pool of 100 was slower than a pool of 17."),
    ("preference", "Commit messages in simple English", "Short, in the imperative."),
    ("attempt", "A pool of 100 connections", "The p99 went from 40 ms to 900 ms."),
    ("note", "The health check opens a connection each second", "It uses 1 of the 17. This is on purpose."),
    ("step", "Read the logs of the night of the 2nd", "The first PoolTimedOut is at 02:14."),
    ("step", "Moved the storage call before the transaction", "In export::run."),
]
saved = [json.loads(tool("memory_save", session=session, type=kind, title=title, content=content))["id"] for kind, title, content in entries]
tool("memory_save", session=session, type="preference", title="Ask before you add a dependency", content="Also a small one.", shared=True)
tool("memory_change", session=session, note="Compile what we know about the pool", operations=[
    {"op": "create_page", "address": "database/connection-pool", "type": "guide", "title": "Size of the connection pool",
     "body": "Use `(cores x 2) + 1` connections for each replica.\n\n| Setting | Value |\n|---|---:|\n| `max_connections` | 17 |\n| `idle_timeout` | 10 min |\n\nA transaction must be short, see [[database/transactions]].\n",
     "status": "stable", "sources": saved[:1] + saved[2:4]},
    {"op": "create_page", "address": "database/transactions", "type": "concept", "title": "Short transactions",
     "body": "A transaction holds a connection of [[database/connection-pool]]. Do not call other services in it.\n",
     "status": "stable", "sources": [saved[4]]},
])
tool("memory_close", session=session, summary="The pool is stable. Two pages hold the knowledge.", used=[saved[0], saved[4]])
proc.stdin.close()
sys.exit(proc.wait(timeout=20))
PY
before_overview=$(asked first /api/overview)
before_graph=$(asked first /api/graph)
check "the agent opens, saves, changes and closes; 'mcp' ends with 0" timeout 60 python3 -I "$TMP/agent.py" "$BIN"
reread() { [ "$(asked first /api/overview)" -gt "$before_overview" ] && [ "$(asked first /api/graph)" -gt "$before_graph" ]; }
check "the window reads again by itself (overview and graph), with no input" wait_for 15 reread
sleep 4
entries=$(api 4748 overview | json 'v["counts"]["entries"]')
pages=$(api 4748 overview | json 'v["counts"]["pages"]')
echo "  the server has $entries entries and $pages pages"
check "the server has the entries and the pages" test "$entries" -ge 12 -a "$pages" = 2
check "the log of the server names the agent" test "$(api 4748 activity | json 'any(a["actor"] == "smoke-agent" and a["action"] == "change" for a in v["items"])')" = True
shot home-data
check "the screen of Home changed" differ home-empty home-data

step 8 "Graph, Knowledge and Journal"
view() { # view <key after g> <name>
  geometry
  # An empty part of the title bar gives the page the focus and does nothing else.
  xdotool windowfocus "$(window_id)" mousemove $((X + 300)) $((Y + 12)) click 1
  sleep 0.5
  xdotool key --delay 150 g "$1"
  sleep "$3"
  shot "$2"
}
view g graph 8
dots=$(coloured graph)
check "the graph has its nodes ($dots coloured pixels)" test "$dots" -gt 1000
check "the screen shows an other view (graph)" differ home-data graph
before_pages=$(asked first /api/pages)
view k knowledge 4
check "Knowledge asks for the pages" test "$(asked first /api/pages)" -gt "$before_pages"
check "the screen shows an other view (knowledge)" differ graph knowledge
before_entries=$(asked first /api/entries)
view j journal 4
check "Journal asks for the entries" test "$(asked first /api/entries)" -gt "$before_entries"
check "the screen shows an other view (journal)" differ knowledge journal

step 9 "the command for agents that the window gives"
STDIO=$(api 4748 status | json 'v["stdio_command"]')
echo "  stdio_command: $STDIO"
check "it names this binary" test "$STDIO" = "$BIN mcp"
check "it starts and ends with 0" bash -c "timeout 20 $STDIO </dev/null >/dev/null 2>&1"

step 10 "stop from the system, close button, and the place of the window"
stop_app "with the window"
check "the port is closed" port_closed 4748
check "the server stopped in order" grep -q '^monumentum: the server stopped$' "$TMP/first.log"
check "no process stays" wait_for 5 nothing_left
check "only the user can read the owner key" test "$(stat -c %a "$DATA/owner.key")" = 600
start_app second
check "the window shows again" wait_for 30 has_window
check "the interface is there again" wait_for 30 ui_ready second
xdotool windowsize "$(window_id)" 1200 780
xdotool windowmove "$(window_id)" 120 70
sleep 2
geometry
placed="${WIDTH}x${HEIGHT}+${X}+${Y}"
echo "  the window is now $placed"
check "the window has the new size" test "${WIDTH}x${HEIGHT}" = 1200x780
# The close button of the title bar: the last 44 px of it.
xdotool mousemove $((X + WIDTH - 22)) $((Y + 14))
sleep 0.5
xdotool click 1
ended
check "the close button ends the app with 0 (got: $CODE)" test "$CODE" = 0
check "no process stays after the close" wait_for 5 nothing_left
GTK_THEME=Adwaita start_app third
check "the window shows a third time" wait_for 30 has_window
check "the interface is there a third time" wait_for 30 ui_ready third
sleep 4
geometry
check "the size and place are kept (got ${WIDTH}x${HEIGHT}+${X}+${Y})" test "${WIDTH}x${HEIGHT}+${X}+${Y}" = "$placed"
shot home-light
stop_app "light theme"

step 11 "Settings: a different server, the next start opens it, and back to this computer"
cat >"$TMP/find.py" <<'PY'
# The middle of a text in the result of tesseract: find.py <text> <scale> <x of the window> <y of the window>.
import sys

want, scale, left, top = sys.argv[1].split(), int(sys.argv[2]), int(sys.argv[3]), int(sys.argv[4])
words = []
for line in sys.stdin.read().splitlines()[1:]:
    part = line.split("\t")
    if len(part) == 12 and part[11].strip():
        words.append((int(part[6]), int(part[7]), int(part[8]), int(part[9]), part[11]))
# The words of one line, side by side. Tesseract can join two words into one, so the text is compared without spaces.
rows = []
for word in sorted(words, key=lambda o: o[0]):
    x, y, _, h, _ = word
    for row in rows:
        lx, ly, lw, lh, _ = row[-1]
        if abs((y + h / 2) - (ly + lh / 2)) < max(h, lh) / 2 and -h / 2 <= x - (lx + lw) < 2 * max(h, lh):
            row.append(word)
            break
    else:
        rows.append([word])
key = "".join(want)
for row in rows:
    at = "".join(o[4] for o in row).find(key)
    if at < 0:
        continue
    found, start = [], 0
    for o in row:
        if start + len(o[4]) > at and start < at + len(key):
            found.append(o)
        start += len(o[4])
    x0, x1 = found[0][0], found[-1][0] + found[-1][2]
    print(left + (x0 + x1) // 2 // scale, top + (found[0][1] + found[0][3] // 2) // scale)
    sys.exit(0)
sys.exit(1)
PY
find_text() { # find_text <text>: where this text is in the window, as "x y" of the screen
  grab "$TMP/ocr.png"
  convert "$TMP/ocr.png" -colorspace Gray -resize 300% -negate "$TMP/ocr-large.png"
  tesseract "$TMP/ocr-large.png" - --psm 11 tsv 2>/dev/null | python3 -I "$TMP/find.py" "$1" 3 "$X" "$Y"
}
shows() { find_text "$1" >/dev/null; }
click_text() { # click_text <text>
  local at
  at=$(find_text "$1") || { echo "  FAIL the window does not show '$1'"; failed=$((failed + 1)); return 1; }
  # shellcheck disable=SC2086 # two numbers
  xdotool mousemove $at
  sleep 0.3
  xdotool click 1
  sleep 1
}
focus() {
  geometry
  # An empty part of the title bar gives the page the focus and does nothing else.
  xdotool windowfocus "$(window_id)" mousemove $((X + 300)) $((Y + 12)) click 1
  sleep 0.5
}
settings_connection() { # opens Settings and scrolls to its last part, the connection
  focus
  xdotool key --delay 150 g comma
  sleep 2
  xdotool mousemove $((X + WIDTH * 3 / 5)) $((Y + HEIGHT / 2)) click --repeat 25 --delay 40 5
  sleep 1.5
}
# A second memory with its own server, on the address of the container: not the loopback, as a different machine.
ADDRESS=$(hostname -i 2>/dev/null | awk '{ print $1 }')
case "$ADDRESS" in *.*.*.*) ;; *) ADDRESS=127.0.0.1 ;; esac
FAR="http://$ADDRESS:4790"
RUST_LOG=monumentum_server=debug "$BIN" serve --data "$TMP/other-memory" --bind 0.0.0.0:4790 >"$TMP/far.log" 2>&1 &
OTHER_PID=$!
check "a second 'serve' with a different memory runs on $FAR" wait_for 10 curl -s -o /dev/null "$FAR/"
far_write() { MONUMENTUM_DATA="$TMP/other-memory" timeout 60 python3 -I "$TMP/agent.py" "$BIN" "$1"; }
check "an agent writes into the other memory" far_write "Only in the other memory"

start_app choose
check "the window shows" wait_for 30 has_window
check "it shows the memory of this computer" wait_for 30 ui_ready choose
sleep 2
settings_connection
shot connection-before
click_text "different server" || true
click_text "memory.example.org" || true
xdotool type --delay 40 "$FAR"
xdotool key Tab
xdotool type --delay 40 "$(cat "$TMP/other-memory/owner.key")"
sleep 1
shot connection-form
far_events=$(asked far /api/events)
far_reads() { [ "$(asked far /api/graph)" -gt "$far_graph" ]; }
far_graph=$(asked far /api/graph)
xdotool key Return
follows_far() { [ "$(asked far /api/events)" -gt "$far_events" ]; }
check "the window follows the events of the other server" wait_for 15 follows_far
check "and reads its data" wait_for 15 far_reads
sleep 3
settings_connection
shot connection-other
check "the settings show the address of the other server" shows "$ADDRESS:4790"
view h other-home 3
check "Home shows what only the other memory has" shows "Only in the other"
far_graph=$(asked far /api/graph)
check "an agent writes into the other memory again" far_write "Live from the other server"
check "the window gets it live" wait_for 15 far_reads
stop_app "with a different server"

far_events=$(asked far /api/events)
far_graph=$(asked far /api/graph)
start_app reopen
check "the window shows" wait_for 30 has_window
check "the next start opens the saved server" wait_for 30 follows_far
check "and reads its data" wait_for 15 far_reads
sleep 4
check "it asks its own server for nothing" bash -c "! grep -q 'GET /api/' '$TMP/reopen.log'"
shot other-after-restart
check "Home shows the other memory" shows "Live from the other"

settings_connection
click_text "This computer" || true
reads_own() { [ "$(asked reopen /api/events)" -gt 0 ] && [ "$(asked reopen /api/graph)" -gt 0 ]; }
check "back: the window reads the memory of this computer" wait_for 15 reads_own
sleep 3
settings_connection
shot connection-back
view h home-back 3
check "Home shows the memory of this computer" shows "Moved the storage call"
stop_app "back on this computer"

far_events=$(asked far /api/events)
start_app again
check "the window shows" wait_for 30 has_window
check "the next start opens the memory of this computer" wait_for 30 ui_ready again
sleep 3
check "and does not contact the other server" test "$(asked far /api/events)" = "$far_events"
stop_app "after the return"
kill -TERM "$OTHER_PID"
wait "$OTHER_PID" 2>/dev/null || true
OTHER_PID=""

step 12 "'serve' has the usual port: the window takes a free one, both show the same data, and it goes on alone"
RUST_LOG=monumentum_server=debug "$BIN" serve >"$TMP/serve.log" 2>&1 &
OTHER_PID=$!
check "'serve' runs on the usual port" wait_for 10 answers 4748
start_app beside
check "the window shows" wait_for 30 has_window
check "the interface is there, with a server of its own" wait_for 30 ui_ready beside
PORT=$(own_port beside)
echo "  port of the app: ${PORT:-none}"
check "the port is not 4748" test -n "$PORT" -a "$PORT" != 4748
curl -sN --max-time 120 -H "Authorization: Bearer $(cat "$DATA/owner.key")" http://127.0.0.1:4748/api/events >"$TMP/events.txt" &
EVENTS_PID=$!
sleep 2
entries_of() { api "$1" overview | json 'v["counts"]["entries"]'; }
reread_beside() { [ "$(asked beside /api/overview)" -gt "$before_overview" ]; }
before_overview=$(asked beside /api/overview)
check "an agent writes" timeout 60 python3 -I "$TMP/agent.py" "$BIN" "Seen by both servers"
check "the window reads again by itself" wait_for 15 reread_beside
check "'serve' sends the same events" wait_for 10 grep -q 'smoke-agent' "$TMP/events.txt"
shared=$(entries_of "$PORT")
echo "  entries: $shared in the server of the window, $(entries_of 4748) in 'serve'"
check "both servers have the new data" test "$shared" -gt "$entries" -a "$(entries_of 4748)" = "$shared"
sleep 4
shot beside-serve
kill "$EVENTS_PID" 2>/dev/null || true
kill -TERM "$OTHER_PID"
wait "$OTHER_PID" 2>/dev/null || true
OTHER_PID=""
check "'serve' is stopped" port_closed 4748
check "the window never asked 'serve' for the interface's data" test "$(asked serve /api/graph)" = 0
check "the window goes on" kill -0 "$APP_PID"
before_overview=$(asked beside /api/overview)
check "an agent writes again" timeout 60 python3 -I "$TMP/agent.py" "$BIN" "Written after serve stopped"
check "the window still gets it live" wait_for 15 reread_beside
check "its server has it" test "$(entries_of "$PORT")" -gt "$shared"
entries=$(entries_of "$PORT")
sleep 4
shot after-serve-stopped
check "the screen changed with the new data" differ beside-serve after-serve-stopped
stop_app "after 'serve' stopped"
check "its port is closed" port_closed "${PORT:-0}"

step 13 "an other program has the usual port"
python3 -I -u -m http.server 4748 --bind 127.0.0.1 --directory "$TMP/home" >"$TMP/other.log" 2>&1 &
OTHER_PID=$!
check "it runs" wait_for 10 curl -fs -o /dev/null http://127.0.0.1:4748/
sleep 1
requests() { grep -c '" [0-9][0-9][0-9] ' "$TMP/other.log" || true; }
before_requests=$(requests)
start_app free
check "the window shows" wait_for 30 has_window
check "the interface is there on a free port" wait_for 30 ui_ready free
PORT=$(own_port free)
echo "  port of the app: ${PORT:-none}"
check "the port is not 4748" test -n "$PORT" -a "$PORT" != 4748
check "the server there has the data" test "$(entries_of "${PORT:-0}")" = "$entries"
check "the other program got no request from the app (it logged $before_requests of the test)" test "$before_requests" -ge 1 -a "$(requests)" = "$before_requests"
stop_app "on a free port"
check "its port is closed" port_closed "${PORT:-0}"
kill -TERM "$OTHER_PID"
wait "$OTHER_PID" 2>/dev/null || true
OTHER_PID=""

step 14 "a 4K screen: a larger interface, and the keys and the wheel that change it"
export DISPLAY=:98
Xvfb "$DISPLAY" -screen 0 3840x2160x24 >"$TMP/xvfb-4k.log" 2>&1 &
XVFB_4K_PID=$!
wait_for 10 xdotool getdisplaygeometry >/dev/null 2>&1
rm -rf -- "$TMP/config/dev.prometeo.monumentum" # the place of the window, so that this is a first start
start_app large
check "the window shows" wait_for 30 has_window
check "the interface is there" wait_for 30 ui_ready large
sleep 5
geometry
check "the first window is larger there: 2880x1800 (got ${WIDTH}x${HEIGHT})" test "${WIDTH}x${HEIGHT}" = 2880x1800
shot size-automatic
# The line below the title bar is at 30 px and grows with the interface.
xdotool windowfocus "$(window_id)" mousemove $((X + 700)) $((Y + 20)) click 1
sleep 0.5
xdotool key ctrl+minus
sleep 2.5
shot size-minus
check "Ctrl and - make it smaller" differ size-automatic size-minus
xdotool key ctrl+0
sleep 2.5
shot size-zero
xdotool mousemove $((X + WIDTH / 2)) $((Y + HEIGHT / 2))
xdotool keydown ctrl click 5 keyup ctrl
sleep 2.5
shot size-wheel
check "Ctrl and 0 change it again" differ size-minus size-zero
same() { ! differ "$1" "$2"; }
check "it is the automatic size" same size-automatic size-zero
check "Ctrl and the wheel make it smaller" differ size-zero size-wheel
stop_app "on a 4K screen"
kill "$XVFB_4K_PID" 2>/dev/null || true
XVFB_4K_PID=""
export DISPLAY=:97

step 15 "nothing stays, and the logs are clean"
check "no process of the app or of its web view lives" wait_for 5 nothing_left
LOGS=("$TMP"/{first,second,third,choose,reopen,again,beside,free,large}.log)
if grep -n -B3 -i -E 'panic|error|warn|refused to|content security' "${LOGS[@]}"; then
  echo "  note: the lines above need a look"
fi
check "no log has a panic" bash -c '! grep -qi panic "$@"' _ "${LOGS[@]}"
check "no log has a key" bash -c '! grep -q "mm_[0-9A-Za-z]\{40\}" "$@"' _ "${LOGS[@]}" "$TMP/far.log"

if [ "$failed" -gt 0 ]; then
  echo "smoke: $failed checks FAILED. End of the first log:"
  tail -40 "$TMP/first.log" | sed 's/^/    /'
  exit 1
fi
echo "smoke: all checks passed"
