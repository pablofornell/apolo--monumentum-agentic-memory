// Line icons on a 16 px grid. One stroke, square joins.
import type { JSX } from "solid-js";

const paths = {
  home: "M2 3.5h12v4H2zM2 10.5h12M4 13.5h8",
  graph: "M5.5 4a2 2 0 1 1-4 0 2 2 0 0 1 4 0zM14.5 6a2 2 0 1 1-4 0 2 2 0 0 1 4 0zM9 12.5a2 2 0 1 1-4 0 2 2 0 0 1 4 0zM5.4 4.5l5.1 1M4.3 5.8l2 4.9M11.4 7.6L8.2 11",
  knowledge: "M2.5 2.5h11v11h-11zM5 6h6M5 8.5h6M5 11h3.5",
  journal: "M2 4h1M5.5 4H14M2 8h1M5.5 8H14M2 12h1M5.5 12h5",
  review: "M8 2v12M2 5h3.5M3.75 3.25v3.5M10.5 5H14M2 11h3.5M10.5 11H14",
  sessions: "M2 13.5h12M3.5 13V9M6.5 13V4M9.5 13V7M12.5 13V2.5",
  health: "M1.5 8.5h3l2-5 3 9 2-4h3",
  agents: "M3 5.5h10v7H3zM8 5.5V3M6 8.5v1M10 8.5v1M1.5 8v2.5M14.5 8v2.5",
  settings: "M2 4.5h6M12 4.5h2M2 11.5h2M8 11.5h6M8 2.5h4v4H8zM4 9.5h4v4H4z",
  search: "M11 11l3.5 3.5M12 7A5 5 0 1 1 2 7a5 5 0 0 1 10 0z",
  plus: "M8 2.5v11M2.5 8h11",
  minus: "M2.5 8h11",
  close: "M3.5 3.5l9 9M12.5 3.5l-9 9",
  right: "M6 3.5L10.5 8 6 12.5",
  down: "M3.5 6L8 10.5 12.5 6",
  back: "M7 3.5L2.5 8 7 12.5M2.5 8h11",
  more: "M3 8h.01M8 8h.01M13 8h.01",
  edit: "M3 13l.8-3.2L11 2.6l2.4 2.4-7.2 7.2zM9.5 4.1l2.4 2.4",
  pin: "M5.5 2.5h5M6.5 2.5v4L4 9.5h8L9.5 6.5v-4M8 9.5V14",
  shield: "M8 1.8l5.2 2v4c0 3.2-2.2 5.4-5.2 6.5-3-1.1-5.2-3.3-5.2-6.5v-4z",
  check: "M3 8.5l3.3 3.3L13 4.5",
  verified: "M8 1.8a6.2 6.2 0 1 0 0 12.4A6.2 6.2 0 0 0 8 1.8zM5.2 8.2l2 2 3.6-4.2",
  clock: "M8 1.8a6.2 6.2 0 1 0 0 12.4A6.2 6.2 0 0 0 8 1.8zM8 4.5V8l2.3 1.6",
  history: "M3 8a5.3 5.3 0 1 0 1.6-3.8L2.5 6M2.5 2.5V6H6M8 5v3.3l2.2 1.5",
  undo: "M5.5 3L2.5 6l3 3M2.5 6h7a4 4 0 0 1 0 8H6",
  copy: "M5.5 5.5H14V14H5.5zM10.5 5.5V2H2v8.5h3.5",
  external: "M9 2.5h4.5V7M13.5 2.5L7.5 8.5M11.5 9.5v4h-9v-9h4",
  link: "M6.5 9.5l3-3M7 4.5L8.5 3a3 3 0 0 1 4.5 4.5L11.5 9M4.5 7L3 8.5A3 3 0 0 0 7.5 13L9 11.5",
  fit: "M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10",
  filter: "M2 3.5h12L9.5 8.5v5l-3-1.5V8.5z",
  list: "M2 4h12M2 8h12M2 12h7",
  trash: "M2.5 4.5h11M6 4.5V2.5h4v2M4 4.5l.6 9h6.8l.6-9M6.8 7v4M9.2 7v4",
  retire: "M2.5 3h11v3h-11zM3.5 6v7.5h9V6M6.5 9h3",
  correct: "M2.5 3h11v8H8l-3 2.8V11H2.5zM8 5v2.6M8 9.2h.01",
  context: "M2 3h12v10H2zM10 3v10M11.5 5.5h1M11.5 7.5h1",
  warning: "M8 2.5L14.5 13.5h-13zM8 6.5v3.5M8 12h.01",
  eye: "M1.5 8C3 5 5.3 3.5 8 3.5S13 5 14.5 8C13 11 10.7 12.5 8 12.5S3 11 1.5 8zM10 8a2 2 0 1 1-4 0 2 2 0 0 1 4 0z",
} as const;
export type IconName = keyof typeof paths;

export function Icon(props: { name: IconName; size?: number; class?: string }): JSX.Element {
  return (
    <svg class={`icon ${props.class ?? ""}`} width={props.size ?? 14} height={props.size ?? 14} viewBox="0 0 16 16" aria-hidden="true">
      <path d={paths[props.name]} stroke-width={props.name === "more" ? 2 : undefined} />
    </svg>
  );
}

/** A stone on three layers that fade: what stays, and what sinks. */
export const Logo = (props: { size?: number }) => (
  <svg class="logo" width={props.size ?? 18} height={props.size ?? 18} viewBox="0 0 18 18" aria-hidden="true">
    <path d="M1 1h16v8H1z" />
    <path d="M1 11h16v1.5H1z" opacity=".72" />
    <path d="M1 13.8h16v1.5H1z" opacity=".42" />
    <path d="M1 16.5h16V18H1z" opacity=".2" />
  </svg>
);
export const Wordmark = () => (
  <span class="wordmark" aria-label="Monumentum">
    <b>monu</b>mentum
  </span>
);
