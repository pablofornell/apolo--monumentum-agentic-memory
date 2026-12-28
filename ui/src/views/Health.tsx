// Health: what needs repair, and who can do it?
import { createMemo, createSignal, For, Show } from "solid-js";
import { type Finding, type FindingKind, FINDINGS } from "../api/types";
import { upkeep } from "../lib/connect";
import { count } from "../lib/text";
import { api, homeWorkspace, inView, workspace, workspaces } from "../state/app";
import { useQuery } from "../state/query";
import { Button, CopyButton, Load, Select, Strata } from "../ui/controls";
import { Bar, ItemLink, WithIds } from "../ui/Item";

export const FINDING: Record<FindingKind, { title: string; what: string; by: "you" | "compile" | "sleep" }> = {
  contradictions: { title: "Contradictions", what: "Two pages say the opposite. One of them is wrong.", by: "you" },
  broken_links: { title: "Broken links", what: "A page has a link to an address without a page.", by: "sleep" },
  stale_sources: { title: "Old sources", what: "A source changed after the page used it, a person corrected it, or it was deleted.", by: "sleep" },
  duplicates: { title: "Duplicates", what: "Two entries say almost the same.", by: "sleep" },
  orphan_pages: { title: "Alone", what: "No link goes to the page, and none comes from it.", by: "sleep" },
  candidates: { title: "Candidates", what: "Useful in 3 sessions or more, on 2 days or more. They are ready to become pages.", by: "compile" },
  waiting: { title: "Waiting", what: "Entries that are not in a page yet.", by: "compile" },
  drafts: { title: "Drafts", what: "Nobody said that these pages are complete.", by: "you" },
};
const BY = { you: "a person", compile: "compile", sleep: "sleep" };

export default function Health() {
  const q = useQuery(() => workspace() ?? "*", () => api().health(inView()));
  const [ws, setWs] = createSignal(homeWorkspace());
  // A workspace can go while this view is open.
  const one = () => (workspaces().some((w) => w.name === ws()) ? ws() : homeWorkspace());
  const target = () => workspace() ?? one();
  const some = createMemo(() => FINDINGS.filter((k) => q.data?.[k]?.length));
  const repairs = () => some().filter((k) => k !== "waiting" && k !== "candidates");
  return (
    <div class="sheet">
      <Bar title="Health" />
      <div class="sheet-body">
        <section class="upkeep">
          <div class="upkeep-head">
            <p>Monumentum has no model of its own. A connected agent does the upkeep: copy a text, and give it to the agent.</p>
            <Show when={!workspace()}><Select label="Workspace" prefix="for" value={one()} options={workspaces().map((w) => ({ value: w.name, label: w.name }))} onChange={setWs} /></Show>
          </div>
          <div class="upkeep-cards">
            <For each={[{ mode: "compile" as const, title: "Compile", text: "Turns waiting entries into pages, with their sources." }, { mode: "sleep" as const, title: "Sleep", text: "Tidies: joins duplicates, links pages, finds contradictions." }]}>
              {(m) => (
                <article>
                  <h2>{m.title}</h2><p>{m.text}</p>
                  <pre tabindex="0">{upkeep(m.mode, target())}</pre>
                  <CopyButton text={upkeep(m.mode, target())} label="Copy the text" />
                </article>
              )}
            </For>
          </div>
        </section>
        <Load q={q}>
          {(d) => (
            <>
              <Show when={!repairs().length}>
                <div class="all-good"><Strata /><p><b>Nothing to repair.</b> No contradictions, no broken links, no old sources.</p></div>
              </Show>
              <nav class="health-index" aria-label="Findings">
                <For each={FINDINGS}>{(k) => <button type="button" disabled={!d()[k]?.length} onClick={() => document.getElementById(`f-${k}`)?.scrollIntoView({ behavior: "smooth" })}><b>{d()[k]?.length ?? 0}</b><span>{FINDING[k].title}</span></button>}</For>
              </nav>
              <For each={some()}>{(k) => <Findings kind={k} list={d()[k]} />}</For>
            </>
          )}
        </Load>
      </div>
    </div>
  );
}

function Findings(props: { kind: FindingKind; list: Finding[] }) {
  const [all, setAll] = createSignal(false);
  const f = () => FINDING[props.kind];
  const shown = () => (all() ? props.list.slice(0, 500) : props.list.slice(0, 6));
  return (
    <section class="findings" id={`f-${props.kind}`}>
      <header><h2>{f().title} <span class="count">{props.list.length}</span></h2><p>{f().what}</p><small>repaired by {BY[f().by]}</small></header>
      <ul>
        <For each={shown()}>{(x) => <li><div><For each={x.ids}>{(id) => <ItemLink id={id} title={x.title} />}</For></div><p><WithIds text={x.detail} /></p></li>}</For>
      </ul>
      <Show when={props.list.length > 6 && !all()}><Button onClick={() => setAll(true)}>Show {props.list.length > 500 ? "the first 500" : `all ${count(props.list.length, "item")}`}</Button></Show>
      <Show when={all() && props.kind === "waiting" && props.list.length > 500}><a href="#/journal?state=waiting">All of them are in the journal</a></Show>
    </section>
  );
}
