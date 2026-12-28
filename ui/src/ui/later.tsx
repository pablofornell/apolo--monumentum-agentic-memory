// Parts of the interface that load when they are needed. The server can be away at that moment, so a load can fail.
import { type Component, createComponent, createEffect, ErrorBoundary, type JSX, lazy, on } from "solid-js";
import { link } from "../state/app";
import { Button } from "./controls";

/** As `lazy` of Solid, but a load that failed is forgotten: the next look loads it again. */
export function later<P extends object>(load: () => Promise<{ default: Component<P> }>): Component<P> {
  let part: Component<P> | undefined;
  return (props) =>
    createComponent(
      (part ??= lazy(() =>
        load().catch((e) => {
          part = undefined;
          throw e;
        }),
      ) as Component<P>),
      props,
    );
}

const isLoad = (e: unknown) => /dynamically imported module|importing a module script/i.test(String(e));
let failures = 0;
/** Keeps an error inside one part. The error goes away when `of` changes, for example with the next view. */
export const Guard = (props: { of: unknown; children: JSX.Element }) => (
  <ErrorBoundary
    fallback={(e, reset) => {
      createEffect(on(() => props.of, reset, { defer: true }));
      // Some browsers remember a failed load of a module until the page loads again. Texts in work are kept as drafts.
      const again = () => (isLoad(e) && ++failures > 1 && link() === "live" ? location.reload() : reset());
      return (
        <div class="empty failure" role="alert">
          <h2>This view has an error</h2>
          <p>{isLoad(e) ? "The server did not send it. Check that Monumentum is running." : String(e)}</p>
          <Button onClick={again}>Try again</Button>
        </div>
      );
    }}
  >
    {props.children}
  </ErrorBoundary>
);
