// The address of a different server, as a person types or pastes it.

const LOOPBACK = /^(localhost|.+\.localhost|127(\.\d+){3}|\[::1\])$/i;

/** `null`: this is not an address. The link that `monumentum serve` prints also has the key in it. */
export function readAddress(text: string): { base: string; key: string | null } | null {
  const t = text.trim();
  if (!t) return null;
  let u: URL;
  try {
    u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : `http://${t}`);
  } catch {
    return null;
  }
  if (!/^https?:$/.test(u.protocol) || !u.hostname || u.username || u.password) return null;
  return { base: u.origin + u.pathname.replace(/\/+$/, ""), key: /[#&]key=([^&]+)/.exec(u.hash)?.[1] ?? null };
}
export const hostOf = (base: string) => base.replace(/^https?:\/\//i, "");
const isLoopback = (base: string) => LOOPBACK.test(new URL(base).hostname);
/** Others in the network can read what goes to this address. */
export const isOpenText = (base: string) => /^http:/i.test(base) && !isLoopback(base);

/** Why a server did not open, and what a person can do. */
export function whyNot(e: { code: string; message: string; hint: string | null }, base: string): { title: string; hint: string } {
  if (e.code === "unauthorized") return { title: "The key is not correct.", hint: "Copy it again, or make a new key on that server." };
  if (e.code === "forbidden") return { title: "This is the key of an agent.", hint: "People need the key of a person." };
  if (e.code === "bad_answer" || e.code === "not_found") return { title: "This address does not answer as Monumentum.", hint: "Check the address. A proxy in front of the server can also cause this." };
  if (e.code !== "offline") return { title: e.message, hint: e.hint ?? "" };
  const more = isLoopback(base) ? "" : /^https:/i.test(base) ? " Its certificate must be valid." : " Without --bind, it answers only to its own computer.";
  return { title: "The server does not answer.", hint: `Check the address, and that Monumentum is running there.${more}` };
}
