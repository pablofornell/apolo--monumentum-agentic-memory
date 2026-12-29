import { For } from "solid-js";
import type { Range } from "../lib/fuzzy";

/** The letters that match are bold, as `monu` in the wordmark. */
export function Found(props: { text: string; ranges: Range[] }) {
  const parts = () => {
    const out: { text: string; bold: boolean }[] = [];
    let at = 0;
    for (const [a, b] of props.ranges) {
      out.push({ text: props.text.slice(at, a), bold: false }, { text: props.text.slice(a, b), bold: true });
      at = b;
    }
    return [...out, { text: props.text.slice(at), bold: false }].filter((p) => p.text);
  };
  return <For each={parts()}>{(p) => (p.bold ? <b>{p.text}</b> : p.text)}</For>;
}
