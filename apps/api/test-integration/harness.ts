import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fedoraVaultAbi, jobEscrowAbi } from "@fedora/qday";
import type { FastifyInstance } from "fastify";
import {
  type Account,
  type Address,
  createPublicClient,
  createWalletClient,
  type Hex,
  http,
  type PublicClient,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { buildApp } from "../src/app.ts";
import { prepareDatabase } from "../src/catalog-registry.ts";
import { createChain, type TxRequest } from "../src/chain.ts";
import { type Config, loadConfig } from "../src/config.ts";
import { connect, type Sql } from "../src/db.ts";

/**
 * Integration stack: a private Anvil chain with freshly deployed contracts and a mock 6-decimal token,
 * a throwaway Postgres database, and the API. Nothing is shared with the localnet or other test files.
 */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const ADMIN_DB_URL =
  process.env.TEST_DATABASE_URL ?? "postgres://fedora:fedora-local-only@127.0.0.1:55432/fedora";
const CHAIN_ID = 31337;

const artifact = (file: string, name: string) => {
  const a = JSON.parse(
    readFileSync(path.join(ROOT, "contracts/out", file, `${name}.json`), "utf8"),
  );
  return { abi: a.abi, bytecode: a.bytecode.object as Hex };
};

export type Role =
  | "deployer"
  | "platform"
  | "evaluator"
  | "ownerA"
  | "agentA"
  | "ownerB"
  | "providerP"
  | "providerQ";

export interface Stack {
  config: Config;
  sql: Sql;
  app: FastifyInstance;
  rpcUrl: string;
  publicClient: PublicClient;
  accounts: Record<Role, Account & { privateKey: Hex }>;
  token: Address;
  escrow: Address;
  factory: Address;
  /** Sends a prepared transaction from an account and waits for success. */
  send(from: Role, tx: TxRequest): Promise<Hex>;
  /** Builds a second API instance on the same DB and chain with a shifted clock. */
  appWithClockOffset(seconds: number): Promise<FastifyInstance>;
  /** Builds a second API instance on the same DB and chain with changed configuration. */
  appWithConfig(patch: Partial<Config>): Promise<FastifyInstance>;
  stop(): Promise<void>;
}

async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const port = (s.address() as AddressInfo).port;
  await new Promise((r) => s.close(r));
  return port;
}

