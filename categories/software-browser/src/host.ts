/**
 * The confined browser (host side, not part of the profile's codeHash): Playwright Chromium, used by the
 * evaluator to replay and by the reference provider to run. Confinement:
 *   - every request goes through a route handler that allows only the target's own origin and fetches
 *     each hop itself with redirects off (a redirect elsewhere is aborted, never followed)
 *   - Chromium resolves only the target host (pinned to its checked public address); all else is NOTFOUND
 *   - private or loopback targets only with allowPrivate (local fixtures)
 *   - fresh context per run: no storage, no service workers, no downloads
 */
import { lookup } from "node:dns/promises";
import { guardedGet, isForbiddenAddress } from "@fedora/netguard";
import { chromium } from "playwright-core";
import type { Scenario, StepResult } from "./scenario.ts";
import type { BrowserAccess } from "./verify.ts";

const STEP_TIMEOUT = 5_000;

export function confinedBrowser(opts: { baseUrl: string; allowPrivate?: boolean }): BrowserAccess {
  const target = new URL(opts.baseUrl);
  const allowPrivate = opts.allowPrivate ?? false;
  if (!allowPrivate && target.protocol !== "https:")
    throw new Error("public targets must use https");

  async function resolverRules(): Promise<string> {
    const host = target.hostname;
    if (/^[0-9.]+$/.test(host) || host.includes(":")) {
      if (!allowPrivate && isForbiddenAddress(host))
        throw new Error("target address is not public");
      return "MAP * ~NOTFOUND";
    }
    const addrs = await lookup(host, { all: true });
    const ok = addrs.filter((a) => allowPrivate || !isForbiddenAddress(a.address));
    if (ok.length === 0 || ok.length !== addrs.length)
      throw new Error("target does not resolve to public addresses only");
    return `MAP ${host} ${ok[0]?.address}, MAP * ~NOTFOUND`;
  }

  return {
    async revision() {
      const r = await guardedGet(new URL("/__fixture/revision", target).toString(), {
        timeoutMs: 3_000,
        maxBytes: 4_096,
        allowPrivate,
      });
      if (!r.ok) return "UNREACHABLE";
      if (r.status !== 200) return null;
      try {
        const rev = (JSON.parse(r.body.toString("utf8")) as { revision?: unknown }).revision;
        return typeof rev === "string" ? rev : null;
      } catch {
        return null;
      }
    },

    async run(scenario: Scenario, viewport) {
      const browser = await chromium.launch({
        headless: true,
        args: [`--host-resolver-rules=${await resolverRules()}`],
      });
      try {
        const context = await browser.newContext({
          viewport,
          serviceWorkers: "block",
          acceptDownloads: false,
        });
        await context.route("**/*", async (route) => {
          const url = new URL(route.request().url());
          if (url.origin !== target.origin) return route.abort("blockedbyclient");
          const resp = await route.fetch({ maxRedirects: 0 }).catch(() => null);
          if (!resp) return route.abort("failed");
          const loc = resp.headers().location;
          if (
            resp.status() >= 300 &&
            resp.status() < 400 &&
            loc &&
            new URL(loc, url).origin !== target.origin
          )
            return route.abort("blockedbyclient");
          return route.fulfill({ response: resp });
        });
        const page = await context.newPage();
        page.setDefaultTimeout(STEP_TIMEOUT);
        const out: StepResult[] = [];
        let broken = false;
        for (const [index, step] of scenario.steps.entries()) {
          if (broken) {
            out.push({ index, op: step.op, outcome: "SKIPPED", observed: null });
            continue;
          }
          try {
            if (step.op === "goto") {
              const r = await page.goto(new URL(step.path, target).toString(), {
                waitUntil: "load",
              });
              const status = r?.status() ?? 0;
              out.push({
                index,
                op: step.op,
                outcome: status > 0 && status < 400 ? "PASS" : "FAIL",
                observed: { status },
              });
            } else if (step.op === "fill") {
              await page.getByTestId(step.testId).fill(step.value);
              out.push({ index, op: step.op, outcome: "PASS", observed: null });
            } else if (step.op === "click") {
              await page.getByTestId(step.testId).click();
              await page.waitForLoadState("load");
              out.push({ index, op: step.op, outcome: "PASS", observed: null });
            } else if (step.op === "expectText") {
              const text = ((await page.getByTestId(step.testId).textContent()) ?? "").trim();
              out.push({
                index,
                op: step.op,
                outcome: text === step.equals ? "PASS" : "FAIL",
                observed: { text },
              });
            } else {
              const path = new URL(page.url()).pathname;
              out.push({
                index,
                op: step.op,
                outcome: path === step.path ? "PASS" : "FAIL",
                observed: { path },
              });
            }
          } catch {
            out.push({ index, op: step.op, outcome: "ERROR", observed: null });
            broken = true;
          }
        }
        return out;
      } finally {
        await browser.close();
      }
    },
  };
}
