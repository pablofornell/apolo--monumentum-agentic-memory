# The interface

Code: [`ui/`](../ui). Data: [`CONTRACT.md`](CONTRACT.md). This file says why the interface looks and works as it does, and the rules that keep it so.

![The first page](screens/home.png)

## The idea: time you can see

An agent memory is not an archive. Each entry has a clock, use starts it again, and only knowledge stays. So the interface shows time everywhere, with one rule: **what is worth something now is bright, what is old fades, and what is a page is solid stone.** You see the state of a memory before you read a word.

Monumentum has the family look of Mindcorpus: a flat ground, one ink, lines of 1 px, small calm text, and inversion for what is active. There are no shadows, no rounded cards and no gradients. Its own part is the sign of time, the minerals and the strata.

| Rule | Where |
|---|---|
| Colour is only for data | The interface is ink on ground. A colour is always the type of an entry, or the one alert colour |
| Text never has a series colour | A coloured sign stands beside the text |
| A form tells the kind | Page: square. Entry: round. Correction: a diamond in the graph |
| Nothing is only a colour | Each type has its name near it, and each state has its own form |
| The alert colour is rare | It marks a correction, what waits for a person, what is wrong or goes away, and the one button that deletes for ever. On controls and tags it is a line or a sign, and the text stays ink |
| Each picture answers a question | See the table of the views |
| Nothing moves without a reason | Motion shows a change of the data, a new place, or that the app waits |

## The sign

One sign (`ui/Mark.tsx`) stands before each item, in lists, links, the palette and the graph. `?` opens its key.

| Part | Meaning |
|---|---|
| Ring | The life that is left. It empties like a clock and is full again after each use |
| No ring | It has no end: its type does not expire, it is pinned, or a page uses it |
| Core | The worth now (the decay of the contract). It gets faint with time |
| Square | A page. It does not fade |
| Square in a ring | A candidate: useful many times, ready to be a page |
| Second line around a square | A protected page |
| Tick at the top | Pinned |
| Dashed ring | Expired: hidden, not deleted |
| Slash | Replaced by something newer |

Titles fade too (`.fades` with `--worth`). They stop at 62% of the ink, so old text still has a contrast above 4.5:1.

## Tokens

All in `ui/src/styles/tokens.css`. A ground sets two colours (`--bg`, `--ink`), and lines, washes and quiet text come from them.

| Ground | `--bg` | `--ink` | For |
|---|---|---|---|
| basalt | `#0a0b0c` | `#f1efe9` | dark, the default |
| slate | `#1b2126` | `#eceff0` | dark, less contrast |
| marble | `#f7f7f5` | `#131416` | light |

**Minerals** are the colours of the types:

| Type | Mineral | Dark | Light |
|---|---|---|---|
| decision | lapis | `#5572ee` | `#0039a9` |
| fact | turquoise | `#3ab4c2` | `#067e8d` |
| preference | amethyst | `#e5c0fd` | `#a17bd4` |
| correction, alerts | cinnabar | `#fa8855` | `#bb4653` |
| lesson | malachite | `#a2e690` | `#1c500c` |
| note | ochre | `#907a0b` | `#a58b02` |
| attempt | rhodonite | `#b75b90` | `#6b1f5b` |
| summary | lead | `#a9adab` | `#68706d` |
| step | ash | `#7d8285`, on slate `#8d9396` | `#858c8e` |

The seven colours came from a search, not from the eye: in the graph any two can be neighbours, so **all 21 pairs** must differ, also for colour-blind people (worst pair: ΔE 10.6 for red-green blindness, 19.9 for normal sight, in OKLab × 100). All have 3:1 against their ground. Two small changes by hand already broke this, so test all pairs before you change one. Summaries and steps pass quickly and are grey: they are the dust between the minerals.

**Type:** Inter for the interface, JetBrains Mono for addresses, ids and code. Both are in the bundle (Latin files only). Sizes: 10 (labels in capitals), 11, 12 (interface), 13 (lists), 15 (reading), 24 (titles). `--k` scales all text.

**Space:** rows of 28 to 54 px, a rail of 204 px (224 px on a wide window), a head of 48 px. The columns are in `tokens.css` too, see "Small and large windows". **Motion:** 120 ms for a control, 420 ms for a place, 1.1 s for a new form of the graph.

