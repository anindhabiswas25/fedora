import { type ChildProcess, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:net";
import path from "node:path";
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
  erc20Abi,
  type Hex,
  http,
  keccak256,
  type PublicClient,
  toHex,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * Step 12 on a real chain (Anvil, shanghai like Aevum): DisputeEscrow deployed beside nothing but its own
 * unchanged VaultFactory, driven with the exported ABI and the TypeScript typed data (quote, verdict,
 * resolution). Every outcome in the dispute state machine, with balances checked to the base unit.
 */
const ROOT = path.join(import.meta.dirname, "../../..");
const art = (file: string, name: string) => {
  const a = JSON.parse(
    readFileSync(path.join(ROOT, "contracts/out", file, `${name}.json`), "utf8"),
  );
  return { abi: a.abi, bytecode: a.bytecode.object as Hex };
};
const CHAIN = 31337;
const CHALLENGE = 3600n;
const RESOLUTION = 7200n;
const W = 1_600_000n;
const E = 250_000n;
const P = 150_000n;
const TOTAL = W + E + P;

const roles = [
  "deployer",
  "platform",
  "arbitrator",
  "owner",
  "agent",
  "provider",
  "evaluator",
  "relayer",
] as const;
type Role = (typeof roles)[number];
const acct = Object.fromEntries(
  roles.map((r) => {
    const pk = generatePrivateKey();
    return [r, Object.assign(privateKeyToAccount(pk), { privateKey: pk })];
  }),
) as Record<Role, ReturnType<typeof privateKeyToAccount> & { privateKey: Hex }>;

let anvil: ChildProcess;
let pc: PublicClient;
let rpc: string;
let token: Address;
let escrow: Address;
let factory: Address;
let vault: Address;
const MANDATE = keccak256(toHex("dispute-mandate"));
const SERVICE = keccak256(toHex("svc@1"));

const wallet = (r: Role) =>
  createWalletClient({ account: acct[r], transport: http(rpc), chain: foundry });
async function tx(
  r: Role,
  req: { address: Address; abi: any; functionName: string; args: unknown[] },
) {
  const { request } = await pc.simulateContract({ ...req, account: acct[r] } as never);
  const hash = await wallet(r).writeContract(request as never);
  const rcpt = await pc.waitForTransactionReceipt({ hash });
  expect(rcpt.status).toBe("success");
  return hash;
}
const now = async () => (await pc.getBlock()).timestamp;
const warp = async (s: bigint) => {
  await pc.request({ method: "evm_increaseTime" as never, params: [Number(s)] as never });
  await pc.request({ method: "evm_mine" as never, params: [] as never });
};
const bal = (a: Address) =>
  pc.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [a] });
const job = (id: Hex) =>
  pc.readContract({ address: escrow, abi: disputeEscrowAbi, functionName: "getJob", args: [id] });
const statusName = async (id: Hex) =>
  SETTLEMENT_ADAPTERS["dispute-v1"].statuses[Number((await job(id)).status)];

let n = 0;
async function fundAndSubmit(): Promise<{ id: Hex; ev: Hex }> {
  const t = await now();
  const id = keccak256(toHex(`job-${++n}`));
  const quote = {
    jobId: id,
    vault,
    mandateId: MANDATE,
    provider: acct.provider.address,
    evaluator: acct.evaluator.address,
    platform: acct.platform.address,
    token,
    serviceVersionHash: SERVICE,
    termsHash: keccak256(toHex("terms")),
    workerFee: W,
    evaluatorFee: E,
    platformFee: P,
    quoteExpiry: t + 300n,
    deliveryDeadline: t + 600n,
    reviewDeadline: t + 1200n,
  };
  const sig = await acct.provider.signTypedData(quoteTypedData(CHAIN, quote) as never);
  await tx("agent", {
    address: vault,
    abi: fedoraVaultAbi,
    functionName: "fundJob",
    args: [quote, sig],
  });
  const ev = keccak256(toHex(`evidence-${id}`));
  await tx("provider", {
    address: escrow,
    abi: disputeEscrowAbi,
    functionName: "submit",
    args: [id, ev],
  });
  return { id, ev };
}

async function settle(id: Hex, ev: Hex, decision: 1 | 2) {
  const v = {
    jobId: id,
    evidenceHash: ev,
    decision,
    reasonHash: keccak256(toHex(`reason-${decision}`)),
    validUntil: (await now()) + 300n,
  };
  const sig = await acct.evaluator.signTypedData(verdictTypedData(CHAIN, escrow, v) as never);
  await tx("relayer", {
    address: escrow,
    abi: disputeEscrowAbi,
    functionName: "settle",
    args: [id, v, sig],
  });
}

