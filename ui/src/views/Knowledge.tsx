// The knowledge base: what do we know for sure, and where does it come from?
import { createEffect, createMemo, createSignal, For, on, Show } from "solid-js";
import type { GraphNode, PageDetail, PageRow, PageSource } from "../api/types";
import { LINK_KINDS, type LinkKind } from "../api/types";
import { clamp } from "../lib/fit";
import { match } from "../lib/fuzzy";
import type { Heading } from "../lib/markdown";
import { ago, dateTime } from "../lib/time";
import { count } from "../lib/text";
import { type TreeRow, treeRows } from "../lib/tree";
import { api, can, go, index, inView, now, route, workspace } from "../state/app";
import { change, failed, togglePin, toggleProtected, toggleVerified, verifyAgain } from "../state/actions";
import { useQuery } from "../state/query";
import { settings } from "../state/settings";
import { Button, CopyButton, Empty, Field, IconButton, Load, Section, Select } from "../ui/controls";
import { openDialog } from "../ui/Dialog";
import { DiffView } from "../ui/DiffView";
import { Icon } from "../ui/icons";
import { Bar, Fact, ItemLink, Split } from "../ui/Item";
import { Mark, markOfPage } from "../ui/Mark";
import { Markdown } from "../ui/Markdown";
import { openMenu } from "../ui/Menu";
import { toast } from "../ui/Toasts";
import { windowSize } from "../ui/room";
import { Virtual } from "../ui/Virtual";
import { Correction, Corrections, Usefulness } from "./EntryView";
import { correct, FormDialog } from "./forms";
import { PageEditor } from "./PageEditor";
import { deletePage } from "./remove";

export default function Knowledge() {
  const q = useQuery(() => workspace() ?? "*", () => api().pages({ workspace: inView() }), { keep: true, remember: "pages" });
  const id = () => route().id;
  const edit = () => id() === "new" || route().params.edit === "1";
  return (
    <Split
      class="knowledge"
      open={!!id()}
      list={
        <>
          <Bar title="Knowledge" count={q.data ? count(q.data.items.filter((p) => p.in_force).length, "page") : undefined}>
            <Show when={can("curate")}><Button icon="plus" onClick={() => go("knowledge", "new")}>New</Button></Show>
          </Bar>
          <Load q={q}>{(d) => <Tree pages={d().items} current={id()} />}</Load>
        </>
      }
      detail={
        <Show when={id()} keyed fallback={<Overview pages={q.data?.items ?? []} />}>
          {/* Keyed: a new page from an entry and a new page at an address are two texts. */}
          {(p) => (
            <Show when={edit() && `edit ${p === "new" ? `${route().params.from ?? ""} ${route().params.address ?? ""}` : ""}`} keyed fallback={<PageView id={p} onClose={() => go("knowledge")} />}>
              {(_) => <PageEditor id={p === "new" ? null : p} address={route().params.address} from={route().params.from} cite={route().params.cite} />}
            </Show>
          )}
        </Show>
      }
    />
  );
}

/** Before a page is open: the pages that are worth the most, and the newest. */
function Overview(props: { pages: PageRow[] }) {
  /** A high window has more of them, if the two lists are side by side. A row has 51 px. */
  const many = () => (windowSize().width < 1180 ? 8 : clamp(8, Math.floor((windowSize().height - 200) / (51 * Math.max(1, settings.scale))), 24));
  const live = () => props.pages.filter((p) => p.in_force);
  const best = createMemo(() => [...live()].sort((a, b) => b.usefulness * (1 + b.used_count) - a.usefulness * (1 + a.used_count)).slice(0, many()));
  const fresh = createMemo(() => [...live()].sort((a, b) => b.updated_at - a.updated_at).slice(0, many()));
  return (
    <Show when={props.pages.length} fallback={<Empty title="No pages yet">Agents turn useful entries into pages when they compile. You can also write one.</Empty>}>
      <div class="overview">
        <For each={[{ title: "Most useful", list: best(), aside: (p: PageRow) => (p.used_count ? `used ${p.used_count} times` : "") }, { title: "Changed last", list: fresh(), aside: (p: PageRow) => ago(p.updated_at, now()) }]}>
          {(g) => (
            <section>
              <h2 class="label">{g.title}</h2>
              <ul class="page-list">
                <For each={g.list}>
                  {(p) => (
                    <li><a href={`#/knowledge/${p.id}`}><Mark of={markOfPage(p)} /><span><b>{p.title}</b><small><Show when={p.outdated}><span class="tag alert">outdated</span> </Show>{!workspace() && `${p.workspace} / `}{p.address}</small></span><small>{g.aside(p)}</small></a></li>
                  )}
                </For>
              </ul>
            </section>
          )}
        </For>
      </div>
    </Show>
  );
}