## The views

| View | Its question |
|---|---|
| Home | What is in the memory, does it live, and what needs me? |
| Graph | How does it belong together, and what leaves? |
| Knowledge | What do we know? (tree, page, sources, links, revisions) |
| Journal | What did agents write, and how long does it stay? |
| Search, `Ctrl K` | Where is it, and why is this first? |
| Review | What did an agent change, is it right, can I take it back? |
| Sessions | What did an agent read, use and write, and what misled it? |
| Health | What is wrong in the knowledge, and who repairs it? |
| Workspaces | Which project do I look at? |
| Agents | How do I connect an agent, and which keys exist? |
| Settings | Workspaces, lifetimes, look |

The rail is at the left, the stage in the middle, the context of the item at the right. Below 1080 px the rail shows only icons. Below 820 px a list and its item take turns. Below 640 px the rail is a bar at the bottom.

**The log on Home** never makes the page longer. It takes the height that is left, shows one line for each activity (two with a link), and ends with a whole row: `ActivityLine` has fixed heights, `lineHeight` in `ui/Item.tsx` and `.activity.brief` in `views.css` use the same numbers, and `lib/fit.ts` counts. If there is not much height it has four or five rows below what needs the person. "Show older" opens it in full, "All sessions" goes to the complete log.

**Workspaces** (`#/workspaces`, `g w`, the button at the top of the rail) is a list and not a menu, so that it works for 5 and for 300 of them. The focus is in the search box and stays there: arrows move, `Enter` chooses, `Shift Enter` opens the settings, `Escape` goes back.

- A row has the name, the purpose, the vein of what is in force (its length is the root of the size, or a small workspace beside a very large one has no picture), entries, pages, what waits for a person and the last use.
- The search looks at names, then at purposes, then at single letters in order (`lib/workspaces.ts`). The order (last use, name, size, to review) stays on this device.
- The numbers are live, but the order is not while the view is open: a row must not move away from the pointer.
- A choice brings the person back to the view where they were, with its filters. An open item stays only if it belongs to the chosen workspace (`routeAfter`). The view takes its own place in the history, so "back" does not open it again.
- With `?for=settings` ("Change" in the settings) the choice opens the settings of a workspace, and what is in view stays.

**An outdated page** has a source that a person corrected, and the page does not know it. The tree, the overview and the search show the word `outdated` with it. Above its text a notice has each correction and the two ways to end it: "Edit with the correction" opens the editor with the correction as a source, and "The page is right" verifies the page. A verified page can get this notice too, so the second button verifies it once more.

**A change with a deleted part** (`erased`) says so in one line, and has no "Take it back". If nothing of it is left, it says that too.

**The cross-section** (Home) is the memory as ground: a block for each item, new layers at the top, pages as the rock below. In a layer each type is a vein, so amounts are easy to compare. The blocks get smaller when the memory grows, and the picture keeps its height.

**The clock of an entry** draws its worth from the last use to the wall where it expires, with today on the line.

**Search shows its reasons:** the factors of the contract stand beside each result as bars, and a factor of 1 is quiet because it changed nothing. A line says how many results are hidden.

## Small and large windows

The smallest window of the desktop app is 960 × 600. On a large screen the app makes everything larger first (1.25 at 2560 × 1440, 1.75 at 3840 × 2160), and a browser does not. So the views must be right from 960 × 600 to 3840 × 2160. **More space means more columns and longer lists, never longer lines of text** (`--text`, about 75 characters).

| Window | What changes |
|---|---|
| from 1441 px | The lists beside an item (`--list`, `--tree`) and the sheets (`--sheet`) grow with the window |
| from 1660 px | Home has three columns, and the log has its own. Settings, agents and the findings of Health have two. A search result has its facts in a column |
| from 1900 px | Review has "What it does" at the right of the differences. The page editor can show the text and the page side by side ("Both") |
| from 2400 px | The context of an item has two columns |
| below 780 px of height | Home has a smaller head, so that what counts is higher up |
| below 640 px of height | The rail has lower rows, so that all views are in it |

- At 1440 × 900 nothing of this applies. It is the base of the design.
- `ui/room.ts` has the same limits for the code (`WIDE`, `VAST`). Change both.
- A box that scrolls needs `position: relative`: the hidden texts for screen readers are absolute, and else they make the page longer than the window.
- The buttons of a dialog stay at its bottom edge, also when the dialog scrolls.

