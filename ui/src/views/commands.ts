// Each action of the app that has no item. The palette, the help and the keys use this one list.
import type { View } from "../lib/route";
import { isDesktop } from "../desktop";
import { backToThisComputer } from "../state/actions";
import { can, go, remote, setWorkspace, workspaces } from "../state/app";
import { changeSize } from "../state/scale";
import { settings, setSettings } from "../state/settings";
import type { IconName } from "../ui/icons";
import { newEntry, newWorkspace } from "./forms";

export interface Command {
  id: string;
  name: string;
  icon: IconName;
  /** One key, or two keys one after the other. */
  keys?: string;
  when?(): boolean;
  run(): void;
}
export const NAV: { view: View; name: string; icon: IconName; key: string }[] = [
  { view: "home", name: "Home", icon: "home", key: "h" },
  { view: "graph", name: "Graph", icon: "graph", key: "g" },
  { view: "knowledge", name: "Knowledge", icon: "knowledge", key: "k" },
  { view: "journal", name: "Journal", icon: "journal", key: "j" },
  { view: "review", name: "Review", icon: "review", key: "r" },
  { view: "sessions", name: "Sessions", icon: "sessions", key: "s" },
  { view: "health", name: "Health", icon: "health", key: "e" },
  { view: "agents", name: "Agents", icon: "agents", key: "a" },
  { view: "settings", name: "Settings", icon: "settings", key: "," },
];
export const commands = (): Command[] => [
  ...NAV.map((n): Command => ({ id: n.view, name: `Go to ${n.name}`, icon: n.icon, keys: `g ${n.key}`, run: () => go(n.view) })),
  { id: "workspaces", name: "Go to Workspaces", icon: "list", keys: "g w", run: () => go("workspaces") },
  { id: "search", name: "Search in full", icon: "search", keys: "/", run: () => go("search") },
  { id: "new-entry", name: "New entry", icon: "plus", keys: "n", when: () => can("save"), run: newEntry },
  { id: "new-page", name: "New page", icon: "knowledge", when: () => can("curate"), run: () => go("knowledge", "new") },
  { id: "new-workspace", name: "New workspace", icon: "plus", when: () => can("save"), run: () => newWorkspace() },
  { id: "this-computer", name: "Open the memory of this computer", icon: "home", when: () => isDesktop && remote() !== null, run: () => void backToThisComputer() },
  { id: "server", name: "Open a different server", icon: "external", when: () => isDesktop, run: () => go("settings", null, { connection: "1", server: "1" }) },
  { id: "size-up", name: "Interface size: larger", icon: "plus", when: () => isDesktop, run: () => changeSize(1) },
  { id: "size-down", name: "Interface size: smaller", icon: "settings", when: () => isDesktop, run: () => changeSize(-1) },
  { id: "size-auto", name: "Interface size: automatic", icon: "settings", when: () => isDesktop, run: () => changeSize(0) },
  { id: "time", name: "Graph: show time", icon: "clock", run: () => go("graph", null, { form: "time" }) },
  { id: "all", name: "Show all workspaces", icon: "list", run: () => setWorkspace(null) },
  ...workspaces().map((w): Command => ({ id: `ws-${w.name}`, name: `Workspace: ${w.name}`, icon: "list", run: () => setWorkspace(w.name) })),
  ...(["basalt", "slate", "marble"] as const).map((g): Command => ({ id: g, name: `Ground: ${g}`, icon: "settings", when: () => settings.ground !== g, run: () => setSettings("ground", g) })),
];
