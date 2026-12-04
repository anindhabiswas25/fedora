import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createBuyerClient } from "@fedora/buyer-sdk";
import { serviceVersionHash } from "@fedora/qday";
import type { ServiceManifest } from "@fedora/schemas";
import type { Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  apiUrl,
  type Ctx,
  client,
  flag,
  need,
  sleep,
  UsageError,
  walletSession,
} from "./support.ts";

interface ProviderState {
  orgId?: string;
  providerId?: string;
  verifiedOrigin?: string;
  serviceId?: string;
  serviceVersionId?: string;
  serviceVersionHash?: string;
}

/**
 * `fedora register`: provider onboarding through the public API (PRD §07). Resumable: IDs are kept in a
 * state file, so a rerun continues where it stopped.
 *   1 wallet sign-in; provider organization and profile
 *   2 endpoint proof: serves the challenge itself with --serve <port>, or prints what to serve
 *   3 service and a manifest version signed by the wallet; the platform's hash must equal ours
 */
export async function register(ctx: Ctx) {
  const key = need(ctx, "key", "FEDORA_WALLET_KEY") as Hex;
  const account = privateKeyToAccount(key);
  const statePath = flag(ctx, "state") ?? ".fedora-provider.json";
  const state: ProviderState = JSON.parse(await readFile(statePath, "utf8").catch(() => "{}"));
  const save = () => writeFile(statePath, `${JSON.stringify(state, null, 2)}\n`);
  const template = JSON.parse(
    await readFile(need(ctx, "manifest"), "utf8"),
  ) as Partial<ServiceManifest>;
  if (!template.endpoint)
    throw new UsageError("the manifest needs an endpoint (https://<your origin>/...)");
  const say = (s: string) => !ctx.json && ctx.io.out(s);

  const token = await walletSession(ctx, key);
  const c = createBuyerClient({ apiUrl: apiUrl(ctx), token, fetch: ctx.fetch });
  const me = await c.call<{ memberships: { orgId: string; kind: string }[] }>("GET", "/me");
  if (!state.orgId) {
    state.orgId =
      me.memberships.find((m) => m.kind === "provider")?.orgId ??
      (
        await c.call<{ id: string }>("POST", "/organizations", {
          name: flag(ctx, "org-name") ?? "Provider",
          kind: "provider",
        })
      ).id;
    await save();
    say(`organization ${state.orgId}`);
  }
  const pc = c;
  if (!state.providerId) {
    state.providerId = (
      await pc.call<{ id: string }>("POST", "/providers", {
        displayName: flag(ctx, "name") ?? "Provider",
      })
    ).id;
    await save();
    say(`provider ${state.providerId}`);
  }

  const origin = new URL(template.endpoint).origin;
  if (state.verifiedOrigin !== origin) {
    const ch = await pc.call<{
      challengeId: string;
      url: string;
      token: string;
      expiresAt: string;
    }>("POST", `/providers/${state.providerId}/challenge`, { endpoint: template.endpoint });
    const port = flag(ctx, "serve");
    const server = port
      ? createServer((req, res) => {
          const ok = req.url === `/.well-known/fedora-challenge/${ch.challengeId}`;
          res.writeHead(ok ? 200 : 404, { "content-type": "text/plain" });
          res.end(ok ? ch.token : "");
        })
      : null;
    if (server) await new Promise<void>((r) => server.listen(Number(port), "0.0.0.0", r));
    else {
      say(`Serve this token as plain text (HTTP 200) at ${ch.url} until ${ch.expiresAt}:`);
      say(`  ${ch.token}`);
      say("Waiting for it to appear (Ctrl-C to stop)...");
    }
    try {
      for (let i = 0; ; i++) {
        try {
          await pc.call(
            "POST",
            `/providers/${state.providerId}/challenge/${ch.challengeId}/verify`,
            {},
          );
          break;
        } catch (e) {
          if (server || i >= 60) throw e;
          await sleep(5_000);
        }
      }
    } finally {
      server?.close();
    }
    state.verifiedOrigin = origin;
    await save();
    say(`endpoint ${origin} verified`);
  }

  if (!state.serviceId) {
    state.serviceId = (
      await pc.call<{ id: string }>("POST", "/services", {
        slug: need(ctx, "slug"),
        capability: template.capability ?? "api_validation",
      })
    ).id;
    await save();
    say(`service ${state.serviceId}`);
  }
  if (!state.serviceVersionId) {
    const manifest = {
      ...template,
      type: "fedora.service-manifest",
      schemaVersion: "1.0",
      serviceId: state.serviceId,
      providerId: state.providerId,
      payoutAddress: template.payoutAddress ?? account.address,
    } as ServiceManifest;
    const hash = serviceVersionHash(manifest);
    const signature = await account.signMessage({ message: { raw: hash } });
    const v = await pc.call<{ id: string; serviceVersionHash: string }>(
      "POST",
      `/services/${state.serviceId}/versions`,
      { manifest, signature },
    );
    if (v.serviceVersionHash !== hash)
      throw new Error(
        `the platform hashed the manifest differently (${v.serviceVersionHash} != ${hash})`,
      );
    state.serviceVersionId = v.id;
    state.serviceVersionHash = hash;
    await save();
    say(`service version ${v.id} (${hash}); signed by ${account.address}`);
  }
  if (ctx.json) ctx.io.out(JSON.stringify(state, null, 2));
  else say(`Next: fedora qualify --version ${state.serviceVersionId}`);
}

/** `fedora qualify`: request qualification for a version, optionally wait and publish when qualified. */
export async function qualify(ctx: Ctx) {
  const c = await client(ctx);
  const sv = need(ctx, "version");
  const q = await c.call<{ id: string; status: string }>(
    "POST",
    `/service-versions/${sv}/qualifications`,
    {},
  );
  if (!ctx.json) ctx.io.out(`qualification ${q.id} ${q.status}`);
  if (!ctx.flags.wait) return ctx.json ? ctx.io.out(JSON.stringify(q)) : undefined;
  const end = Date.now() + Number(flag(ctx, "timeout") ?? 600) * 1000;
  let cur = q;
  while (cur.status !== "QUALIFIED" && cur.status !== "FAILED") {
    if (Date.now() > end) throw new Error(`still ${cur.status} after the timeout`);
    await sleep(2_000);
    cur = await c.call<{ id: string; status: string }>("GET", `/qualifications/${q.id}`);
  }
  if (cur.status === "FAILED") {
    ctx.io.err(`qualification ${q.id} FAILED; see GET /v1/qualifications/${q.id} for the report`);
    return 3;
  }
  if (!ctx.json) ctx.io.out(`qualification ${q.id} QUALIFIED`);
  if (ctx.flags.publish) {
    await c.call("POST", `/service-versions/${sv}/publish`, {});
    if (!ctx.json) ctx.io.out(`service version ${sv} is ACTIVE and discoverable`);
  }
  if (ctx.json) ctx.io.out(JSON.stringify(cur));
}