## The graph

![The graph](screens/graph.png)

It has three forms of the same items, and items fly from one to the next:

![The time form](screens/graph-time.png)

| Form | Place means | How |
|---|---|---|
| Graph | Links and sources pull items together. What has links is the core of its workspace, the rest lies around it | Force layout, `graph/force.ts` |
| Clusters | Group by workspace, type or page area. What is worth the most is in the middle | `graph/forms.ts` |
| Time | Down is the time since the last use. Each type has a lane, and its line shows where entries leave | `graph/forms.ts` |

- **The same data gives the same picture.** The first place comes from the id, the number of steps is fixed, and there is no chance in it. When something is new, the layout starts from the old places, so the picture does not jump.
- The layout runs in a worker (Barnes and Hut, one tree for each workspace), and in short parts in the window if a worker is not possible. The picture shows it as it settles.
- WebGL 2 draws nodes and links, with all shapes in the shader. One 2D canvas above it draws pulses, and a second one draws names and the pointer. They draw only when something changes: a still graph costs nothing.
- A name appears only where there is room for it. Names of pages come first, and more come with the zoom.
- Activity sends a pulse from the item: small when an agent reads, double when it writes or uses.
- Keys: arrows go to the next item in that direction (first along a link), `Shift` and arrows move, `+` `-` `0` zoom, `Enter` opens. The list shows the same items with the same filters, for a screen reader and for a window without WebGL 2.

## State and data

- The server is the truth. A view asks for its data again when an event says that something changed (`state/query.ts`), and only what is different is drawn again. So nothing flickers, and the place in a list stays.
- `/api/events` is read with `fetch`, because the key goes in a header. A lost connection comes back with a growing wait, and then all data is read again.
- `/api/graph` is also the cache of titles, so ids in activity and links have a name without more requests. An entry or a page that is not in it was deleted: its id shows without a link.
- Every view has a state for loading (after 250 ms, so a quick answer has no flash), empty, error and no access. An error has "Try again", also `busy`. Old data stays when a read fails, but not if the answer is `not_found`: then somebody deleted the item.
- An edit sends its base revision. If the page moved, the editor keeps your text and shows the difference.

## Safety

Stored text is untrusted. Markdown goes through three layers: HTML in it is shown as text, links are only `http`, `https` and `mailto`, and DOMPurify permits a short list of tags. A picture is a link, so a page cannot load something from another host. If DOMPurify gives no result, the source shows as plain text.

The build has no `eval`, no inline script and no request to another host. This rule works, and the screenshots run with it:

```
default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self';
img-src 'self' data:; connect-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'
```

`style-src` needs `'unsafe-inline'` because CodeMirror adds its style element, and the interface sets sizes on elements. The desktop app adds its server to `connect-src`.

## Delete for ever

Nothing brings a deleted item back, so this action is quiet, and its dialog is not.

- It is the last action of the menu of an entry or a page, and the last line of the settings of a workspace. Only a person who can curate sees it, and `shared` does not have it. In a list or as a key it does not exist.
- The dialog says what goes, what stays (with links to the pages that can still have the text, and to the corrections) and a milder way, which is one click away: an expiry date, or to retire the page. For a workspace the person types its name, beside the numbers of entries and pages.
- The focus starts on "Cancel" or in the box for the name, never on the button that deletes. `Ctrl Enter` does not work here.
- After it, the view goes to the list, or the settings show the other workspaces. The local drafts of the item go too, because they have its text. The message has no "Undo".
- When somebody else deletes the open item, its text goes from the screen. If the open workspace goes, all workspaces are in view, and a message tells why. A text in the editor stays, because the person typed it.

## Access

- All actions work with the keyboard. Focus is a line of 1.5 px in ink. Lists have one stop, with arrows, `j` and `k` inside.
- Text has 4.5:1 or more on all grounds, and signs have 3:1.
- With less motion (from the system or the settings), nodes jump to their place, pulses stop, and nothing repeats.
- In the high contrast mode of the system, signs and pictures keep their colours, and what is selected gets a line.

## Which memory is open

