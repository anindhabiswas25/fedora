import { createServer } from "node:http";
import { describe, expect, it } from "vitest";
import { confinedBrowser, pinnedFetch } from "../src/host.ts";
import { CHECKOUT, OBSERVED, startStagingShop } from "../src/index.ts";

/** The real confined browser: it reproduces the gold observations and cannot reach anything but the target. */
describe("confined browser (real Chromium)", () => {
  it("observes exactly what the gold set records, on both releases", async () => {
    for (const release of ["healthy", "broken"] as const) {
      const shop = await startStagingShop(release);
      try {
        const b = confinedBrowser({ baseUrl: shop.url, allowPrivate: true });
        expect(await b.revision()).toBe(shop.revision);
        expect(await b.run(CHECKOUT, { width: 1280, height: 800 })).toEqual(OBSERVED[release]);
      } finally {
        await shop.close();
      }
    }
  }, 60_000);

  it("blocks other origins and cross-origin redirects; refuses private targets unless allowed", async () => {
    const hits: string[] = [];
    const other = createServer((req, res) => {
      hits.push(req.url ?? "");
      res.end("leak");
    });
    await new Promise<void>((r) => other.listen(0, "127.0.0.1", r));
    const otherUrl = `http://127.0.0.1:${(other.address() as { port: number }).port}`;
    const site = createServer((req, res) => {
      if (req.url === "/bounce") {
        res.statusCode = 302;
        res.setHeader("location", `${otherUrl}/via-redirect`);
        return res.end();
      }
      res.setHeader("content-type", "text/html");
      res.end(
        `<img src="${otherUrl}/via-img"><script>fetch("${otherUrl}/via-fetch").catch(()=>{})</script><p data-testid="t">ok</p>`,
      );
    });
    await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
    const siteUrl = `http://127.0.0.1:${(site.address() as { port: number }).port}`;
    try {
      const b = confinedBrowser({ baseUrl: siteUrl, allowPrivate: true });
      const r = await b.run(
        {
          id: "leak",
          steps: [
            { op: "goto", path: "/" },
            { op: "expectText", testId: "t", equals: "ok" },
            { op: "goto", path: "/bounce" },
          ],
        },
        { width: 800, height: 600 },
      );
      expect(r[1]?.outcome).toBe("PASS");
      expect(r[2]?.outcome).toBe("ERROR");
      expect(hits).toEqual([]);
      expect(() => confinedBrowser({ baseUrl: siteUrl })).toThrow(/https/);
      await expect(
        confinedBrowser({ baseUrl: "https://127.0.0.1" }).run(
          { id: "x", steps: [{ op: "goto", path: "/" }] },
          { width: 800, height: 600 },
        ),
      ).rejects.toThrow(/not public/);
    } finally {
      other.close();
      site.close();
    }
  }, 60_000);
});

describe("pinned fetch (DNS rebinding)", () => {
  it("connects only to the pinned address: the hostname is never resolved again", async () => {
    const srv = createServer((_req, res) => res.end("pinned"));
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const port = (srv.address() as { port: number }).port;
    try {
      // `rebind.invalid` cannot resolve anywhere; the request still reaches the pinned address.
      const r = await pinnedFetch(new URL(`http://rebind.invalid:${port}/`), "GET", {}, null, {
        address: "127.0.0.1",
        family: 4,
      });
      expect(r.status).toBe(200);
      expect(r.body.toString()).toBe("pinned");
    } finally {
      srv.close();
    }
  });

  it("enforces a total deadline against a slow-drip server, and cancels on abort", async () => {
    const srv = createServer((_req, res) => {
      res.writeHead(200);
      const t = setInterval(() => res.write("."), 500); // never finishes, never idle
      res.on("close", () => clearInterval(t));
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const port = (srv.address() as { port: number }).port;
    try {
      const started = Date.now();
      await expect(
        pinnedFetch(new URL(`http://x.invalid:${port}/`), "GET", {}, null, {
          address: "127.0.0.1",
          family: 4,
        }),
      ).rejects.toThrow(/deadline/);
      expect(Date.now() - started).toBeLessThan(12_000);
      const ac = new AbortController();
      const p = pinnedFetch(
        new URL(`http://x.invalid:${port}/`),
        "GET",
        {},
        null,
        { address: "127.0.0.1", family: 4 },
        ac.signal,
      );
      setTimeout(() => ac.abort(), 200);
      await expect(p).rejects.toThrow(/aborted/);
    } finally {
      srv.closeAllConnections();
      srv.close();
    }
  }, 20_000);
});
