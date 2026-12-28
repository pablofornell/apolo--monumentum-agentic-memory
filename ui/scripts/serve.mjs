// Serves the mock build with the rules of a strict server: something that breaks them shows it here first.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";

const MOCK = new URL("../dist-mock/", import.meta.url).pathname;
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".woff2": "font/woff2" };
const CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; connect-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'";
/** `connect`: the rule of a different place, for example the desktop window. */
export async function serve(root = MOCK, connect = "connect-src 'self'") {
  const server = createServer(async (q, a) => {
    const path = normalize(decodeURIComponent(new URL(q.url, "http://x").pathname)).replace(/\/$/, "/index.html");
    try {
      const body = await readFile(join(root, path));
      a.writeHead(200, { "Content-Type": TYPES[extname(path)] ?? "application/octet-stream", "Content-Security-Policy": CSP.replace("connect-src 'self'", connect) }).end(body);
    } catch {
      a.writeHead(404).end();
    }
  }).listen(0);
  await new Promise((r) => server.once("listening", r));
  return { base: `http://127.0.0.1:${server.address().port}/`, close: () => server.close() };
}
