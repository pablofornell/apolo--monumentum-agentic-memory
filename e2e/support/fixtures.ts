// Each test gets its own memory. Each test also fails on an unexpected error of the console or of the page, and on a
// break of the content security policy, in all its pages.
import { expect, test as base } from "@playwright/test";
import { Memory } from "./memory.ts";

export class Problems {
  private readonly all: string[] = [];
  private readonly allowed: RegExp[] = [];
  private ended = false;
  /** All addresses that the browser asked for. */
  readonly requests: string[] = [];
  /** An error that this test causes on purpose. */
  allow(...patterns: RegExp[]): void {
    this.allowed.push(...patterns);
  }
  add(text: string): void {
    if (!this.ended) this.all.push(text);
  }
  /** The test is over: what comes now is from the end of the server, not from the test. */
  end(): void {
    this.ended = true;
  }
  unexpected(): string[] {
    return this.all.filter((text) => !this.allowed.some((p) => p.test(text)));
  }
}

export const test = base.extend<{ memory: Memory; problems: Problems }>({
  memory: async ({ problems }, use) => {
    const memory = await Memory.start();
    try {
      await use(memory);
    } finally {
      problems.end();
      await memory.close();
    }
  },
  problems: [
    async ({ context }, use) => {
      const problems = new Problems();
      await context.addInitScript(() => {
        addEventListener("securitypolicyviolation", (e) => console.error(`CSP violation: ${e.violatedDirective} ${e.blockedURI}`));
      });
      context.on("console", (m) => m.type() === "error" && problems.add(`console: ${m.text()} (${m.location().url})`));
      context.on("weberror", (e) => problems.add(`page error: ${e.error().stack ?? e.error().message}`));
      context.on("request", (r) => problems.requests.push(r.url()));
      context.on("page", (p) => p.on("dialog", (d) => (problems.add(`browser dialog: ${d.message()}`), void d.dismiss())));
      await use(problems);
      expect(problems.unexpected(), "errors of the console or of the page").toEqual([]);
    },
    { auto: true },
  ],
});
export { expect };
