/**
 * Live "dispute-v1" run on QDay Aevum (plan Step 12; ADR-006). Testnet tUSD8 only; UNAUDITED contract.
 *
 *   node apps/evaluator/src/cli/dispute-smoke.ts
 *
 * Uses the role wallets in .secrets/wallets.json and contracts/deployments/44005/dispute-v1.json:
 * the owner opts in with a vault from the dispute-v1 factory, the agent funds one small job, the provider
 * submits, the evaluator signs REJECT, the provider disputes, the arbitrator signs ACCEPT and the keeper
 * relays everything it can. Every transaction hash and balance change is printed and saved to
 * .secrets/aevum/live-step12.json. Keys are never printed.
 */
import { readFileSync, writeFileSync } from "node:fs";
import {
  disputeEscrowAbi,
  fedoraVaultAbi,
  quoteTypedData,
  resolutionTypedData,
  SETTLEMENT_ADAPTERS,
  vaultFactoryAbi,
  verdictTypedData,
} from "@fedora/qday";
import {
  type Address,
  createPublicClient,
  createWalletClient,
  defineChain,
  erc20Abi,
  type Hex,
  http,
  keccak256,
  toHex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";

const root = new URL("../../../../", import.meta.url);
const wallets = JSON.parse(readFileSync(new URL(".secrets/wallets.json", root), "utf8")).wallets;
const dep = JSON.parse(
  readFileSync(new URL("contracts/deployments/44005/dispute-v1.json", root), "utf8"),
);
const chain = defineChain({
  id: 44005,
  name: "QDay Aevum",
  nativeCurrency: { name: "tQDAY", symbol: "tQDAY", decimals: 18 },
  rpcUrls: { default: { http: [dep.rpc] } },
});
const pc = createPublicClient({ chain, transport: http(dep.rpc) });
const acct = (r: string) => privateKeyToAccount(wallets[r].privateKey as Hex);
const token = dep.token as Address;
const escrow = dep.contracts.DisputeEscrow.address as Address;
const factory = dep.contracts.VaultFactory.address as Address;
const log: { step: string; tx: Hex }[] = [];

async function send(
  role: string,
  step: string,
  req: { address: Address; abi: any; functionName: string; args: unknown[] },
) {
  const account = acct(role);
  const { request } = await pc.simulateContract({ ...req, account } as never);
  const hash = await createWalletClient({ account, chain, transport: http(dep.rpc) }).writeContract(
    request as never,
  );
  const r = await pc.waitForTransactionReceipt({ hash, timeout: 180_000 });
  if (r.status !== "success") throw new Error(`${step} reverted: ${hash}`);
  log.push({ step, tx: hash });
  console.log(`${step.padEnd(22)} ${hash}`);
  return hash;
}
const bal = (a: Address) =>
  pc.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [a] });
const now = async () => (await pc.getBlock()).timestamp;

const W = 100_000n;
const E = 30_000n;
const P = 20_000n;
const owner = acct("owner").address;
const provider = acct("provider").address;
const evaluator = acct("evaluator").address;
const platform = dep.platformFeeRecipient as Address;
const MANDATE = keccak256(toHex(`step12-mandate-${Date.now()}`));
const SERVICE = keccak256(toHex("step12-dispute-smoke@1"));

let vault = await pc.readContract({
  address: factory,
  abi: vaultFactoryAbi,
  functionName: "vaultOf",
  args: [owner],
});
if (/^0x0{40}$/i.test(vault)) {
  await send("owner", "createVault", {
    address: factory,
    abi: vaultFactoryAbi,
    functionName: "createVault",
    args: [],
  });
  vault = await pc.readContract({
    address: factory,
    abi: vaultFactoryAbi,
    functionName: "vaultOf",
    args: [owner],
  });
}
console.log(`vault (dispute-v1 factory) ${vault}`);
const before = {
  provider: await bal(provider),
  evaluator: await bal(evaluator),
  platform: await bal(platform),
  owner: await bal(owner),
};
await send("owner", "approve", {
  address: token,
  abi: erc20Abi,
  functionName: "approve",
  args: [vault, W + E + P],
});
await send("owner", "deposit", {
  address: vault,
  abi: fedoraVaultAbi,
  functionName: "deposit",
  args: [W + E + P],
});
const t0 = await now();
await send("owner", "createMandate", {
  address: vault,
  abi: fedoraVaultAbi,
  functionName: "createMandate",
  args: [
    MANDATE,
    {
      agent: acct("agent").address,
      validFrom: t0 - 60n,
      validUntil: t0 + 7n * 86_400n,
      maxJobDuration: 3600n,
      totalCap: W + E + P,
      dailyCap: W + E + P,
      perJobCap: W + E + P,
    },
  ],
});
await send("owner", "setAllowed", {
  address: vault,
  abi: fedoraVaultAbi,
  functionName: "setAllowed",
  args: [MANDATE, SERVICE, provider, evaluator, true],
});

