// A modal window on `<dialog>`: the browser keeps the focus inside and gives it back.
import { createSignal, For, type JSX, onCleanup, onMount, Show } from "solid-js";
import { Button, IconButton } from "./controls";

export function Dialog(props: { label: string; class?: string; plain?: boolean; /** What is lost if it closes now. `null`: nothing. */ guard?(): string | null; onClose(): void; children: JSX.Element }) {
  let dialog!: HTMLDialogElement;
  let from = false;
  let alive = true;
  let asking = false;
  const shut = async () => {
    const lost = props.guard?.();
    if (asking) return;
    if (lost) {
      asking = true;
      const yes = await ask("Close without saving?", lost, "Close it");
      asking = false;
      if (!yes || !alive) return;
    }
    props.onClose();
  };
  const outside = (e: MouseEvent) => {
    const b = dialog.getBoundingClientRect();
    return e.target === dialog && (e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom);
  };
  onMount(() => {
    dialog.showModal();
    const first = dialog.querySelector<HTMLElement>("[autofocus]");
    if (first) first.focus();
    else {
      dialog.tabIndex = -1;
      dialog.focus();
    }
  });
  onCleanup(() => ((alive = false), dialog.close()));
  return (
    <dialog
      ref={dialog}
      class={`dialog ${props.class ?? ""}`}
      aria-label={props.label}
      onCancel={(e) => (e.preventDefault(), void shut())}
      // Not only `cancel`: a browser lets a page stop that one time, and then closes the dialog with all that is in it.
      onKeyDown={(e) => {
        if (e.key !== "Escape" || e.isComposing || e.defaultPrevented) return;
        e.preventDefault();
        e.stopPropagation();
        void shut();
      }}
      onClose={() => alive && !dialog.open && (dialog.showModal(), void shut())}
      // A click outside closes it, but not the end of a text selection that started inside.
      onPointerDown={(e) => (from = outside(e))}
      onClick={(e) => from && outside(e) && void shut()}
    >
      <Show when={!props.plain}>
        <header class="dialog-head">
          <h2>{props.label}</h2>
          <IconButton icon="close" label="Close" keys="Esc" onClick={() => void shut()} />
        </header>
      </Show>
      {props.children}
    </dialog>
  );
}

const [dialogs, setDialogs] = createSignal<{ draw(close: () => void): JSX.Element }[]>([]);
/** Opens a dialog from any place. `draw` gets the function that closes it. */
export function openDialog(draw: (close: () => void) => JSX.Element) {
  setDialogs((l) => [...l, { draw }]);
}
export const DialogHost = () => <For each={dialogs()}>{(d) => d.draw(() => setDialogs((l) => l.filter((x) => x !== d)))}</For>;

/** A question before something that is hard to take back. */
export const ask = (title: string, body: JSX.Element, yes: string) =>
  new Promise<boolean>((done) =>
    openDialog((close) => {
      const answer = (ok: boolean) => (close(), done(ok));
      return (
        <Dialog label={title} class="small" onClose={() => answer(false)}>
          <div class="dialog-body"><p>{body}</p></div>
          <footer class="dialog-foot">
            <Button onClick={() => answer(false)}>Cancel</Button>
            <Button solid autofocus onClick={() => answer(true)}>{yes}</Button>
          </footer>
        </Dialog>
      );
    }),
  );
