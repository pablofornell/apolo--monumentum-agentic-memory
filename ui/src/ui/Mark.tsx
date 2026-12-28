// The mark: one small sign that shows the time of a memory. It is the same in all lists, in the graph and in the reader.
//
//   ring   how much life is left before it leaves. It empties clockwise. No ring: it has no end.
//   core   how much it is worth now. It fades with the decay.
//   square stone: a page. An entry with a square core is a candidate: it becomes stone.
import { type JSX, Show } from "solid-js";
import type { Entry, GraphNode, NodeState, PageRow } from "../api/types";
import { clockOf, decayOf, nodeLife } from "../lib/clock";
import { lifetimesOf, now } from "../state/app";

export interface MarkData {
  kind: "entry" | "page";
  type: string;
  /** 1 to 0. `null`: no end. */
  life: number | null;
  /** 1 to 0. */
  worth: number;
  state: NodeState;
  pinned?: boolean;
  candidate?: boolean;
  protected?: boolean;
  draft?: boolean;
}
export const markOfEntry = (e: Entry): MarkData => ({
  kind: "entry", type: e.type, life: clockOf(e, now(), lifetimesOf(e.workspace)).life, worth: e.decay,
  state: e.superseded ? "superseded" : e.expired ? "expired" : "in_force", pinned: e.pinned, candidate: e.candidate,
});
export const markOfPage = (p: Pick<PageRow, "in_force" | "pinned" | "protected" | "status">): MarkData => ({
  kind: "page", type: "page", life: null, worth: 1, state: p.in_force ? "in_force" : "retired", pinned: p.pinned, protected: p.protected, draft: p.status === "draft",
});
export const markOfNode = (n: GraphNode): MarkData => ({
  kind: n.kind, type: n.kind === "page" ? "page" : n.type, life: nodeLife(n, now()),
  worth: n.kind === "page" ? 1 : decayOf(n.type, n.fresh_from, now()), state: n.state, pinned: n.pinned, candidate: n.candidate, protected: n.protected,
});

const R = 6;
const ROUND = 2 * Math.PI * R;

export function Mark(props: { of: MarkData; size?: number }): JSX.Element {
  const m = () => props.of;
  const gone = () => m().state !== "in_force";
  // A core that is worth nothing is still a point: it is there.
  const glow = () => 0.22 + 0.78 * Math.max(0, Math.min(1, m().worth));
  return (
    <svg class="mark-sign" data-type={m().type} width={props.size ?? 16} height={props.size ?? 16} viewBox="0 0 16 16" aria-hidden="true">
      <Show
        when={m().kind === "page"}
        fallback={
          <>
            <Show when={gone()}>
              <circle class="ring-gone" cx="8" cy="8" r={R} />
              <Show when={m().state === "superseded"}><path class="slash" d="M4.5 11.5l7-7" /></Show>
            </Show>
            <Show when={!gone()}>
              <Show when={m().life !== null}>
                <circle class="ring-rest" cx="8" cy="8" r={R} />
                <circle class="ring" cx="8" cy="8" r={R} transform="rotate(-90 8 8)" stroke-dasharray={`${Math.max(0.02, m().life!) * ROUND} ${ROUND}`} />
              </Show>
              <Show when={m().candidate} fallback={<circle class="core" cx="8" cy="8" r={m().life === null ? 4.2 : 2.7} opacity={glow()} />}>
                <rect class="core" x="4.5" y="4.5" width="7" height="7" />
                <circle class="ring-rest" cx="8" cy="8" r="7" />
              </Show>
            </Show>
          </>
        }
      >
        <Show when={gone() || m().draft} fallback={<rect class="core" x="4" y="4" width="8" height="8" />}>
          <rect class={gone() ? "ring-gone" : "hollow"} x="4" y="4" width="8" height="8" />
          <Show when={gone()}><path class="slash" d="M4 12l8-8" /></Show>
        </Show>
        <Show when={m().protected}><rect class="wall" x="1.5" y="1.5" width="13" height="13" /></Show>
      </Show>
      <Show when={m().pinned}><path class="pin" d="M8 0v3.4" /></Show>
    </svg>
  );
}
/** The colour of a type, for legends. */
export const Dot = (props: { type: string }) => <i class="dot" data-type={props.type} aria-hidden="true" />;

/** The text of a title fades with its worth. This is the only way that the app shows decay in text. */
export const fade = (worth: number) => ({ "--worth": String(Math.round(Math.max(0, Math.min(1, worth)) * 100) / 100) });
