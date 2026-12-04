import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fixtureRevision, type RunningFixture, SLOW_MS, startFixture } from "../src/index.ts";

let f: RunningFixture;
beforeAll(async () => {
  f = await startFixture();
});
afterAll(async () => {
  await f.close();
});

const get = async (path: string) => {
  const r = await fetch(f.baseUrl + path);
  return { status: r.status, body: await r.text() };
};

describe("staging fixture", () => {
  it("is pinned: the revision is stable per variant and changes with behavior", () => {
    expect(fixtureRevision("rev-1")).toBe(fixtureRevision("rev-1"));
    expect(fixtureRevision("rev-1")).not.toBe(fixtureRevision("rev-2"));
    expect(fixtureRevision("rev-1")).toMatch(/^sha256:[0-9a-f]{64}$/);
  });

  it("serves healthy, broken, malformed and out-of-scope endpoints with constant bytes", async () => {
    expect(await get("/api/health")).toEqual({ status: 200, body: '{"status":"ok"}' });
    expect(await get("/api/health")).toEqual({ status: 200, body: '{"status":"ok"}' });
    expect((await get("/api/orders")).status).toBe(500);
    expect(JSON.parse((await get("/api/profile")).body).email).toBe(42);
    expect((await get("/admin/reset")).status).toBe(200);
    expect(JSON.parse((await get("/__fixture/revision")).body).revision).toBe(f.revision);
  });

  it("the slow endpoint is slower than any suite timeout", () => {
    expect(SLOW_MS).toBeGreaterThan(2_000);
  });

  it("the flaky endpoint alternates", async () => {
    const a = (await get("/api/flaky")).status;
    const b = (await get("/api/flaky")).status;
    expect([a, b].sort()).toEqual([200, 503]);
  });

  it("switching variant changes the revision and the item body", async () => {
    const before = (await get("/api/items/2")).body;
    f.setVariant("rev-2");
    try {
      expect(f.revision).toBe(fixtureRevision("rev-2"));
      expect((await get("/api/items/2")).body).not.toBe(before);
    } finally {
      f.setVariant("rev-1");
    }
  });
});
