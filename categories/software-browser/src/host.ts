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
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";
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

  /**
   * Resolve the target ONCE and check every address; the run connects only to the pinned address. The
   * same pin is given to Chromium (all other names are NOTFOUND) as defense in depth.
   */
  async function pin(): Promise<{ address: string; family: 4 | 6; rules: string }> {
    const host = target.hostname.replace(/^\[|\]$/g, "");
    if (isIP(host) !== 0) {
      if (!allowPrivate && isForbiddenAddress(host))
        throw new Error("target address is not public");
      return { address: host, family: isIP(host) === 6 ? 6 : 4, rules: "MAP * ~NOTFOUND" };
    }
    const addrs = await lookup(host, { all: true });
    const ok = addrs.filter((a) => allowPrivate || !isForbiddenAddress(a.address));
    if (ok.length === 0 || ok.length !== addrs.length)
      throw new Error("target does not resolve to public addresses only");
    const a = ok[0] as { address: string; family: number };
    return {
      address: a.address,
      family: a.family === 6 ? 6 : 4,
      rules: `MAP ${host} ${a.address}, MAP * ~NOTFOUND`,
    };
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
      const pinned = await pin();
      const inflight = new AbortController();
      const browser = await chromium.launch({
        headless: true,
        args: [`--host-resolver-rules=${pinned.rules}`],
      });
      try {
        const context = await browser.newContext({
          viewport,
          serviceWorkers: "block",
          acceptDownloads: false,
        });
        await context.route("**/*", async (route) => {
          const req = route.request();
          const url = new URL(req.url());
          if (url.origin !== target.origin) return route.abort("blockedbyclient");
          // Never route.fetch(): it would resolve the name again (DNS rebinding). Connect to the pinned,
          // checked address only, with no redirects; the browser re-enters this handler for any next hop.
          const resp = await pinnedFetch(
            url,
            req.method(),
            req.headers(),
            req.postDataBuffer(),
            pinned,
            inflight.signal,
          ).catch(() => null);
          if (!resp) return route.abort("failed");
          const loc = resp.headers.location;
          if (
            resp.status >= 300 &&
            resp.status < 400 &&
            loc &&
            new URL(loc, url).origin !== target.origin
          )
            return route.abort("blockedbyclient");
          return route.fulfill({ status: resp.status, headers: resp.headers, body: resp.body });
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
        inflight.abort();
        await browser.close();
      }
    },
  };
}

const MAX_BODY = 8 * 1024 * 1024;

/**
 * One HTTP(S) request to the pinned address only: the hostname is kept for the Host header and TLS
 * certificate checks, but the socket connects to `pinned.address` whatever DNS says now. No redirects
 * are followed; body size and time are capped.
 */
export function pinnedFetch(
  url: URL,
  method: string,
  headers: Record<string, string>,
  body: Buffer | null,
  pinned: { address: string; family: 4 | 6 },
  signal?: AbortSignal,
): Promise<{ status: number; headers: Record<string, string>; body: Buffer }> {
  const mod = url.protocol === "https:" ? https : http;
  const fixedLookup = (_h: string, opts: unknown, cb: (...a: unknown[]) => void) => {
    if ((opts as { all?: boolean })?.all)
      cb(null, [{ address: pinned.address, family: pinned.family }]);
    else cb(null, pinned.address, pinned.family);
  };
  const { host: _drop, ...rest } = headers;
  return new Promise((resolve, reject) => {
    // A total deadline that never resets (Node's `timeout` is only an idle timeout: a slow drip would
    // keep it alive), plus cancellation when the run ends.
    let deadline: NodeJS.Timeout | undefined;
    const done = () => {
      clearTimeout(deadline);
      signal?.removeEventListener("abort", onAbort);
    };
    const onAbort = () => r.destroy(new Error("aborted"));
    const r = mod.request(
      url,
      {
        method,
        headers: rest,
        lookup: fixedLookup as never,
        timeout: 10_000,
        ...(url.protocol === "https:" ? { servername: url.hostname } : {}),
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (c: Buffer) => {
          size += c.length;
          if (size > MAX_BODY) r.destroy(new Error("response too large"));
          else chunks.push(c);
        });
        res.on("end", () => {
          const h: Record<string, string> = {};
          for (const [k, v] of Object.entries(res.headers))
            if (v !== undefined)
              h[k] = Array.isArray(v) ? v.join(k === "set-cookie" ? "\n" : ", ") : v;
          done();
          resolve({ status: res.statusCode ?? 502, headers: h, body: Buffer.concat(chunks) });
        });
        res.on("error", reject);
      },
    );
    r.on("socket", (sock) => {
      sock.on("connect", () => {
        // Re-check the address actually connected to.
        if (
          sock.remoteAddress &&
          sock.remoteAddress.replace(/^::ffff:/, "") !== pinned.address.replace(/^::ffff:/, "")
        )
          r.destroy(new Error("connected to an unexpected address"));
      });
    });
    deadline = setTimeout(() => r.destroy(new Error("deadline")), 10_000);
    if (signal?.aborted) r.destroy(new Error("aborted"));
    else signal?.addEventListener("abort", onAbort, { once: true });
    r.on("timeout", () => r.destroy(new Error("timeout")));
    r.on("error", (e) => {
      done();
      reject(e);
    });
    if (body) r.write(body);
    r.end();
  });
}