function Tree(props: { pages: PageRow[]; current: string | null }) {
  const [filter, setFilter] = createSignal("");
  const [closed, setClosed] = createSignal<ReadonlySet<string>>(new Set());
  const [retired, setRetired] = createSignal(false);
  const [active, setActive] = createSignal(-1);
  const pages = createMemo(() => props.pages.filter((p) => (retired() || p.in_force || p.id === props.current) && (!filter().trim() || match(filter(), p.title) || match(filter(), p.address))));
  const rows = createMemo(() => treeRows(pages(), filter().trim() ? new Set() : closed(), !workspace()));
  const current = createMemo(() => rows().findIndex((r) => r.page?.id === props.current));
  createEffect(on(current, (i) => i >= 0 && setActive(i)));
  const toggle = (r: TreeRow<PageRow>, to?: boolean) =>
    setClosed((c) => {
      const next = new Set(c);
      if (to ?? !next.has(r.key)) next.add(r.key);
      else next.delete(r.key);
      return next;
    });
  const run = (i: number) => {
    const r = rows()[i];
    if (!r) return;
    if (r.page) go("knowledge", r.page.id);
    else toggle(r);
  };
  const onKey = (e: KeyboardEvent) => {
    const r = rows()[active()];
    if (!r || (e.key !== "ArrowRight" && e.key !== "ArrowLeft")) return;
    if (r.children && r.open === (e.key === "ArrowLeft")) toggle(r, e.key === "ArrowLeft");
    else if (e.key === "ArrowLeft") setActive(Math.max(0, rows().findLastIndex((x, i) => i < active() && x.depth < r.depth)));
    e.preventDefault();
  };
  const gone = () => props.pages.filter((p) => !p.in_force).length;
  return (
    <>
      <div class="filters">
        <label class="filter-input"><Icon name="filter" size={12} /><input placeholder="Filter by title or address" aria-label="Filter the pages" value={filter()} onInput={(e) => setFilter(e.currentTarget.value)} onKeyDown={(e) => e.key === "ArrowDown" && document.getElementById("tree")?.focus()} /></label>
        <Show when={gone()}><Button on={retired()} tip="Pages that were retired or replaced" onClick={() => setRetired(!retired())}>Retired {gone()}</Button></Show>
      </div>
      <div class="list-body" onKeyDown={onKey}>
        <Show when={rows().length} fallback={<Empty title={filter() ? "No page matches" : "No pages yet"} />}>
          <Virtual id="tree" label="Pages" count={rows().length} height={28} active={active()} onActive={(i, how) => (setActive(i), how === "pointer" && run(i))} onOpen={(i) => run(i)}>
            {(i) => (
              <Show when={rows()[i]}>
                {(r) => (
                  <div class="tree-row" classList={{ current: r().page?.id === props.current, area: !r().page, retired: r().page?.in_force === false }} style={{ "--depth": r().depth }} title={`${r().page?.address ?? r().name}${r().page?.outdated ? "\nA person corrected a source of this page" : ""}`}>
                    <Show when={r().children} fallback={<span class="tree-gap" />}>
                      <button type="button" tabindex="-1" class="tree-toggle" aria-label={r().open ? "Close" : "Open"} onClick={(e) => (e.stopPropagation(), toggle(r()))}><Icon name={r().open ? "down" : "right"} size={9} /></button>
                    </Show>
                    <Show when={r().page}>{(p) => <Mark of={markOfPage(p())} size={13} />}</Show>
                    <span class="tree-name">{r().page?.title ?? r().name}</span>
                    <Show when={r().page?.outdated}><span class="tag alert">outdated</span></Show>
                    <Show when={!r().page && r().children}><span class="count">{r().children}</span></Show>
                  </div>
                )}
              </Show>
            )}
          </Virtual>
        </Show>
      </div>
    </>
  );
}

const SOURCE_STATE: Record<PageSource["state"], string> = { ok: "", revised: "changed since", superseded: "replaced", expired: "expired", corrected: "corrected", deleted: "deleted" };
const sourceTip = (s: PageSource) =>
  ({
    revised: `The page used revision ${s.entry_revision}. The present one is ${s.current_revision}.`,
    corrected: "A person corrected it, and the page does not know that yet.",
    deleted: "A person deleted this entry for ever. Only its id is left.",
  } as Partial<Record<PageSource["state"], string>>)[s.state];
