// What a change does with the fields that are not the text, and what "Keep mine" gives.
import { For, type JSX, Show } from "solid-js";
import type { Operation, Side } from "../api/types";
import { type Fields, sameSources } from "../lib/merge";
import { ItemLink } from "../ui/Item";

export const SourceText = (props: { of: string }) => <Show when={props.of.startsWith("e_")} fallback={<span class="source-url">{props.of}</span>}><ItemLink id={props.of} /></Show>;

/** All that an operation on a page has, except the text: the difference below shows that. */
export function PageFields(props: { o: Extract<Operation, { op: "create_page" | "update_page" }>; before: Side | null }) {
  const o = props.o;
  const made = o.op === "create_page";
  const line = (name: string, value: string | undefined, old?: string) => (
    <Show when={value !== undefined}>
      <span class="op-more" data-field={name}><span class="label">{name}</span><Show when={old !== undefined && old !== value}><del>{old}</del></Show><b>{value}</b></span>
    </Show>
  );
  return (
    <>
      {line("Title", o.title, made ? undefined : props.before?.title)}
      {line("Type", o.type)}
      {line("Status", made ? (o.status ?? "stable") : o.status, made ? undefined : props.before?.status)}
      <For each={made ? o.sources : (o.add_sources ?? [])}>{(s) => <span class="op-more" data-field="Source"><span class="label">+ source</span><SourceText of={s} /></span>}</For>
      <For each={made ? [] : (o.remove_sources ?? [])}>{(s) => <span class="op-more" data-field="Source"><span class="label">− source</span><SourceText of={s} /></span>}</For>
      <Show when={made && !o.sources.length}><span class="op-more dim">It has no source.</span></Show>
    </>
  );
}
/** The names of the fields that the operations of a change write on this page. */
export function namesOf(operations: Operation[], address: string): string[] {
  const names = operations.flatMap((o) => {
    if ((o.op !== "create_page" && o.op !== "update_page") || o.address !== address) return o.op === "retire_page" && o.address === address ? ["status"] : [];
    const sources = o.op === "create_page" ? o.sources : [...(o.add_sources ?? []), ...(o.remove_sources ?? [])];
    return [o.title !== undefined && "title", o.type !== undefined && "type", o.status !== undefined && "status", sources.length > 0 && "sources"].filter((x) => x !== false);
  });
  return [...new Set(names)];
}

/** The fields where the newest page, or the page after "Keep mine", is not as the person found it. */
export function KeptFields(props: { start: Fields; newest: Fields; kept: Fields }) {
  const rows = (): { name: string; newest: JSX.Element; kept: JSX.Element; yours: boolean }[] => {
    const { start, newest, kept } = props;
    const list = (all: string[]) => <For each={all} fallback={<span class="dim">none</span>}>{(s) => <SourceText of={s} />}</For>;
    return [
      ...(["title", "type", "status"] as const).filter((k) => newest[k] !== start[k] || kept[k] !== start[k]).map((k) => ({ name: k, newest: newest[k], kept: kept[k], yours: kept[k] !== newest[k] })),
      ...(sameSources(newest.sources, start.sources) && sameSources(kept.sources, start.sources) ? [] : [{ name: "sources", newest: list(newest.sources), kept: list(kept.sources), yours: !sameSources(kept.sources, newest.sources) }]),
    ];
  };
  return (
    <Show when={rows().length}>
      <table class="table kept-fields">
        <thead><tr><th>Also different</th><th>Newest</th><th>If you keep yours</th></tr></thead>
        <tbody><For each={rows()}>{(r) => <tr data-field={r.name}><th scope="row">{r.name}</th><td>{r.newest}</td><td>{r.kept} <span class="tag">{r.yours ? "yours" : "from the newest"}</span></td></tr>}</For></tbody>
      </table>
    </Show>
  );
}
