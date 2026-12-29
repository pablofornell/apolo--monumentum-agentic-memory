// The splash of the desktop app. It has no framework, no state of the app and no commands: only a picture and a clock.
import { createGround } from "./ground";

const root = document.documentElement;
// The banner is black, so the minerals are those of the dark ground, also when the person works on marble.
root.dataset.ground = "basalt";
document.querySelector(".version")!.textContent = new URLSearchParams(location.search).get("v") ?? "";
setTimeout(() => (document.querySelector(".status")!.textContent = "Opening the memory. This start takes longer than usual."), 8000);
// The menu of the web view has nothing for a banner.
addEventListener("contextmenu", (e) => e.preventDefault());

const canvas = document.querySelector("canvas")!;
const styles = getComputedStyle(root);
const ground = createGround(canvas, (type) => styles.getPropertyValue(`--t-${type}`).trim());
const still = root.dataset.motion === "reduced" || matchMedia("(prefers-reduced-motion: reduce)").matches;

const resize = () => {
  // WebKit on Linux gives the text size of the system to the page, and does not count it in `devicePixelRatio`.
  const text = innerWidth > 0 ? outerWidth / innerWidth : 1;
  const ratio = Math.min(2.5, Math.max(devicePixelRatio, Math.min(2, text * devicePixelRatio || 1)));
  canvas.width = Math.max(1, Math.round(innerWidth * ratio));
  canvas.height = Math.max(1, Math.round(innerHeight * ratio));
  ground.draw();
};
/** The moment of the still picture, in seconds: all is in its place, an entry comes up and a page forms. */
const STILL = 2.35;
if (still) for (let t = 0; t < STILL; t += 1 / 30) ground.step(1 / 30);
resize();
addEventListener("resize", resize);

if (!still) {
  let last = performance.now();
  const frame = (now: number) => {
    requestAnimationFrame(frame); // first, so that one bad picture does not stop the film
    // The film follows the clock also where frames are slow. Only a long stop is cut.
    ground.step(Math.min(0.25, Math.max(0, now - last) / 1000));
    last = Math.max(last, now);
    ground.draw();
  };
  requestAnimationFrame(frame);
}