function SourceLink(props: { s: PageSource }) {
  const { s } = props;
  if (s.state === "deleted") return <span class="item-link gone"><span>{s.ref}</span></span>;
  if (s.kind === "entry") return <ItemLink id={s.ref} title={s.title} />;
  return <a class="item-link" href={s.ref} target="_blank" rel="noopener noreferrer nofollow"><Icon name="external" size={12} /><span>{s.ref.replace(/^https?:\/\//, "")}</span></a>;
}
const LINK_NAME: Record<LinkKind, string> = { mentions: "mentions", depends_on: "depends on", part_of: "part of", supersedes: "replaces", contradicts: "contradicts", related: "related" };

export function PageView(props: { id: string; peek?: boolean; onClose?(): void }) {
  const q = useQuery(() => props.id, () => api().page(props.id));
  return <Load q={q}>{(p) => <Page p={p()} peek={props.peek} onClose={props.onClose} />}</Load>;
}

/** A page that says what a person corrected in its source. Two things end it, and both are here. */
function Outdated(props: { p: PageDetail }) {
  const p = () => props.p;
  const list = () => p().source_corrections;
  return (
    <aside class="corrections outdated" aria-labelledby="outdated">
      <h2 id="outdated">A person corrected {list().length === 1 ? "a source" : "sources"} of this page</h2>
      <p class="dim">The page can still say what was wrong. Agents see it with the correction, and later in a search.</p>
      <For each={list()}>{(c) => <Correction c={c} about />}</For>
      <Show when={can("curate", p().workspace)}>
        <p class="dim">Change the page, with the correction as a source. Or verify the page, if its text is right.</p>
        <div class="actions">
          <Button icon="edit" onClick={() => go("knowledge", p().id, { edit: "1", cite: list().map((c) => c.id).join(" ") })}>Edit with the correction</Button>
          <Button icon="verified" onClick={() => void verifyAgain(p())}>The page is right</Button>
        </div>
      </Show>
    </aside>
  );
}

function Page(props: { p: PageDetail; peek?: boolean; onClose?(): void }) {
  const p = () => props.p;
  const curate = () => can("curate", p().workspace);
  const [headings, setHeadings] = createSignal<Heading[]>([]);
  const rev = () => (props.peek ? 0 : Number(route().params.rev ?? 0));
  const old = useQuery(
    () => (rev() ? `${p().id}:${rev()}` : null),
    async () => {
      const [a, b] = await Promise.all([rev() > 1 ? api().pageRevision(p().id, rev() - 1) : null, api().pageRevision(p().id, rev())]);
      return { before: a?.body ?? "", after: b.body, title: b.title };
    },
  );
  const byKind = (list: PageDetail["links_in"]) => {
    const groups = new Map<LinkKind, PageDetail["links_in"]>();
    for (const l of list) groups.set(l.kind, [...(groups.get(l.kind) ?? []), l]);
    // Mentions have no name above them, so they come first.
    return [...groups].sort(([a], [b]) => Number(b === "mentions") - Number(a === "mentions"));
  };
  const more = (at: Element) =>
    openMenu(
      at,
      [
        ...(curate() ? [
          { label: "Correct it", icon: "correct" as const, run: () => correct(p()) },
          { label: "Add a link", icon: "link" as const, run: () => addLink(p()) },
          ...(p().status !== "deprecated" ? [{ label: "Retire the page", icon: "retire" as const, run: () => retire(p()) }] : []),
          null,
        ] : []),
        { label: "Show in the graph", icon: "graph", run: () => go("graph", p().id) },
        { label: "Copy the link", icon: "copy", aside: `[[${p().address}]]`, run: () => void navigator.clipboard?.writeText(`[[${p().address}]]`) },
        ...(curate() ? [null, { label: "Delete for ever", icon: "trash" as const, danger: true, run: () => deletePage(p(), () => retire(p())) }] : []),
      ],
      "More actions",
    );
  return (
    <article class="reader page" classList={{ peek: props.peek }}>
      <div class="reader-main">
        <header class="reader-head">
          <div class="reader-path">
            <Mark of={markOfPage(p())} size={18} />
            <span>{p().workspace}</span>
            <For each={p().address.split("/")}>{(s) => <><i>/</i><code>{s}</code></>}</For>
            <span class="bar-space" />
            <Show when={props.peek}><a class="button" href={`#/knowledge/${p().id}`}>Open</a></Show>
            <Show when={props.onClose}><IconButton icon={props.peek ? "close" : "back"} label={props.peek ? "Close" : "Back to the list"} class={props.peek ? "" : "only-narrow"} onClick={() => props.onClose!()} /></Show>
          </div>
          <h1>{p().title}</h1>
          <p class="reader-state">
            <Show when={p().status === "deprecated" || p().superseded_by}>
              <span class="state-line">Retired. <Show when={p().superseded_by}>{(id) => <>Read <ItemLink id={id()} /> instead.</>}</Show></span>
            </Show>
            <Show when={p().status === "draft"}><span class="state-line">Draft. Nobody said yet that it is complete.</span></Show>
            <span class="dim">{p().type} · revision {p().revision} · {p().author}, {ago(p().updated_at, now())}</span>
          </p>
          <div class="actions">
            <Show when={curate()}>
              <Show when={!props.peek && p().status !== "deprecated"}><Button icon="edit" onClick={() => go("knowledge", p().id, { edit: "1" })}>Edit</Button></Show>
              <Button icon="verified" on={!!p().verified_by} tip={p().verified_by ? `${p().verified_by}, ${ago(p().verified_at!, now())}` : "You read it, and it is right. Changes of agents then wait for you."} onClick={() => toggleVerified(p())}>{p().verified_by ? "Verified" : "Verify"}</Button>
              <Show when={!props.peek}>
                <Button icon="shield" on={p().protected} tip="Changes of agents wait for a person" onClick={() => toggleProtected(p())}>{p().protected ? "Protected" : "Protect"}</Button>
                <Button icon="pin" on={p().pinned} onClick={() => togglePin(p())}>{p().pinned ? "Pinned" : "Pin"}</Button>
              </Show>
            </Show>
            <button type="button" class="icon-button" aria-label="More actions" aria-haspopup="menu" data-tip="More actions" onClick={(e) => more(e.currentTarget)}><Icon name="more" /></button>
          </div>
        </header>
        <Show when={p().source_corrections.length}><Outdated p={p()} /></Show>
        <Corrections list={p().corrections} />
        <Show
          when={rev()}
          fallback={
            <Markdown
              text={p().body}
              workspace={p().workspace}
              onHeadings={setHeadings}
              onMissing={(a) => (curate() ? go("knowledge", "new", { address: a }) : toast(`No page has the address ${a}.`))}
            />
          }
        >
          <div class="revision-head">
            <span>What changed in revision {rev()}</span>
            <Button onClick={() => go("knowledge", p().id)}>Back to the page</Button>
          </div>
          <Load q={old}>{(d) => <DiffView before={d().before} after={d().after} />}</Load>
        </Show>
      </div>
      <div class="reader-side"><div>
        <Show when={headings().length > 1 && !rev() && !props.peek}>
          <Section title="Outline">
            <ul class="outline">
              <For each={headings()}>{(h) => <li style={{ "--depth": h.level - 1 }}><button type="button" onClick={() => document.getElementById(h.id)?.scrollIntoView({ block: "start", behavior: "smooth" })}>{h.text}</button></li>}</For>
            </ul>
          </Section>
        </Show>
        <Section title="Sources" count={p().sources.length}>
          <Show when={p().sources.length} fallback={<p class="dim">No source. A person wrote it, or it is old.</p>}>
            <ul class="links">
              <For each={p().sources}>
                {(s) => (
                  <li data-state={s.state}>
                    <SourceLink s={s} />
                    <Show when={s.state !== "ok"}><span class="tag" classList={{ alert: s.state !== "expired" && s.state !== "deleted" }} data-tip={sourceTip(s)}>{SOURCE_STATE[s.state]}</span></Show>
                  </li>
                )}
              </For>
            </ul>
          </Show>
        </Section>
        <For each={[{ title: "Links from here", list: p().links_out, out: true }, { title: "Links to here", list: p().links_in, out: false }]}>
          {(g) => (
            <Show when={g.list.length}>
              <Section title={g.title} count={g.list.length}>
                <For each={byKind(g.list)}>
                  {([kind, list]) => (
                    <>
                      <Show when={kind !== "mentions"}><p class="link-kind" classList={{ alert: kind === "contradicts" }}>{LINK_NAME[kind]}</p></Show>
                      <ul class="links">
                        <For each={list}>
                          {(l) => (
                            <li data-state={l.id ? "ok" : "broken"}>
                              <Show when={l.id} fallback={<><span class="item-link broken"><Icon name="warning" size={12} /><span>{l.address}</span></span><span class="tag alert">no page</span></>}>
                                {(id) => <ItemLink id={id()} title={l.title} />}
                              </Show>
                              <Show when={curate() && kind !== "mentions" && !props.peek}>
                                <IconButton
                                  icon="close" size={9} label="Remove the link"
                                  onClick={() => void change(p().workspace, `Remove the link ${LINK_NAME[kind]}`, [{ op: "unlink", kind, from: g.out ? p().address : l.address, to: g.out ? l.address : p().address }]).then(() => toast("The link is gone."), failed)}
                                />
                              </Show>
                            </li>
                          )}
                        </For>
                      </ul>
                    </>
                  )}
                </For>
              </Section>
            </Show>
          )}
        </For>
        </div><div>
        <Section title="Usefulness" closed={props.peek}><Usefulness of={p()} /></Section>
        <Show when={!props.peek}>
          <Section title="Revisions" count={p().revisions.length}>
            <ol class="revisions">
              <For each={p().revisions}>
                {(r) => (
                  <li>
                    <button type="button" aria-pressed={rev() === r.revision} onClick={() => go("knowledge", p().id, { rev: rev() === r.revision ? null : String(r.revision) })}>
                      <b>{r.revision}</b><span>{r.author}</span><time>{ago(r.at, now())}</time>
                    </button>
                    <Show when={r.change}>{(c) => <a class="revision-change" href={`#/review/${c()}`} data-tip="Open the change" aria-label={`Open the change of revision ${r.revision}`}><Icon name="right" size={9} /></a>}</Show>
                  </li>
                )}
              </For>
            </ol>
          </Section>
          <Section title="Facts" closed>
            <dl class="facts">
              <Fact name="Created">{dateTime(p().created_at)}</Fact>
              <Fact name="Changed">{dateTime(p().updated_at)}</Fact>
              <Fact name="Address"><CopyButton class="bare" text={p().address} label={p().address} /></Fact>
              <Fact name="Id"><CopyButton class="bare" text={p().id} label={p().id} /></Fact>
            </dl>
          </Section>
        </Show>
      </div></div>
    </article>
  );
}

const mates = (p: { workspace: string; address: string }) =>
  index().nodes.filter((n): n is GraphNode & { address: string } => n.kind === "page" && n.workspace === p.workspace && n.address !== p.address && n.state === "in_force").sort((a, b) => a.address.localeCompare(b.address));

function retire(p: PageDetail) {
  openDialog((close) => {
    const [by, setBy] = createSignal("");
    return (
      <FormDialog
        title="Retire the page"
        yes="Retire"
        class="small"
        close={close}
        ready
        send={async () => {
          await change(p.workspace, `Retire ${p.address}`, [{ op: "retire_page", address: p.address, base_revision: p.revision, replaced_by: by() || undefined }]);
          toast("The page is retired. You can undo it in Review.", { action: { label: "Review", run: () => go("review", null, { state: "all" }) } });
        }}
      >
        <p class="dialog-lead">Agents do not see a retired page in a search. The text and its history stay.</p>
        <div class="field"><span class="label">Replaced by</span><Select label="Replaced by" value={by()} options={[{ value: "", label: "No page" }, ...mates(p).map((n) => ({ value: n.address, label: n.address }))]} onChange={setBy} /></div>
      </FormDialog>
    );
  });
}
function addLink(p: PageDetail) {
  openDialog((close) => {
    const [to, setTo] = createSignal("");
    const [kind, setKind] = createSignal<LinkKind>("related");
    return (
      <FormDialog title="Add a link" yes="Add" class="small" close={close} ready={!!to()} send={() => change(p.workspace, `Link ${p.address} with ${to()}`, [{ op: "link", from: p.address, to: to(), kind: kind() }])}>
        <div class="fields">
          <div class="field"><span class="label">This page</span><Select label="Kind" value={kind()} options={LINK_KINDS.filter((k) => k !== "mentions").map((k) => ({ value: k, label: LINK_NAME[k] }))} onChange={setKind} /></div>
          <Field label="The page"><input class="input mono" list="mates" autofocus value={to()} placeholder="area/name" onInput={(e) => setTo(e.currentTarget.value.trim())} /></Field>
          <datalist id="mates"><For each={mates(p)}>{(n) => <option value={n.address}>{n.title}</option>}</For></datalist>
        </div>
      </FormDialog>
    );
  });
}
