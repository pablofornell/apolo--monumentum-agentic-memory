import { render } from "solid-js/web";
import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/shell.css";
import "./styles/views.css";
import "./styles/scale.css";
import { bindExternalLinks } from "./desktop";
import { start } from "./state/app";
import { openWindow } from "./state/opening";
import { applySettings } from "./state/settings";
import { SizeNote } from "./ui/SizeNote";
import { Shell } from "./views/Shell";

bindExternalLinks();
const opened = openWindow();
render(() => {
  applySettings();
  return (
    <>
      <Shell />
      <SizeNote />
    </>
  );
}, document.getElementById("app")!);
void start().finally(opened);
