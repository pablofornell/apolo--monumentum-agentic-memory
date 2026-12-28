// The Markdown editor. CodeMirror is in this file only, and it loads with the first edit.
import { autocompletion, closeBrackets, type CompletionContext, completionKeymap } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab, isolateHistory } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { drawSelection, EditorView, keymap, placeholder } from "@codemirror/view";
import { tags as t } from "@lezer/highlight";
import { onCleanup, onMount } from "solid-js";
import { match } from "../lib/fuzzy";

export interface Target {
  address: string;
  title: string;
}
const look = HighlightStyle.define([
  { tag: t.heading, fontWeight: "650" },
  { tag: t.strong, fontWeight: "650" },
  { tag: t.emphasis, fontStyle: "italic" },
  { tag: t.strikethrough, textDecoration: "line-through" },
  { tag: [t.monospace, t.url], fontFamily: "var(--mono)", fontSize: "0.92em" },
  { tag: [t.processingInstruction, t.contentSeparator, t.url, t.labelName], color: "var(--dim)" },
  { tag: t.link, textDecoration: "underline", textDecorationColor: "var(--hair)", textUnderlineOffset: "3px" },
  { tag: t.quote, color: "var(--dim)" },
]);
const theme = EditorView.theme({
  "&": { fontSize: "var(--text-md)", backgroundColor: "transparent", color: "var(--ink)" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: "var(--font)", lineHeight: "1.65" },
  ".cm-content": { padding: "14px 0", caretColor: "var(--ink)" },
  ".cm-line": { padding: "0 16px" },
  ".cm-cursor": { borderLeftColor: "var(--ink)", borderLeftWidth: "1.5px" },
  "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground": { backgroundColor: "color-mix(in srgb, var(--ink) 20%, transparent)" },
  ".cm-placeholder": { color: "var(--dim)" },
  ".cm-tooltip": { border: "1px solid var(--hair)", backgroundColor: "var(--bg)", borderRadius: "4px", padding: "4px" },
  ".cm-tooltip.cm-tooltip-autocomplete > ul": { fontFamily: "var(--font)", fontSize: "var(--text-sm)", maxHeight: "260px" },
  ".cm-tooltip.cm-tooltip-autocomplete > ul > li": { padding: "5px 8px", borderRadius: "2px" },
  ".cm-tooltip.cm-tooltip-autocomplete > ul > li[aria-selected]": { backgroundColor: "var(--ink)", color: "var(--bg)" },
  ".cm-completionDetail": { fontStyle: "normal", opacity: "0.65", marginLeft: "12px", fontFamily: "var(--mono)", fontSize: "0.9em" },
  ".cm-completionMatchedText": { textDecoration: "none", fontWeight: "650" },
});

/** `before`: the text that `value` replaced. The change is one step in the history, so Ctrl Z gives it back. */
export default function Editor(props: { value: string; before?: string | null; label: string; hint?: string; targets(): Target[]; onChange(v: string): void; onSave(): void }) {
  let box!: HTMLDivElement;
  onMount(() => {
    let started = false;
    const links = (c: CompletionContext) => {
      const open = c.matchBefore(/\[\[[^[\]\n]*$/);
      if (!open) return null;
      const typed = open.text.slice(2);
      const after = c.state.sliceDoc(c.pos, c.pos + 2) === "]]";
      const options = props
        .targets()
        .map((x) => ({ x, score: Math.max(match(typed, x.address)?.score ?? -1, match(typed, x.title)?.score ?? -1) }))
        .filter((o) => o.score >= 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, 40)
        .map(({ x }) => ({
          label: x.title,
          detail: x.address,
          apply(view: EditorView, _: unknown, from: number, to: number) {
            const end = after ? to + 2 : to;
            view.dispatch({ changes: { from, to: end, insert: `${x.address}]]` }, selection: { anchor: from + x.address.length + 2 }, userEvent: "input.complete" });
          },
        }));
      return { from: open.from + 2, options, filter: false };
    };
    const view = new EditorView({
      parent: box,
      state: EditorState.create({
        doc: props.before ?? props.value,
        extensions: [
          history(),
          drawSelection(),
          EditorView.lineWrapping,
          EditorView.contentAttributes.of({ "aria-label": props.label, spellcheck: "true" }),
          markdown({ base: markdownLanguage, addKeymap: true }),
          syntaxHighlighting(look),
          closeBrackets(),
          autocompletion({ override: [links], icons: false }),
          placeholder(props.hint ?? ""),
          theme,
          keymap.of([{ key: "Mod-s", run: () => (props.onSave(), true) }, { key: "Mod-Enter", run: () => (props.onSave(), true) }, ...completionKeymap, ...historyKeymap, ...defaultKeymap.filter((k) => k.key !== "Mod-Enter")]),
          // Tab indents only in a list: in other places it moves the focus, so the keyboard can leave the editor.
          keymap.of([{ key: "Tab", run: (v) => /^\s*([-*+]|\d+\.)\s/.test(v.state.doc.lineAt(v.state.selection.main.head).text) && indentWithTab.run!(v) }]),
          EditorView.updateListener.of((u) => started && u.docChanged && props.onChange(u.state.doc.toString())),
        ],
      }),
    });
    if (props.before != null && props.before !== props.value) view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: props.value }, annotations: isolateHistory.of("full") });
    started = true;
    // It loads late: never take the focus from a field where the person already writes.
    if (!document.activeElement || !/^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName)) view.focus();
    onCleanup(() => view.destroy());
  });
  return <div ref={box} class="editor" />;
}
