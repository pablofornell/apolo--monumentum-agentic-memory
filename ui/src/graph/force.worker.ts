import { Force, type ForceInput } from "./force";

onmessage = (e: MessageEvent<ForceInput>) => {
  const f = new Force(e.data);
  let told = performance.now();
  while (!f.done) {
    f.tick();
    if (performance.now() - told > 70 && !f.done) {
      told = performance.now();
      postMessage({ pos: f.pos.slice(), done: false });
    }
  }
  postMessage({ pos: f.pos, done: true });
};
