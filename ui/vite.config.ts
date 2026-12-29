import solid from "vite-plugin-solid";
import { defineConfig } from "vitest/config";

// `npm run dev` proxies the API to a local `monumentum serve`. Open `/?mock` to work without a server.
// `--mode mock` builds the interface with the mock in it, for the screenshots. The normal build never has it.
export default defineConfig({
  plugins: [solid()],
  base: "./",
  build: {
    target: "es2022",
    modulePreload: { polyfill: false },
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: 700,
    // The splash window of the desktop app has its own small page, so that it paints in the first frame.
    rolldownOptions: { input: { index: "index.html", splash: "splash.html" } },
  },
  worker: { format: "es" },
  server: { proxy: { "/api": "http://127.0.0.1:4748" } },
  test: { environment: "node", include: ["src/**/*.test.ts"] },
});
