// The door: which memory, and with which key?
import { createEffect, createSignal, onCleanup, Show } from "solid-js";
import { backoff } from "../api/events";
import { isDesktop } from "../desktop";
import { hostOf, whyNot } from "../lib/server";
import { connect, connectError, endpoint, openLocal, pageBase, phase, remote, savedServer, setConnectError } from "../state/app";
import { Button, Field, Strata } from "../ui/controls";
import { Logo, Wordmark } from "../ui/icons";
import { ServerForm } from "./ServerForm";

/** The server can come back at any time: tries again by itself, less and less often. It gives the seconds until then. */
function useRetry(when: () => boolean, run: () => Promise<unknown>) {
  const [wait, setWait] = createSignal(0);
  let tries = 0;
  let timer = 0;
  createEffect(() => {
    clearInterval(timer);
    if (!when()) return;
    const at = Date.now() + Math.max(2000, backoff(++tries));
    const tick = () => {
      setWait(Math.max(0, Math.ceil((at - Date.now()) / 1000)));
      if (Date.now() >= at) (clearInterval(timer), void run());
    };
    tick();
    timer = window.setInterval(tick, 250);
  });
  onCleanup(() => clearInterval(timer));
  return { wait, reset: () => (tries = 0) };
}
/** The server is away, or a proxy in front of it says so. */
const away = () => connectError()?.code === "offline" || (connectError()?.status ?? 0) >= 500;

export const Connect = () => (
  <main class="door">
    <div class="door-box">
      <div class="door-name"><Logo size={30} /><Wordmark /></div>
      <Show when={isDesktop} fallback={<Show when={phase() === "connect"} fallback={<Strata moving />}><BrowserDoor /></Show>}><DesktopDoor /></Show>
    </div>
  </main>
);

function BrowserDoor() {
  const [key, setKey] = createSignal(endpoint()?.key ?? "");
  const [busy, setBusy] = createSignal(false);
  const run = async () => {
    if (busy() || !key().trim()) return;
    setBusy(true);
    await connect({ base: pageBase, key: key() });
    setBusy(false);
  };
  const retry = useRetry(() => away() && !busy() && !!key().trim(), run);
  return (
    <>
      <Show when={connectError()} fallback={<p class="door-lead">A shared memory for agents. Type the key of this server, or open the link that <code>monumentum serve</code> prints.</p>}>
        {(e) => (
          <p class="door-error" role="alert">
            <b>{e().code === "unauthorized" ? "The key is not correct." : e().code === "forbidden" ? "This is the key of an agent." : e().message}</b>{" "}
            {e().code === "unauthorized" ? "Copy it again, or use the link that monumentum serve prints." : e().code === "forbidden" ? "People need the key of a person." : e().hint}
            <Show when={away()}> {busy() ? "Trying…" : retry.wait() > 0 ? `The next try is in ${retry.wait()} s.` : "It tries again now."}</Show>
          </p>
        )}
      </Show>
      <form onSubmit={(e) => (e.preventDefault(), retry.reset(), void run())}>
        <p class="door-server"><span class="label">Server</span><span class="mono">{location.origin + pageBase}</span></p>
        <Field label="Key"><input class="input mono" type="password" autofocus value={key()} onInput={(e) => setKey(e.currentTarget.value)} placeholder="mm_…" autocomplete="current-password" spellcheck={false} /></Field>
        <Button solid type="submit" disabled={busy() || !key().trim()}>{away() ? "Try now" : "Open"}</Button>
      </form>
    </>
  );
}

/** The window shows it when the chosen memory does not open: a different server, or the one of this computer. */
function DesktopDoor() {
  const [busy, setBusy] = createSignal(false);
  /** A person changes the form: do not open the old server under their hands. */
  const [touched, setTouched] = createSignal(false);
  const again = async () => {
    const { base, key } = savedServer();
    if (!base || !key) return;
    setBusy(true);
    await connect({ base, key }, true);
    setBusy(false);
  };
  const retries = () => phase() === "connect" && remote() !== null && away() && !touched() && !!savedServer().key;
  const retry = useRetry(() => retries() && !busy(), again);
  const local = async () => {
    setBusy(true);
    await openLocal().catch(setConnectError);
    setBusy(false);
  };
  const why = () => {
    const e = connectError();
    if (!e) return remote() ? { title: "The key of this server is not saved.", hint: "Type it to open the server." } : null;
    return e.code === "local" || !remote() ? { title: e.message, hint: e.hint ?? "" } : whyNot(e, remote()!);
  };
  return (
    <>
      <Show when={phase() === "connect"} fallback={<><Strata moving /><Show when={remote()}>{(b) => <p class="door-lead">Opening {hostOf(b())}</p>}</Show></>}>
        <Show when={why()}>
          {(w) => (
            <p class="door-error" role="alert">
              <Show when={remote() && connectError()?.code !== "local"}><span class="mono">{hostOf(remote()!)}</span><br /></Show>
              <b>{w().title}</b> {w().hint}
              <Show when={retries()}> {busy() ? "Trying…" : `The next try is in ${retry.wait()} s.`}</Show>
            </p>
          )}
        </Show>
      </Show>
      <Show when={phase() === "connect" || remote()}><Button solid onClick={() => void local()}>Open the memory of this computer</Button></Show>
      <Show when={phase() === "connect"}>
        <p class="door-lead">{remote() ? "Or change the address or the key." : "Or open a different server."}</p>
        <ServerForm start={savedServer()} onTouch={() => setTouched(true)} />
      </Show>
    </>
  );
}
