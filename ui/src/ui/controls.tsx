import { createSignal, For, type JSX, Match, Show, Switch as Cases } from "solid-js";
import type { ApiError } from "../api/client";
import { copy } from "../lib/text";
import { Icon, type IconName } from "./icons";
import { openMenu } from "./Menu";

export function Switch(props: { label: string; on: boolean; disabled?: boolean; onChange(on: boolean): void }) {
  return (
    <button type="button" class="switch" role="switch" aria-checked={props.on} aria-label={props.label} disabled={props.disabled} onClick={() => props.onChange(!props.on)}>
      <i />
    </button>
  );
}

export interface Option<T> {
  value: T;
  label: string;
  hint?: string;
}

export function Segmented<T extends string>(props: { label: string; value: T; options: Option<T>[]; onChange(v: T): void }) {
  const move = (e: KeyboardEvent & { currentTarget: HTMLElement }) => {
    const by = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!by) return;
    e.preventDefault();
    e.stopPropagation();
    const n = props.options.length;
    const at = (props.options.findIndex((o) => o.value === props.value) + by + n) % n;
    props.onChange(props.options[at]!.value);
    e.currentTarget.querySelectorAll("button")[at]?.focus();
  };
  return (
    <div class="segmented" role="radiogroup" aria-label={props.label} onKeyDown={move}>
      <For each={props.options}>
        {(o) => (
          <button type="button" role="radio" aria-checked={props.value === o.value} tabindex={props.value === o.value ? 0 : -1} data-tip={o.hint} onClick={() => props.onChange(o.value)}>
            {o.label}
          </button>
        )}
      </For>
    </div>
  );
}

/** A choice that opens a menu. `prefix` is the name of the choice, in the box. */
export function Select<T extends string>(props: { label: string; prefix?: string; value: T; options: Option<T>[]; onChange(v: T): void; class?: string; disabled?: boolean }) {
  const now = () => props.options.find((o) => o.value === props.value)?.label ?? props.value;
  const show = (at: HTMLElement) => openMenu(at, props.options.map((o) => ({ label: o.label, aside: o.hint, checked: o.value === props.value, run: () => props.onChange(o.value) })), props.label);
  return (
    <button
      type="button"
      class={`select ${props.class ?? ""}`}
      aria-haspopup="menu"
      aria-label={`${props.label}: ${now()}`}
      disabled={props.disabled}
      onClick={(e) => show(e.currentTarget)}
      onKeyDown={(e) => {
        if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
        e.preventDefault();
        show(e.currentTarget);
      }}
    >
      <Show when={props.prefix}>
        <span class="select-prefix">{props.prefix}</span>
      </Show>
      <span>{now()}</span>
      <Icon name="down" size={10} />
    </button>
  );
}

export function IconButton(props: { icon: IconName; label: string; keys?: string; on?: boolean; disabled?: boolean; class?: string; size?: number; onClick(e: MouseEvent & { currentTarget: HTMLButtonElement }): void }) {
  return (
    <button type="button" class={`icon-button ${props.class ?? ""}`} aria-label={props.label} aria-pressed={props.on} data-tip={props.label} data-keys={props.keys} disabled={props.disabled} onClick={(e) => props.onClick(e)}>
      <Icon name={props.icon} size={props.size} />
    </button>
  );
}

export function Button(props: { icon?: IconName; solid?: boolean; type?: "submit"; disabled?: boolean; autofocus?: boolean; class?: string; on?: boolean; tip?: string; onClick?(e: MouseEvent & { currentTarget: HTMLButtonElement }): void; children: JSX.Element }) {
  return (
    <button type={props.type ?? "button"} class={`button ${props.class ?? ""}`} classList={{ solid: props.solid }} aria-pressed={props.on} data-tip={props.tip} disabled={props.disabled} autofocus={props.autofocus} onClick={(e) => props.onClick?.(e)}>
      <Show when={props.icon}>{(i) => <Icon name={i()} size={13} />}</Show>
      {props.children}
    </button>
  );
}

/** Copies a text, and tells it at the same place. */
export function CopyButton(props: { text: string; label?: string; class?: string }) {
  const [state, setState] = createSignal<"" | "done" | "failed">("");
  let timer = 0;
  return (
    <button
      type="button"
      class={`copy ${props.class ?? ""}`}
      data-state={state()}
      onClick={async () => {
        setState((await copy(props.text)) ? "done" : "failed");
        clearTimeout(timer);
        timer = window.setTimeout(() => setState(""), 1600);
      }}
    >
      <Icon name={state() === "done" ? "check" : "copy"} size={12} />
      <span aria-live="polite">{state() === "done" ? "Copied" : state() === "failed" ? "Select the text and copy it" : (props.label ?? "Copy")}</span>
    </button>
  );
}

export function Field(props: { label: string; hint?: JSX.Element; error?: string | null; children: JSX.Element }) {
  return (
    <label class="field">
      <span class="label">{props.label}</span>
      {props.children}
      <Show when={props.error} fallback={<Show when={props.hint}><small>{props.hint}</small></Show>}>
        <small class="field-error" role="alert">{props.error}</small>
      </Show>
    </label>
  );
}

/** A part of a panel with an uppercase title that opens and closes. */
export function Section(props: { title: string; count?: number; closed?: boolean; aside?: JSX.Element; children: JSX.Element }) {
  const [open, setOpen] = createSignal(!props.closed);
  return (
    <section class="section">
      <h3>
        <button type="button" aria-expanded={open()} onClick={() => setOpen(!open())}>
          <span>{props.title}</span>
          <Show when={props.count !== undefined}>
            <span class="count">{props.count}</span>
          </Show>
          <Icon name="right" size={9} />
        </button>
        {props.aside}
      </h3>
      <Show when={open()}>
        <div class="section-body">{props.children}</div>
      </Show>
    </section>
  );
}

/** The sign of the app: layers that fade. It marks an empty place, and it moves while something loads. */
export const Strata = (props: { moving?: boolean }) => (
  <i class="strata" classList={{ moving: props.moving }} aria-hidden="true">
    <i /><i /><i /><i />
  </i>
);
export function Empty(props: { title: string; children?: JSX.Element; action?: JSX.Element }) {
  return (
    <div class="empty">
      <Strata />
      <h2>{props.title}</h2>
      <Show when={props.children}>
        <p>{props.children}</p>
      </Show>
      {props.action}
    </div>
  );
}
export function Failure(props: { error: ApiError; retry?(): void }) {
  return (
    <div class="empty failure" role="alert">
      <Icon name="warning" size={18} />
      <h2>{props.error.message}</h2>
      <Show when={props.error.hint}>
        <p>{props.error.hint}</p>
      </Show>
      <Show when={props.retry}>
        <Button onClick={() => props.retry!()}>Try again</Button>
      </Show>
    </div>
  );
}
export const Loading = () => (
  <div class="loading" role="status" aria-label="Loading">
    <Strata moving />
  </div>
);
/** Loading, error, then the data. If old data is there, a failed read does not remove it. */
export function Load<T extends object>(props: { q: { readonly data: T | undefined; readonly error: ApiError | null; refresh(): void }; children(data: () => T): JSX.Element }) {
  return (
    <Cases fallback={<Loading />}>
      <Match when={props.q.data}>{(d) => props.children(d as () => T)}</Match>
      <Match when={props.q.error}>{(e) => <Failure error={e()} retry={props.q.refresh} />}</Match>
    </Cases>
  );
}
export const Hits = (props: { parts: { text: string; hit: boolean }[] }) => <For each={props.parts}>{(p) => (p.hit ? <mark>{p.text}</mark> : p.text)}</For>;
