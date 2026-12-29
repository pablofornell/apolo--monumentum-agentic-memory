// Agents: who can use this memory, and how do I connect one more?
import { createSignal, For, Match, Show, Switch as Cases } from "solid-js";
import type { ActorKind, Key, Role } from "../api/types";
import { snippets } from "../lib/connect";
import { match } from "../lib/fuzzy";
import { ago, date } from "../lib/time";
import { api, can, now, refresh, remote, status, workspaces } from "../state/app";
import { write } from "../state/actions";
import { useQuery } from "../state/query";
import { Button, CopyButton, Empty, Field, IconButton, Load, Segmented, Select, Switch } from "../ui/controls";
import { ask, Dialog, openDialog } from "../ui/Dialog";
import { Icon } from "../ui/icons";
import { Bar } from "../ui/Item";
import { FormDialog } from "./forms";
import { toast } from "../ui/Toasts";

const ROLE: Record<Role, string> = { reader: "reads", contributor: "reads, and saves entries", curator: "reads, saves, and changes pages" };

/** The text that connects an agent, for each client. `secret`: only after a key was made. */
export function ConnectText(props: { secret?: string | null; only?: "local" | "http" }) {
  // The command for "this computer" is one of the computer of the server.
  const only = () => props.only ?? (remote() ? "http" : undefined);
  const [way, setWay] = createSignal<"local" | "http">(only() ?? "local");
  const [client, setClient] = createSignal("claude");
  const all = () => snippets(status()!, props.secret ?? null)[way()];
  const now = () => all().find((s) => s.id === client())!;
  return (
    <div class="connect-text">
      <div class="connect-tabs">
        <Segmented label="Client" value={client()} options={all().map((s) => ({ value: s.id, label: s.name }))} onChange={setClient} />
        <Show when={!only()}><Segmented label="Way" value={way()} options={[{ value: "local", label: "This computer" }, { value: "http", label: "Over HTTP" }]} onChange={setWay} /></Show>
      </div>
      <p class="dim">{now().where} {way() === "local" ? "It needs no key: the agent opens the memory of this computer." : props.secret ? "The key is in the text." : "Put a key in the place of YOUR_KEY."}</p>
      <div class="code-box"><pre tabindex="0">{now().text}</pre><CopyButton text={now().text} /></div>
    </div>
  );
}

export default function Agents() {
  const q = useQuery(() => (can("keys") ? "keys" : null), () => api().keys());
  const remove = async (k: Key) => {
    if (await ask(`Remove the key "${k.name}"?`, "Its owner loses access at once. This cannot be undone, but you can make a new key.", "Remove")) if (await write(() => api().removeKey(k.id))) toast("The key is gone.");
  };
  return (
    <div class="sheet">
      <Bar title="Agents"><Show when={can("keys")}><Button icon="plus" onClick={newKey}>New key</Button></Show></Bar>
      <div class="sheet-body pair">
        <section class="block">
          <header><h2>Connect an agent</h2><p>Each agent with MCP can use this memory. It gets the context at the start, searches before it decides, and saves what it learns.</p></header>
          <ConnectText />
        </section>
        <section class="block">
          <header><h2>Keys</h2><p>An agent on another computer needs a key. Only a fingerprint of the key is stored here.</p></header>
          <Show when={can("keys")} fallback={<p class="dim">Only a curator with all workspaces sees the keys.</p>}>
            <Load q={q}>
              {(d) => (
                <Show when={d().items.length} fallback={<Empty title="No keys" action={<Button icon="plus" onClick={newKey}>New key</Button>}>{remote() ? "Make one for each agent." : "Agents on this computer need none."}</Empty>}>
                  <div class="table-box">
                    <table class="table keys-table">
                      <thead><tr><th>Name</th><th>Can</th><th>Workspaces</th><th>Last use</th><th>Made</th><th><span class="visually-hidden">Actions</span></th></tr></thead>
                      <tbody>
                        <For each={d().items}>
                          {(k) => (
                            <tr>
                              <td><b>{k.name}</b> <Show when={k.kind === "person"}><span class="tag">person</span></Show></td>
                              <td><span data-tip={ROLE[k.role]}>{k.role}</span></td>
                              <td title={k.workspaces?.join(", ")}>{!k.workspaces ? "all" : k.workspaces.length > 4 ? `${k.workspaces.slice(0, 3).join(", ")} and ${k.workspaces.length - 3} more` : k.workspaces.join(", ")}</td>
                              <td>{k.last_used_at ? ago(k.last_used_at, now()) : "never"}</td>
                              <td>{date(k.created_at)}</td>
                              <td><IconButton icon="trash" label={`Remove ${k.name}`} onClick={() => void remove(k)} /></td>
                            </tr>
                          )}
                        </For>
                      </tbody>
                    </table>
                  </div>
                </Show>
              )}
            </Load>
          </Show>
        </section>
      </div>
    </div>
  );
}

