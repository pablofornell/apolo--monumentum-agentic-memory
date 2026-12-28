import { type ComponentProps, Suspense } from "solid-js";
import { excerpt } from "../lib/markdown-text";
import { later } from "./later";

const View = later(() => import("./MarkdownView"));
/** The renderer loads with the first text. Until then, the words are there without a form. */
export const Markdown = (props: ComponentProps<typeof View>) => (
  <Suspense fallback={<p class="prose dim">{excerpt(props.text, 400)}</p>}>
    <View {...props} />
  </Suspense>
);