export async function startStack(env: Record<string, string> = {}): Promise<Stack> {
  const port = await freePort();
  const rpcUrl = `http://127.0.0.1:${port}`;
  const anvil: ChildProcess = spawn(
    "anvil",
    ["--port", String(port), "--chain-id", String(CHAIN_ID), "--hardfork", "shanghai", "--silent"],
    { stdio: "ignore" },
  );
  const publicClient = createPublicClient({
    transport: http(rpcUrl),
    pollingInterval: 50,
  }) as PublicClient;
  for (let i = 0; ; i++) {
    try {
      await publicClient.getChainId();
      break;
    } catch {
      if (i > 100) throw new Error("anvil did not start");
      await new Promise((r) => setTimeout(r, 100));
    }
  }

  const roles: Role[] = [
    "deployer",
    "platform",
    "evaluator",
    "ownerA",
    "agentA",
    "ownerB",
    "providerP",
    "providerQ",
  ];
  const accounts = Object.fromEntries(
    roles.map((r) => {
      const pk = generatePrivateKey();
      return [r, Object.assign(privateKeyToAccount(pk), { privateKey: pk })];
    }),
  ) as Stack["accounts"];
  for (const a of Object.values(accounts)) {
    await publicClient.request({
      method: "anvil_setBalance" as never,
      params: [a.address, "0x56BC75E2D63100000"] as never, // 100 ETH
    });
  }
  const wallet = (role: Role) =>
    createWalletClient({ account: accounts[role], transport: http(rpcUrl), chain: foundry });
  const deploy = async (file: string, name: string, args: unknown[]) => {
    const { abi, bytecode } = artifact(file, name);
    const hash = await wallet("deployer").deployContract({ abi, bytecode, args } as never);
    const r = await publicClient.waitForTransactionReceipt({ hash });
    return r.contractAddress!.toLowerCase() as Address;
  };
  const token = await deploy("MockTokens.sol", "MockERC20", []);
  const escrow = await deploy("JobEscrow.sol", "JobEscrow", [token, accounts.platform.address]);
  const factory = await deploy("VaultFactory.sol", "VaultFactory", [token, escrow]);
  await publicClient.waitForTransactionReceipt({
    hash: await wallet("deployer").writeContract({
      address: escrow,
      abi: jobEscrowAbi,
      functionName: "bindFactory",
      args: [factory],
    }),
  });
  for (const owner of ["ownerA", "ownerB"] as const) {
    await publicClient.waitForTransactionReceipt({
      hash: await wallet("deployer").writeContract({
        address: token,
        abi: artifact("MockTokens.sol", "MockERC20").abi,
        functionName: "mint",
        args: [accounts[owner].address, 100_000_000n],
      }),
    });
  }

  const dbName = `fedora_it_${randomBytes(6).toString("hex")}`;
  const admin = connect(ADMIN_DB_URL, { max: 1 });
  await admin.unsafe(`CREATE DATABASE ${dbName}`);
  const dbUrl = ADMIN_DB_URL.replace(/\/[^/]*$/, `/${dbName}`);
  const sql = connect(dbUrl, { max: 10 });
  await prepareDatabase(sql);

  const config = loadConfig({
    DATABASE_URL: dbUrl,
    QDAY_RPC_URL: rpcUrl,
    CHAIN_ID: String(CHAIN_ID),
    TOKEN_ADDRESS: token,
    VAULT_FACTORY_ADDRESS: factory,
    ESCROW_ADDRESS: escrow,
    PLATFORM_FEE_ADDRESS: accounts.platform.address,
    EVALUATOR_ADDRESS: accounts.evaluator.address,
    LOG_LEVEL: "silent",
    ...env,
  });
  const chain = createChain(config, publicClient);
  const app = await buildApp({ config, sql, chain });
  const extraApps: FastifyInstance[] = [];

  return {
    config,
    sql,
    app,
    rpcUrl,
    publicClient,
    accounts,
    token,
    escrow,
    factory,
    async send(from, tx) {
      const hash = await wallet(from).sendTransaction({ to: tx.to, data: tx.data, value: 0n });
      const r = await publicClient.waitForTransactionReceipt({ hash });
      if (r.status !== "success") throw new Error(`transaction reverted: ${tx.description}`);
      return hash;
    },
    async appWithClockOffset(seconds) {
      const a = await buildApp({
        config,
        sql,
        chain,
        now: () => Math.floor(Date.now() / 1000) + seconds,
      });
      extraApps.push(a);
      return a;
    },
    async appWithConfig(patch) {
      const a = await buildApp({ config: { ...config, ...patch }, sql, chain });
      extraApps.push(a);
      return a;
    },
    async stop() {
      for (const a of [app, ...extraApps]) await a.close();
      await sql.end({ timeout: 5 });
      await admin.unsafe(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
      await admin.end({ timeout: 5 });
      anvil.kill();
    },
  };
}

/** A minimal HTTP server standing in for a provider's endpoint (reached through DEV_PROVIDER_ROUTES). */
export async function providerEndpoint(): Promise<{
  url: string;
  serve(challengeId: string, token: string): void;
  close(): Promise<void>;
  server: Server;
}> {
  const tokens = new Map<string, string>();
  const server = createServer((req, res) => {
    const m = /^\/\.well-known\/fedora-challenge\/([A-Za-z0-9_]+)$/.exec(req.url ?? "");
    const token = m ? tokens.get(m[1]!) : undefined;
    if (!token) {
      res.writeHead(404).end("not found");
      return;
    }
    res.writeHead(200, { "content-type": "text/plain" }).end(token);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    serve: (id, token) => tokens.set(id, token),
    close: () => new Promise((r) => server.close(() => r())),
    server,
  };
}

export { fedoraVaultAbi, jobEscrowAbi };