const t = await now();
const jobId = keccak256(toHex(`step12-job-${Date.now()}`));
const quote = {
  jobId,
  vault,
  mandateId: MANDATE,
  provider,
  evaluator,
  platform,
  token,
  serviceVersionHash: SERVICE,
  termsHash: keccak256(toHex("step12 dispute smoke terms: settlementMode dispute-v1")),
  workerFee: W,
  evaluatorFee: E,
  platformFee: P,
  quoteExpiry: t + 600n,
  deliveryDeadline: t + 1200n,
  reviewDeadline: t + 2400n,
};
const qsig = await acct("provider").signTypedData(quoteTypedData(44005, quote) as never);
await send("agent", "fundJob", {
  address: vault,
  abi: fedoraVaultAbi,
  functionName: "fundJob",
  args: [quote, qsig],
});
const ev = keccak256(toHex(`step12-evidence-${jobId}`));
await send("provider", "submit", {
  address: escrow,
  abi: disputeEscrowAbi,
  functionName: "submit",
  args: [jobId, ev],
});

const verdict = {
  jobId,
  evidenceHash: ev,
  decision: 2,
  reasonHash: keccak256(toHex("evaluator: REJECT")),
  validUntil: (await now()) + 900n,
};
const vsig = await acct("evaluator").signTypedData(
  verdictTypedData(44005, escrow, verdict as never) as never,
);
await send("keeper", "settle (REJECT)", {
  address: escrow,
  abi: disputeEscrowAbi,
  functionName: "settle",
  args: [jobId, verdict, vsig],
});
await send("provider", "dispute (provider)", {
  address: escrow,
  abi: disputeEscrowAbi,
  functionName: "dispute",
  args: [
    jobId,
    keccak256(toHex("provider appeal: the rejected check was outside the agreed scope")),
  ],
});
const ruling = {
  jobId,
  evidenceHash: ev,
  decision: 1 as const,
  reasonHash: keccak256(toHex("arbitrator: ACCEPT")),
  validUntil: (await now()) + 900n,
};
const rsig = await acct("arbitrator").signTypedData(
  resolutionTypedData(44005, escrow, ruling) as never,
);
await send("keeper", "resolve (ACCEPT)", {
  address: escrow,
  abi: disputeEscrowAbi,
  functionName: "resolve",
  args: [jobId, ruling, rsig],
});
for (const [name, who] of [
  ["claim provider", provider],
  ["claim evaluator", evaluator],
  ["claim platform", platform],
] as const)
  await send("keeper", name, {
    address: escrow,
    abi: disputeEscrowAbi,
    functionName: "claim",
    args: [jobId, who],
  });

const job = await pc.readContract({
  address: escrow,
  abi: disputeEscrowAbi,
  functionName: "getJob",
  args: [jobId],
});
const after = {
  provider: await bal(provider),
  evaluator: await bal(evaluator),
  platform: await bal(platform),
  owner: await bal(owner),
};
const result = {
  date: new Date().toISOString(),
  chainId: 44005,
  settlementMode: "dispute-v1",
  escrow,
  factory,
  vault,
  jobId,
  finalStatus: SETTLEMENT_ADAPTERS["dispute-v1"].statuses[Number(job.status)],
  deltas: {
    provider: (after.provider - before.provider).toString(),
    evaluator: (after.evaluator - before.evaluator).toString(),
    platform: (after.platform - before.platform).toString(),
    owner: (after.owner - before.owner).toString(),
  },
  escrowLiabilities: (
    await pc.readContract({
      address: escrow,
      abi: disputeEscrowAbi,
      functionName: "totalLiabilities",
    })
  ).toString(),
  transactions: log,
};
writeFileSync(
  new URL(".secrets/aevum/live-step12.json", root),
  `${JSON.stringify(result, null, 2)}\n`,
);
console.log(JSON.stringify({ ...result, transactions: undefined }, null, 2));
