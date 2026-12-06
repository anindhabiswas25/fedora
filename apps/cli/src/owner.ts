import { parseTokenAmount, TUSD8_DECIMALS } from "@fedora/domain";
import { PINNED_SUITES, suiteHash } from "@fedora/profiles";
import { fedoraVaultAbi, vaultFactoryAbi } from "@fedora/qday";
import {
  type Address,
  createPublicClient,
  createWalletClient,
  decodeFunctionData,
  defineChain,
  erc20Abi,
  type Hex,
  http,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { type Ctx, client, explorerTx, flag, need, tusd8, UsageError } from "./support.ts";

/**
 * Owner commands (PRD §14, §21): a customer organization, an approved target and a capped mandate.
 *
 * `fedora mandate` signs with the owner's own wallet, and it does not sign what the API prepared on
 * trust: every transaction is decoded and checked against the owner's flags and the chain it reads
 * itself (the factory, its token and escrow, the predicted vault, each service version's own hash and
 * payout address). Anything else is refused before the first signature.
 */

const lower = (a: string) => a.toLowerCase();

/** `fedora org --name <name> [--kind customer|provider]` */
export async function org(ctx: Ctx) {
  const name = need(ctx, "name");
  const kind = flag(ctx, "kind") ?? "customer";
  if (kind !== "customer" && kind !== "provider")
    throw new UsageError("--kind is customer or provider");
  const c = await client(ctx);
  const o = await c.call<{ id: string; name: string; kind: string }>("POST", "/organizations", {
    name,
    kind,
  });
  if (ctx.json) ctx.io.out(JSON.stringify(o));
  else ctx.io.out(`organization ${o.id} (${o.kind}) "${o.name}"; you are its owner`);
}

/**
 * `fedora target --name <name> --url <base url> --suite <id>[,<id>…] [--revision <sha256:…>]`
 * Registers an approved staging target with the pinned suites it may be tested with. Without
 * --revision, the revision the target reports at /__fixture/revision is used (and shown).
 */
export async function target(ctx: Ctx) {
  const name = need(ctx, "name");
  const baseUrl = need(ctx, "url").replace(/\/$/, "");
  const suites = need(ctx, "suite")
    .split(",")
    .map((id) => {
      const s = PINNED_SUITES.find((x) => x.suiteId === id.trim());
      if (!s)
        throw new UsageError(
          `unknown suite ${id}; pinned suites: ${PINNED_SUITES.map((x) => x.suiteId).join(", ")}`,
        );
      return { suiteId: s.suiteId, suiteHash: suiteHash(s), profile: s.profile };
    });
  let revision = flag(ctx, "revision");
  if (!revision) {
    const r = await ctx.fetch(`${baseUrl}/__fixture/revision`);
    const body = (await r.json().catch(() => null)) as { revision?: string } | null;
    if (r.status !== 200 || !body?.revision)
      throw new UsageError("the target reports no revision; pass --revision <sha256:…>");
    revision = body.revision;
    if (!ctx.json) ctx.io.out(`revision ${revision} (reported by the target)`);
  }
  const c = await client(ctx);
  const t = await c.call<{ id: string }>("POST", "/targets", {
    name,
    baseUrl,
    revision,
    dataClass: "public",
    suites,
  });
  if (ctx.json) ctx.io.out(JSON.stringify(t));
  else
    ctx.io.out(
      `target ${t.id} "${name}" approved for ${suites.map((s) => s.suiteId).join(", ")} (public data, not production)`,
    );
}

interface PreparedTx {
  chainId: number;
  to: Address;
  data: Hex;
  value: string;
  description: string;
}

/**
 * `fedora mandate --agent <0x…> --service <sv_…>[,…] --total <tUSD8> --per-job <tUSD8>
 *    [--daily <tUSD8>] [--deposit <tUSD8>] [--days 7] [--max-job-seconds 900]`
 * Needs FEDORA_WALLET_KEY (the owner), QDAY_RPC_URL, CHAIN_ID, VAULT_FACTORY_ADDRESS, ESCROW_ADDRESS;
 * EVALUATOR_ADDRESS, if set, is the only evaluator the owner accepts.
 */
export async function mandate(ctx: Ctx) {
  const key = need(ctx, "key", "FEDORA_WALLET_KEY") as Hex;
  const owner = privateKeyToAccount(key);
  const agent = need(ctx, "agent") as Address;
  if (!/^0x[0-9a-fA-F]{40}$/.test(agent)) throw new UsageError("--agent is an address");
  const services = need(ctx, "service")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
  const amount = (name: string, fallback?: string) => {
    const v = flag(ctx, name) ?? fallback;
    if (v === undefined) throw new UsageError(`missing --${name}`);
    return parseTokenAmount(v, TUSD8_DECIMALS);
  };
  const totalCap = amount("total");
  const perJobCap = amount("per-job");
  const dailyCap = flag(ctx, "daily") ? amount("daily") : totalCap;
  const deposit = flag(ctx, "deposit") ? amount("deposit") : totalCap;
  const days = Number(flag(ctx, "days") ?? 7);
  const maxJobDuration = Number(flag(ctx, "max-job-seconds") ?? 900);
  if (!(days > 0 && days <= 365)) throw new UsageError("--days is between 1 and 365");
  // Human reviewers (ADR-012) the owner approves as evaluator of record for these services.
  const reviewers = (flag(ctx, "reviewer") ?? "")
    .split(",")
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean);
  for (const r of reviewers)
    if (!/^0x[0-9a-f]{40}$/.test(r)) throw new UsageError("--reviewer is a list of addresses");

  const rpcUrl = need(ctx, "rpc", "QDAY_RPC_URL");
  const chainId = Number(need(ctx, "chain-id", "CHAIN_ID"));
  const factory = lower(need(ctx, "factory", "VAULT_FACTORY_ADDRESS")) as Address;
  const escrow = lower(need(ctx, "escrow", "ESCROW_ADDRESS")) as Address;
  const evaluatorPin = ctx.env.EVALUATOR_ADDRESS?.toLowerCase();
  const pc = createPublicClient({ transport: http(rpcUrl) });
  if ((await pc.getChainId()) !== chainId) throw new UsageError(`the RPC is not chain ${chainId}`);
  const read = <T>(address: Address, abi: unknown, functionName: string, args: unknown[] = []) =>
    pc.readContract({ address, abi: abi as never, functionName, args } as never) as Promise<T>;
  if (lower(await read<Address>(factory, vaultFactoryAbi, "escrow")) !== escrow)
    throw new UsageError("VAULT_FACTORY_ADDRESS is not bound to ESCROW_ADDRESS");
  const token = lower(await read<Address>(factory, vaultFactoryAbi, "token")) as Address;
  const vault = lower(
    await read<Address>(factory, vaultFactoryAbi, "predictVault", [owner.address]),
  ) as Address;

  const c = await client(ctx);
  // Each service version's own hash and payout address, read before anything is prepared.
  const expected = new Map<string, { id: string; provider: string }>();
  for (const id of services) {
    type Sv = { serviceVersionHash: string; payoutAddress: string; status: string };
    // v1 versions are served on /v1; a v2 version (any category) only on /v2.
    const sv = await c.call<Sv>("GET", `/service-versions/${id}`).catch((e) => {
      if ((e as { status?: number }).status !== 404) throw e;
      return c.call<Sv>("GET", `/v2/service-versions/${id}`);
    });
    expected.set(lower(sv.serviceVersionHash), { id, provider: lower(sv.payoutAddress) });
  }

  const validUntil = Math.floor(Date.now() / 1000) + Math.round(days * 86_400);
  const prep = await c.call<{
    id: string;
    mandateId: Hex;
    vault: Address;
    transactions: PreparedTx[];
  }>("POST", "/mandates/prepare", {
    ownerAddress: owner.address,
    agentAddress: agent,
    validUntil,
    maxJobDuration,
    totalCap: totalCap.toString(),
    dailyCap: dailyCap.toString(),
    perJobCap: perJobCap.toString(),
    depositBaseUnits: deposit.toString(),
    allowedServiceVersionIds: services,
    ...(reviewers.length > 0 ? { reviewers } : {}),
  });

  // ---- check every prepared transaction before signing any
  const problems: string[] = [];
  if (lower(prep.vault) !== vault) problems.push(`vault ${prep.vault} is not your vault ${vault}`);
  const approved = new Set<string>();
  // How many of each call the set holds: every call is checked, and the set must have the expected
  // shape (an extra approve or deposit with a matching last amount must not slip through).
  const count = { createVault: 0, approve: 0, deposit: 0, createMandate: 0 };
  let approvedAmount = 0n;
  let deposited = 0n;
  const evaluators = new Set<string>();
  for (const [i, tx] of prep.transactions.entries()) {
    const at = `transaction ${i + 1}`;
    if (tx.chainId !== chainId) problems.push(`${at}: chain ${tx.chainId}`);
    if (tx.value !== "0") problems.push(`${at}: sends value`);
    const to = lower(tx.to);
    try {
      if (to === factory) {
        const d = decodeFunctionData({ abi: vaultFactoryAbi, data: tx.data });
        if (d.functionName !== "createVault") problems.push(`${at}: factory.${d.functionName}`);
        else count.createVault++;
      } else if (to === token) {
        const d = decodeFunctionData({ abi: erc20Abi, data: tx.data });
        if (d.functionName !== "approve" || lower(String(d.args[0])) !== vault)
          problems.push(`${at}: token call other than approve(your vault)`);
        else {
          count.approve++;
          approvedAmount = d.args[1] as bigint;
        }
      } else if (to === vault) {
        const d = decodeFunctionData({ abi: fedoraVaultAbi, data: tx.data });
        const args = d.args as readonly unknown[];
        if (d.functionName === "deposit") {
          count.deposit++;
          deposited = args[0] as bigint;
        } else if (d.functionName === "createMandate") {
          count.createMandate++;
          const m = args[1] as Record<string, bigint | string>;
          if (args[0] !== prep.mandateId) problems.push(`${at}: another mandate id`);
          if (lower(String(m.agent)) !== lower(agent)) problems.push(`${at}: agent ${m.agent}`);
          if (m.totalCap !== totalCap || m.dailyCap !== dailyCap || m.perJobCap !== perJobCap)
            problems.push(`${at}: caps differ from yours`);
          if (m.maxJobDuration !== BigInt(maxJobDuration) || m.validUntil !== BigInt(validUntil))
            problems.push(`${at}: duration or expiry differs from yours`);
        } else if (d.functionName === "setAllowed") {
          const [mid, svh, provider, evaluator, allowed] = args as [
            Hex,
            Hex,
            Address,
            Address,
            boolean,
          ];
          const want = expected.get(lower(svh));
          if (mid !== prep.mandateId) problems.push(`${at}: another mandate id`);
          if (!want) problems.push(`${at}: a service version you did not name`);
          else if (lower(provider) !== want.provider)
            problems.push(`${at}: provider ${provider} is not ${want.id}'s payout address`);
          if (!allowed) problems.push(`${at}: does not allow`);
          // The evaluator must be the pinned platform evaluator or a reviewer this owner named.
          if (
            evaluatorPin &&
            lower(evaluator) !== evaluatorPin &&
            !reviewers.includes(lower(evaluator))
          )
            problems.push(
              `${at}: evaluator ${evaluator} is neither EVALUATOR_ADDRESS nor a --reviewer`,
            );
          evaluators.add(lower(evaluator));
          approved.add(lower(svh));
        } else problems.push(`${at}: vault.${d.functionName}`);
      } else problems.push(`${at}: unexpected contract ${tx.to}`);
    } catch {
      problems.push(`${at}: calldata does not decode`);
    }
  }
  if (count.createMandate !== 1)
    problems.push(`${count.createMandate} createMandate transactions; expected exactly 1`);
  if (count.createVault > 1) problems.push(`${count.createVault} createVault transactions`);
  if (count.approve > 1 || count.deposit > 1)
    problems.push(
      `${count.approve} approve and ${count.deposit} deposit transactions; at most 1 each`,
    );
  if (deposit > 0n && (count.approve !== 1 || count.deposit !== 1))
    problems.push("the deposit needs exactly one approve and one deposit");
  if (approved.size !== expected.size) problems.push("not every named service version is approved");
  if (approvedAmount !== deposited || deposited !== deposit)
    problems.push("the approve and deposit amounts differ from --deposit");
  if (problems.length > 0) {
    for (const p of problems) ctx.io.err(`refused: ${p}`);
    throw new UsageError(
      "the prepared transactions do not match what you asked for; nothing was signed",
    );
  }

  // ---- sign and send, in order, from the owner wallet
  const chain = defineChain({
    id: chainId,
    name: `chain-${chainId}`,
    nativeCurrency: { name: "native", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [rpcUrl] } },
  });
  const wallet = createWalletClient({ account: owner, chain, transport: http(rpcUrl) });
  const hashes: Hex[] = [];
  for (const tx of prep.transactions) {
    const hash = await wallet.sendTransaction({ to: tx.to, data: tx.data, value: 0n });
    const r = await pc.waitForTransactionReceipt({ hash });
    if (r.status !== "success") throw new Error(`reverted: ${tx.description} (${hash})`);
    hashes.push(hash);
    if (!ctx.json) ctx.io.out(`  ${tx.description}\n    tx ${explorerTx(ctx, hash)}`);
  }
  const synced = await c.call<{ status: string }>("POST", `/mandates/${prep.id}/sync`, {});
  const result = {
    id: prep.id,
    mandateId: prep.mandateId,
    vault,
    status: synced.status,
    evaluators: [...evaluators],
    transactions: hashes,
  };
  if (ctx.json) return ctx.io.out(JSON.stringify(result));
  ctx.io.out(
    [
      `Mandate ${prep.mandateId} ${synced.status}`,
      `  vault       ${vault} (deposited ${tusd8(deposit)})`,
      `  agent       ${agent}`,
      `  caps        ${tusd8(perJobCap)} per job, ${tusd8(dailyCap)} per day, ${tusd8(totalCap)} in all; until ${new Date(validUntil * 1000).toISOString()}`,
      `  services    ${services.join(", ")}`,
      `  evaluator   ${[...evaluators].join(", ")}`,
      "For the agent and the signer:",
      `  FEDORA_MANDATE_ID=${prep.mandateId}`,
      `  VAULT_ADDRESS=${vault}`,
    ].join("\n"),
  );
}