function newKey() {
  openDialog((close) => {
    const [name, setName] = createSignal("");
    const [kind, setKind] = createSignal<ActorKind>("agent");
    const [role, setRole] = createSignal<Role>("curator");
    const [all, setAll] = createSignal(true);
    const [some, setSome] = createSignal<string[]>([]);
    const [find, setFind] = createSignal("");
    const names = () => workspaces().map((w) => w.name).filter((w) => w !== "shared");
    /** What is chosen stays in view, also if it does not match. */
    const shown = () => names().filter((w) => !find().trim() || some().includes(w) || match(find(), w));
    return (
      <FormDialog
        title="New key" yes="Make the key" close={close} ready={!!name().trim() && (all() || some().length > 0)}
        send={async () => {
          const k = await api().createKey({ name: name().trim(), kind: kind(), role: role(), workspaces: all() ? null : some() });
          refresh();
          showSecret(k);
        }}
      >
        <Field label="Name" hint="For example the agent and its computer. Each entry shows it as the author."><input class="input" autofocus value={name()} onInput={(e) => setName(e.currentTarget.value)} placeholder="claude-code on the laptop" /></Field>
        <div class="fields two">
          <div class="field"><span class="label">For</span><Segmented label="For" value={kind()} options={[{ value: "agent", label: "Agent" }, { value: "person", label: "Person" }]} onChange={setKind} /></div>
          <div class="field"><span class="label">Role</span><Select label="Role" value={role()} options={(["reader", "contributor", "curator"] as Role[]).map((r) => ({ value: r, label: r, hint: ROLE[r] }))} onChange={setRole} /></div>
        </div>
        <Show when={kind() === "person"}><p class="hint">A person with the role curator can correct, approve, undo and delete. Give it to people only.</p></Show>
        <div class="line"><span>All workspaces, also new ones</span><Switch label="All workspaces" on={all()} onChange={setAll} /></div>
        <Show when={!all()}>
          <Show when={names().length > 12}>
            <div class="checks-find"><label class="filter-input"><Icon name="filter" size={12} /><input placeholder="Filter the workspaces" aria-label="Filter the workspaces" value={find()} onInput={(e) => setFind(e.currentTarget.value)} onKeyDown={(e) => e.key === "Enter" && e.preventDefault()} /></label><span class="count" aria-live="polite">{some().length} chosen</span></div>
          </Show>
          <div class="checks" role="group" aria-label="Workspaces">
            <For each={shown()} fallback={<p class="dim">No workspace matches.</p>}>
              {(w) => <label><input type="checkbox" checked={some().includes(w)} onChange={(e) => setSome(e.currentTarget.checked ? [...some(), w] : some().filter((x) => x !== w))} />{w}</label>}
            </For>
          </div>
        </Show>
      </FormDialog>
    );
  });
}

function showSecret(k: Key & { secret: string }) {
  openDialog((close) => (
    <Dialog label="Copy the key now" class="wide" guard={() => "The key does not show again. If you did not copy it, you must make a new one."} onClose={close}>
      <div class="dialog-body">
        <p class="dialog-lead">This is the only time that you see it. If you lose it, remove it and make a new one.</p>
        <div class="code-box secret"><pre tabindex="0">{k.secret}</pre><CopyButton text={k.secret} label="Copy the key" /></div>
        <Cases>
          <Match when={k.kind === "agent"}><h3 class="label">Connect with it</h3><ConnectText secret={k.secret} only="http" /></Match>
          <Match when={k.kind === "person"}><p class="hint">Open the address of this server in a browser, and type the key.</p></Match>
        </Cases>
      </div>
      <footer class="dialog-foot"><Button solid onClick={close}>I have it</Button></footer>
    </Dialog>
  ));
}