- A browser always shows the server that sent the page.
- The desktop window opens the memory of this computer, or a different server that a person chose in Settings → Connection. The choice is in the storage of the window (`monumentum.server`). The owner key of this computer is never saved there: the command `connection` gives it.
- The window tests a server first and changes only if it answers. A new connection builds the frame again, so nothing of the old memory stays in view. Drafts belong to one server.
- The rail shows the name of a different server above the state of the connection. The form tells when the connection is not encrypted.

## A text that a person typed is never lost

- Live events bring new data at any time. A form never takes its text from an effect on that data: it keeps what is typed apart (`typed ?? stored`).
- Each entry (`new?from=`) and each address (`new?address=`) has its own draft. A draft has all fields, and what the person began with.
- "Keep mine" keeps only what the person changed. All other fields come from the newest revision, and a table shows them first (`lib/merge.ts`).
- A save that failed can be sent again as the same save. If the text changed in the meantime, it is a different save, because the server drops a second text with the same request key.
- A dialog with a text asks before it closes. A refused undo stays open, with the comment and the differences.
- An answer that is older than the one in view is dropped. An answer that is only not the newest is used: with a slow server and many events there is always a newer request.

"Use the newest" in the page editor replaces the typed text. The change is one step in the history of the editor (Ctrl Z gives the text back), and a message has "Bring my text back", which also gives back the title, the type, the status and the sources.

## The size and the start of the desktop app

- **The interface needs 960 x 600.** This is the smallest window (`tauri.conf.json`, and `SMALLEST` in `lib/size.ts`; a test compares them).
- **The size** is the zoom of the page, so all parts follow (`state/scale.ts`). The automatic size is 125% on a 2K and 175% on a 4K screen,
  and 100% if the system enlarges the applications. The text size of the system counts too. A size that leaves less than 960 x 600 is not used.
- `Ctrl +`, `Ctrl -`, `Ctrl 0`, and Ctrl and the wheel work in all views. A pinch in the graph zooms the graph. A browser has its own zoom.
- A canvas uses `pixelRatio()`, never `devicePixelRatio`: WebKit on Linux does not tell the zoom in all versions.
- **The banner** (`splash.html`, `src/splash`) is in view for at least 1.6 s. The hidden window calls `ready` when the first data or a message is
  there, and comes after 15 s in any case (`apps/desktop/src/splash.rs`). Pictures of it: `node scripts/splash-shots.mjs <build dir>`.

## WebKitGTK (the desktop app on Linux)

- A popover needs `height: auto`, or it fills the window.
- A press on the title bar becomes a move of the window only after 4 px, or a double click does not work.
- It holds back the last part of a stream. The server must send a comment line some milliseconds after each event.

## Work on it

| Command in `ui/` | It does |
|---|---|
| `npm run dev` | Dev server. It sends `/api` to port 4748 |
| open `?mock` | The interface with made-up data. Also `?mock=empty`, `large` (5000 items), `many` (124 workspaces, long names and texts), `error`, `busy`, `offline`, `denied`, `reader`, `rival` (an agent saves the page just before you) and `still` (no live events) |
| `npm run check`, `npm test` | Types, tests |
| `npm run build` | The build in `dist/`. The mock is not in it |
| `npm run flows` | Does each important action in a real browser: save, pin, correct, edit against a newer revision, approve, take back, delete, keys, settings, graph by keyboard |
| `npm run real` | Starts the real server (`target/debug/monumentum-server`, or `MONUMENTUM_BIN`) on an empty and on a filled temporary memory, does what needs real rules (conflicts, old proposals, many keys), and takes pictures of all views |
| `npm run shots -- graph` | Pictures of the views with this name in `test-results/shots/`, with a check for errors and for a page that is too wide. `SIZES=least,small,hd,full,desk2k,desk4k,qhd,uhd` and `GROUNDS=basalt,slate,marble` choose windows and grounds |

| Folder | Content |
|---|---|
| `src/api` | Types of the contract, client, event stream, mock |
| `src/lib` | Logic without a window: time, clock, difference, links, Markdown, routes. All tested |
| `src/state` | Settings, connection, data, actions |
| `src/ui` | Parts that views share |
| `src/graph` | Layout, forms, drawing |
| `src/views` | One file for each view |
| `src/desktop.ts` | The only code that knows Tauri |