async function resolve(id: Hex, ev: Hex, decision: 1 | 2) {
  const r = {
    jobId: id,
    evidenceHash: ev,
    decision,
    reasonHash: keccak256(toHex(`ruling-${decision}`)),
    validUntil: (await now()) + 600n,
  };
  const sig = await acct.arbitrator.signTypedData(resolutionTypedData(CHAIN, escrow, r) as never);
  await tx("relayer", {
    address: escrow,
    abi: disputeEscrowAbi,
    functionName: "resolve",
    args: [id, r, sig],
  });
}

async function claimAll(id: Hex) {
  for (const who of [acct.provider.address, acct.evaluator.address, acct.platform.address, vault]) {
    const owed = await pc.readContract({
      address: escrow,
      abi: disputeEscrowAbi,
      functionName: "claimable",
      args: [id, who],
    });
    if (owed > 0n)
      await tx("relayer", {
        address: escrow,
        abi: disputeEscrowAbi,
        functionName: "claim",
        args: [id, who],
      });
  }
}

beforeAll(async () => {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const port = (s.address() as { port: number }).port;
  await new Promise((r) => s.close(r));
  rpc = `http://127.0.0.1:${port}`;
  anvil = spawn(
    "anvil",
    ["--port", String(port), "--chain-id", String(CHAIN), "--hardfork", "shanghai", "--silent"],
    {
      stdio: "ignore",
    },
  );
  pc = createPublicClient({ transport: http(rpc), pollingInterval: 50 }) as PublicClient;
  for (let i = 0; ; i++) {
    try {
      await pc.getChainId();
      break;
    } catch {
      if (i > 100) throw new Error("anvil did not start");
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  for (const a of Object.values(acct))
    await pc.request({
      method: "anvil_setBalance" as never,
      params: [a.address, "0x56BC75E2D63100000"] as never,
    });
  const deploy = async (file: string, name: string, args: unknown[]) => {
    const { abi, bytecode } = art(file, name);
    const hash = await wallet("deployer").deployContract({ abi, bytecode, args } as never);
    return (await pc.waitForTransactionReceipt({ hash })).contractAddress as Address;
  };
  token = await deploy("MockTokens.sol", "MockERC20", []);
  escrow = await deploy("DisputeEscrow.sol", "DisputeEscrow", [
    token,
    acct.platform.address,
    acct.arbitrator.address,
    CHALLENGE,
    RESOLUTION,
  ]);
  factory = await deploy("VaultFactory.sol", "VaultFactory", [token, escrow]);
  await tx("deployer", {
    address: escrow,
    abi: disputeEscrowAbi,
    functionName: "bindFactory",
    args: [factory],
  });
  await tx("owner", {
    address: factory,
    abi: vaultFactoryAbi,
    functionName: "createVault",
    args: [],
  });
  vault = await pc.readContract({
    address: factory,
    abi: vaultFactoryAbi,
    functionName: "vaultOf",
    args: [acct.owner.address],
  });
  const mint = art("MockTokens.sol", "MockERC20").abi;
  await tx("deployer", {
    address: token,
    abi: mint,
    functionName: "mint",
    args: [acct.owner.address, 50_000_000n],
  });
  await tx("owner", {
    address: token,
    abi: erc20Abi,
    functionName: "approve",
    args: [vault, 50_000_000n],
  });
  await tx("owner", {
    address: vault,
    abi: fedoraVaultAbi,
    functionName: "deposit",
    args: [50_000_000n],
  });
  const t = await now();
  await tx("owner", {
    address: vault,
    abi: fedoraVaultAbi,
    functionName: "createMandate",
    args: [
      MANDATE,
      {
        agent: acct.agent.address,
        validFrom: t,
        validUntil: t + 86_400n * 30n,
        maxJobDuration: 3600n,
        totalCap: 40_000_000n,
        dailyCap: 40_000_000n,
        perJobCap: 3_000_000n,
      },
    ],
  });
  await tx("owner", {
    address: vault,
    abi: fedoraVaultAbi,
    functionName: "setAllowed",
    args: [MANDATE, SERVICE, acct.provider.address, acct.evaluator.address, true],
  });
}, 120_000);

afterAll(() => {
  anvil?.kill();
});

describe("dispute-v1 on chain, through the exported ABI and TypeScript typed data", () => {
  it("an undisputed ACCEPT finalizes after the window; nothing is credited before", async () => {
    const { id, ev } = await fundAndSubmit();
    await settle(id, ev, 1);
    expect(await statusName(id)).toBe("DECIDED");
    await expect(
      pc.simulateContract({
        address: escrow,
        abi: disputeEscrowAbi,
        functionName: "finalize",
        args: [id],
        account: acct.relayer,
      }),
    ).rejects.toThrow(/NotFinalizable/);
    await warp(CHALLENGE);
    const before = await bal(acct.provider.address);
    await tx("relayer", {
      address: escrow,
      abi: disputeEscrowAbi,
      functionName: "finalize",
      args: [id],
    });
    await claimAll(id);
    expect(await statusName(id)).toBe("COMPLETED");
    expect((await bal(acct.provider.address)) - before).toBe(W);
  });

  it("provider appeal: a REJECT disputed by the provider is resolved ACCEPT by the arbitrator", async () => {
    const { id, ev } = await fundAndSubmit();
    await settle(id, ev, 2);
    await tx("provider", {
      address: escrow,
      abi: disputeEscrowAbi,
      functionName: "dispute",
      args: [id, keccak256(toHex("the failing test was not agreed"))],
    });
    expect(await statusName(id)).toBe("DISPUTED");
    const before = await bal(acct.provider.address);
    await resolve(id, ev, 1);
    await claimAll(id);
    expect(await statusName(id)).toBe("COMPLETED");
    expect((await bal(acct.provider.address)) - before).toBe(W);
  });

  it("buyer dispute of an ACCEPT, resolved REJECT: refund to the vault, evaluator paid", async () => {
    const { id, ev } = await fundAndSubmit();
    await settle(id, ev, 1);
    await tx("owner", {
      address: escrow,
      abi: disputeEscrowAbi,
      functionName: "dispute",
      args: [id, keccak256(toHex("section 3 is missing"))],
    });
    const vb = await bal(vault);
    const eb = await bal(acct.evaluator.address);
    await resolve(id, ev, 2);
    await claimAll(id);
    expect(await statusName(id)).toBe("REJECTED");
    expect((await bal(vault)) - vb).toBe(W + P);
    expect((await bal(acct.evaluator.address)) - eb).toBe(E);
  });

  it("an unresolved dispute falls back to the evaluator's verdict; a late resolution is refused", async () => {
    const { id, ev } = await fundAndSubmit();
    await settle(id, ev, 1);
    await tx("owner", {
      address: escrow,
      abi: disputeEscrowAbi,
      functionName: "dispute",
      args: [id, keccak256(toHex("x"))],
    });
    await warp(RESOLUTION);
    await expect(resolve(id, ev, 2)).rejects.toThrow(/DeadlinePassed/);
    await tx("relayer", {
      address: escrow,
      abi: disputeEscrowAbi,
      functionName: "finalize",
      args: [id],
    });
    await claimAll(id);
    expect(await statusName(id)).toBe("COMPLETED");
  });

  it("only the losing party disputes, once; the mandate agent and strangers cannot", async () => {
    const { id, ev } = await fundAndSubmit();
    await settle(id, ev, 1);
    for (const r of ["agent", "provider", "relayer", "arbitrator"] as const)
      await expect(
        pc.simulateContract({
          address: escrow,
          abi: disputeEscrowAbi,
          functionName: "dispute",
          args: [id, keccak256(toHex("y"))],
          account: acct[r],
        }),
      ).rejects.toThrow(/NotDisputant/);
    await tx("owner", {
      address: escrow,
      abi: disputeEscrowAbi,
      functionName: "dispute",
      args: [id, keccak256(toHex("y"))],
    });
    await expect(
      pc.simulateContract({
        address: escrow,
        abi: disputeEscrowAbi,
        functionName: "dispute",
        args: [id, keccak256(toHex("again"))],
        account: acct.owner,
      }),
    ).rejects.toThrow(/InvalidStatus/);
  });

  it("conservation: after every job above is claimed, the escrow holds exactly what is still owed", async () => {
    const liabilities = await pc.readContract({
      address: escrow,
      abi: disputeEscrowAbi,
      functionName: "totalLiabilities",
    });
    expect(await bal(escrow)).toBe(liabilities);
    expect(liabilities).toBe(TOTAL); // the last job is still DISPUTED, nothing credited yet
  });
});
