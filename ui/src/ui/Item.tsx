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

const verbOf = ({ action, items }: Activity) => {
  if (action !== "delete") return VERB[action] ?? action;
  return !items.length ? "deleted the workspace" : items.length > 1 ? "deleted" : items[0]!.startsWith("p_") ? "deleted a page" : "deleted an entry";
};
const isWhole = (a: Activity) => a.action === "delete" && !a.items.length;
/** The server gives the title of the item as the text. The link below shows it already. */
const isNamed = (a: Activity) => a.items.some((id) => index().byId.get(id)?.title === a.text);

const LISTS = new Set<Action>(["search", "context", "close"]);
const hasLink = (a: Activity) => a.items.length === 1 && !LISTS.has(a.action);
/** The height of an `ActivityLine` at a text size of 100%, with the name of its day. The same numbers are in `views.css`. */
export const lineHeight = (a: Activity, day: boolean) => (hasLink(a) ? 47 : 27) + (day ? 30 : 0);
/** An activity in one line, and its item in a second one. Long texts end with "…", so the height is always known. */
export function ActivityLine(props: { a: Activity; day?: string; last?: boolean }) {
  const a = () => props.a;
  return (
    <li class="activity brief" classList={{ quiet: QUIET.has(a().action), linked: hasLink(a()), last: props.last }}>
      <Show when={props.day}><h3 class="live-day">{props.day}</h3></Show>
      <time dateTime={new Date(a().at).toISOString()}>{clockTime(a().at)}</time>
      <i class="activity-node" aria-hidden="true" />
      <p>
        {/* The spaces are for a screen reader and for a copy: the gaps of the line come from its style. */}
        <b>{a().actor}</b>{" "}
        <span>{verbOf(a())}</span>{" "}
        <Show when={isWhole(a())}><b>{a().workspace}</b></Show>
        <Show when={a().action === "hold"}><span class="tag alert" data-tip="It waits for a person">waits</span>{" "}</Show>
        <q>{a().text && !(hasLink(a()) && isNamed(a())) ? a().text : ""}</q>{" "}
        {/* The words of a search tell more than its number of items, and there is not room for both. */}
        <Show when={a().items.length && !hasLink(a()) && !a().text}><span class="dim">{count(a().items.length, "item")}</span>{" "}</Show>
        <Show when={!workspace() && !isWhole(a())}><span class="activity-place dim">{a().workspace}</span></Show>
      </p>
      <Show when={hasLink(a())}><ItemLink id={a().items[0]!} /></Show>
    </li>
  );
}

export function ActivityRow(props: { a: Activity; session?: boolean; from?: string }) {
  const a = () => props.a;
  const many = () => a().items.length > (props.session ? 12 : 1) || (["search", "context", "close"].includes(a().action) && !props.session);
  const wholeWorkspace = () => isWhole(a());
  const named = () => !many() && isNamed(a());
  return (
    <li class="activity" classList={{ quiet: QUIET.has(a().action) }}>
      <time dateTime={new Date(a().at).toISOString()}>{props.from ?? clockTime(a().at)}</time>
      <i class="activity-node" aria-hidden="true" />
      <div>
        <p>
          <Show when={!props.session}><b>{a().actor}</b> </Show>
          {verbOf(a())}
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
