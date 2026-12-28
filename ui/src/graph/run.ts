import { Force, type ForceInput } from "./force";

/** Runs the layout beside the interface. If the window cannot start a worker, it runs here in short parts. */
export function runForce(input: ForceInput, on: (pos: Float32Array, done: boolean) => void): () => void {
  let stopped = false;
  let worker: Worker | null = null;
  let heard = false;
  const here = () => {
    if (stopped) return;
    const f = new Force(input);
    const part = () => {
      if (stopped) return;
      const end = performance.now() + 9;
      while (!f.done && performance.now() < end) f.tick();
      on(f.done ? f.pos : f.pos.slice(), f.done);
      if (!f.done) requestAnimationFrame(part);
    };
    part();
  };
  try {
    worker = new Worker(new URL("./force.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (e: MessageEvent<{ pos: Float32Array; done: boolean }>) => {
      heard = true;
      if (!stopped) on(e.data.pos, e.data.done);
      if (e.data.done) worker?.terminate();
    };
    worker.onerror = () => {
      worker?.terminate();
      if (!heard) here();
    };
    worker.postMessage(input);
  } catch {
    here();
  }
  return () => {
    stopped = true;
    worker?.terminate();
  };
}
