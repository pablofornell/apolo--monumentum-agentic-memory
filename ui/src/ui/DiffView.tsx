import { createMemo, createSignal, For, Show } from "solid-js";
import { countChanges, diffLines, type Hunk, hunks, type Row } from "../lib/diff";
import { count } from "../lib/text";

function Line(props: { row: Row }) {
  const r = props.row;
  return (
    <div class="diff-line" data-kind={r.kind}>
      <span class="diff-no" aria-hidden="true">{r.kind === "added" ? "" : r.old}</span>
      <span class="diff-no" aria-hidden="true">{r.kind === "removed" ? "" : r.new}</span>
      <span class="diff-sign">
        <span class="visually-hidden">{r.kind === "same" ? "" : r.kind}</span>
        <span aria-hidden="true">{r.kind === "added" ? "+" : r.kind === "removed" ? "−" : ""}</span>
      </span>
      <code>{r.kind === "same" ? r.text || " " : <For each={r.pieces}>{(p) => (p.changed ? <b>{p.text}</b> : p.text)}</For>}</code>
    </div>
  );
}
function Gap(props: { rows: Row[] }) {
  const [open, setOpen] = createSignal(false);
  return (
    <Show when={open()} fallback={<button type="button" class="diff-gap" onClick={() => setOpen(true)}>{count(props.rows.length, "equal line")}</button>}>
      <For each={props.rows}>{(r) => <Line row={r} />}</For>
    </Show>
  );
}
/** The changes between two texts, one line below the other. */
export function DiffView(props: { before: string; after: string }) {
  const rows = createMemo(() => diffLines(props.before, props.after));
  const parts = createMemo(() => {
    let at = 0;
    return hunks(rows()).map((h: Hunk) => {
      const n = "skipped" in h ? h.skipped : h.rows.length;
      const part = { gap: "skipped" in h, rows: rows().slice(at, at + n) };
      at += n;
      return part;
    });
  });
  return (
    <Show when={rows().some((r) => r.kind !== "same")} fallback={<p class="dim">The text is the same.</p>}>
      <div class="diff">
        <For each={parts()}>{(p) => (p.gap ? <Gap rows={p.rows} /> : <For each={p.rows}>{(r) => <Line row={r} />}</For>)}</For>
      </div>
    </Show>
  );
}
export function DiffCount(props: { before: string; after: string }) {
  const n = createMemo(() => countChanges(diffLines(props.before, props.after)));
  return (
    <span class="diff-count" aria-label={`${count(n().added, "line")} added, ${n().removed} removed`}>
      <b data-kind="added">+{n().added}</b> <b data-kind="removed">−{n().removed}</b>
    </span>
  );
}
