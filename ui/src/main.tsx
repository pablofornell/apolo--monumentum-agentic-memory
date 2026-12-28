import { render } from "solid-js/web";
import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/shell.css";
import "./styles/views.css";
import { bindExternalLinks } from "./desktop";
import { start } from "./state/app";
import { applySettings } from "./state/settings";
import { Shell } from "./views/Shell";

bindExternalLinks();
render(() => {
  applySettings();
  return <Shell />;
}, document.getElementById("app")!);
void start();
