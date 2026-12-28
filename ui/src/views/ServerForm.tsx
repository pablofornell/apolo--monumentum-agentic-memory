// The address and the key of a different server (desktop only). It tests the server before anything changes.
import { createSignal, Show } from "solid-js";
import { ApiError, type Endpoint } from "../api/client";
import { hostOf, isOpenText, readAddress, whyNot } from "../lib/server";
import { endpoint, openServer, remote } from "../state/app";
import { Button, Field } from "../ui/controls";
import { toast } from "../ui/Toasts";

export const OPEN_TEXT = "The connection is not encrypted: others in the network can read the key and the texts. Use https if you can.";

export function ServerForm(props: { start: Partial<Endpoint>; focus?: boolean; onTouch?(): void }) {
  const [base, setBase] = createSignal(props.start.base ?? "");
  const [key, setKey] = createSignal(props.start.key ?? "");
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<{ title: string; hint: string } | null>(null);
  const address = () => readAddress(base());
  const touch = () => (setError(null), props.onTouch?.());
  /** The server that is open now, with the same key: there is nothing to do. */
  const same = () => remote() !== null && endpoint()?.base === address()?.base && endpoint()?.key === key().trim() && !props.onTouch;
  // A key belongs to one server: it never goes to the address of a different one.
  const originOf = (text: string) => {
    const a = readAddress(text);
    return a && new URL(a.base).origin;
  };
  let owner = props.start.key ? originOf(props.start.base ?? "") : null;
  /** The key of the address before, if the person comes back to it. */
  const [parked, setParked] = createSignal<{ origin: string; key: string } | null>(null);
  const typeBase = (text: string) => {
    touch();
    const link = readAddress(text);
    // The link of `monumentum serve` has both.
    if (link?.key) return (owner = originOf(link.base)), setParked(null), setBase(link.base), void setKey(link.key);
    setBase(text);
    const origin = originOf(text);
    const old = parked();
    if (key() && owner && origin !== owner) (setParked({ origin: owner, key: key() }), setKey(""));
    else if (!key() && old && origin === old.origin) ((owner = old.origin), setKey(old.key), setParked(null));
  };
  const typeKey = (text: string) => {
    touch();
    setParked(null);
    setKey(text);
    owner = originOf(base());
  };
  const send = async (e: SubmitEvent) => {
    e.preventDefault();
    touch();
    const at = address();
    if (busy() || !key().trim()) return;
    if (!at) return void setError({ title: "This is not an address.", hint: "For example http://192.168.1.10:4748 or https://memory.example.org" });
    setBusy(true);
    owner = new URL(at.base).origin;
    try {
      const saved = await openServer({ base: at.base, key: key() });
      toast(!remote() ? "The memory of this computer is open." : saved ? `${hostOf(at.base)} is open.` : `${hostOf(at.base)} is open. Its key is not saved, because it can be the owner key of this computer. The next start asks for it.`);
    } catch (x) {
      setError(whyNot(x instanceof ApiError ? x : new ApiError("internal", String(x)), at.base));
    }
    setBusy(false);
  };
  return (
    <form class="server-form" onSubmit={send}>
      <Field label="Server"><input class="input mono" autofocus={props.focus} value={base()} onInput={(e) => typeBase(e.currentTarget.value)} placeholder="https://memory.example.org" autocomplete="url" spellcheck={false} /></Field>
      <Field label="Key"><input class="input mono" type="password" value={key()} onInput={(e) => typeKey(e.currentTarget.value)} placeholder="mm_…" autocomplete="off" spellcheck={false} /></Field>
      <Show when={parked() && !key()}><p class="hint">The old key is for {hostOf(parked()!.origin)}. Type the key of this server.</p></Show>
      <Show when={address() && isOpenText(address()!.base) && !same()}><p class="hint">{OPEN_TEXT}</p></Show>
      <Show when={error()}>{(e) => <p class="form-error" role="alert"><b>{e().title}</b> {e().hint}</p>}</Show>
      <Button type="submit" disabled={busy() || !base().trim() || !key().trim() || same()}>{busy() ? "Testing…" : "Open this server"}</Button>
    </form>
  );
}
