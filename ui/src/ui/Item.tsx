// Small pieces that many views share: a link to an item, the words of an activity, a list beside a detail.
import { createMemo, For, type JSX, Show } from "solid-js";
import type { Action, Activity } from "../api/types";
import { clockTime } from "../lib/time";
import { count } from "../lib/text";
import { plainTitle } from "../lib/markdown-text";
import { hrefOf, index, workspace } from "../state/app";
import { Mark, markOfNode } from "./Mark";

/** The mark and the title of any entry or page. Without data it shows the id: an old id can be gone. */
export function ItemLink(props: { id: string; title?: string | null; class?: string; plain?: boolean }) {
  const node = createMemo(() => index().byId.get(props.id));
  /** An entry or a page that is not in the index and has no title: somebody deleted it, and its link goes nowhere. */
  const gone = () => !node() && !props.title && index().ready && /^[ep]_/.test(props.id);
  return (
    <Show when={!gone()} fallback={<span class={`item-link gone ${props.class ?? ""}`}><span>{props.id}</span></span>}>
      <a class={`item-link ${props.class ?? ""}`} href={hrefOf(props.id)}>
        <Show when={!props.plain && node()}>{(n) => <Mark of={markOfNode(n())} size={14} />}</Show>
        <span>{plainTitle(node()?.title ?? props.title ?? props.id)}</span>
      </a>
    </Show>
  );
}

/** A text of the server. The ids in it become links with the title. */
export const WithIds = (props: { text: string }) => (
  <For each={props.text.split(/`?\b([epcs]_[0-9a-z]{10})\b`?/)}>{(part, i) => (i() % 2 ? <ItemLink id={part} plain /> : part)}</For>
);

const VERB: Record<Action, string> = {
  open: "opened a session", close: "closed a session", search: "searched", read: "read", context: "got the context", save: "saved", revise: "revised", repeat: "repeated",
  change: "changed", hold: "proposed", approve: "approved", reject: "rejected", undo: "took back", correct: "corrected", mark: "marked", delete: "deleted",
};
/** Actions that change the memory are strong, the others are quiet. */
const QUIET = new Set<Action>(["open", "close", "search", "read", "context"]);

export function ActivityRow(props: { a: Activity; session?: boolean; from?: string }) {
  const a = () => props.a;
  const many = () => a().items.length > (props.session ? 12 : 1) || (["search", "context", "close"].includes(a().action) && !props.session);
  const verb = () => {
    const { action, items } = a();
    if (action !== "delete") return VERB[action] ?? action;
    return !items.length ? "deleted the workspace" : items.length > 1 ? "deleted" : items[0]!.startsWith("p_") ? "deleted a page" : "deleted an entry";
  };
  const wholeWorkspace = () => a().action === "delete" && !a().items.length;
  /** The server gives the title of the item as the text. The link below shows it already. */
  const named = () => !many() && a().items.some((id) => index().byId.get(id)?.title === a().text);
  return (
    <li class="activity" classList={{ quiet: QUIET.has(a().action) }}>
      <time dateTime={new Date(a().at).toISOString()}>{props.from ?? clockTime(a().at)}</time>
      <i class="activity-node" aria-hidden="true" />
      <div>
        <p>
          <Show when={!props.session}><b>{a().actor}</b> </Show>
          {verb()}
          <Show when={wholeWorkspace()}> <b>{a().workspace}</b></Show>
          <Show when={a().action === "hold"}><span class="tag alert">waits for a person</span></Show>
          <Show when={a().text && !named()}> <q>{a().text}</q></Show>
          <Show when={a().items.length && many()}><span class="dim"> · {count(a().items.length, "item")}</span></Show>
          <Show when={!props.session && !workspace() && !wholeWorkspace()}><span class="dim"> · {a().workspace}</span></Show>
        </p>
        <Show when={a().items.length && !many()}>
          <div class="activity-items"><For each={a().items}>{(id) => <ItemLink id={id} />}</For></div>
        </Show>
      </div>
    </li>
  );
}

/** A list at the left and one item at the right. On a narrow window only one of them is in view. */
export function Split(props: { list: JSX.Element; detail: JSX.Element; open: boolean; class?: string }) {
  return (
    <div class={`split ${props.class ?? ""}`} classList={{ "has-detail": props.open }}>
      <div class="split-list">{props.list}</div>
      <div class="split-detail">{props.detail}</div>
    </div>
  );
}
export const Bar = (props: { title: string; count?: string; children?: JSX.Element }) => (
  <header class="bar">
    <h1>{props.title}</h1>
    <Show when={props.count}><span class="count">{props.count}</span></Show>
    <span class="bar-space" />
    {props.children}
  </header>
);
export const Fact = (props: { name: string; children: JSX.Element }) => (
  <div class="fact"><dt>{props.name}</dt><dd>{props.children}</dd></div>
);
