import { FedoraError } from "@fedora/domain";
import type { MandateState } from "@fedora/policy";
import { utcDay } from "@fedora/policy";
import { fedoraVaultAbi, jobEscrowAbi, type QuoteMessage, vaultFactoryAbi } from "@fedora/qday";
import {
  type Address,
  createPublicClient,
  encodeFunctionData,
  erc20Abi,
  type Hex,
  http,
  type PublicClient,
} from "viem";
import type { Config } from "./config.ts";

/**
 * Read-only chain adapter. The backend never holds owner keys (PRD §09): writes are returned as unsigned
 * transaction requests for the owner (or the scoped agent signer) to sign.
 */
export interface TxRequest {
  chainId: number;
  to: Address;
  data: Hex;
  /** Native value in wei, as a string. Always "0" for Fedora calls. */
  value: "0";
  description: string;
}

export interface Chain {
  blockTimestamp(): Promise<bigint>;
  predictVault(owner: Address): Promise<Address>;
  vaultExists(vault: Address): Promise<boolean>;
  escrowPlatform(): Promise<Address>;
  mandateState(input: {
    vault: Address;
    mandateId: Hex;
    serviceHash: Hex;
    provider: Address;
    evaluator: Address;
    now: bigint;
  }): Promise<MandateState>;
  createVaultTx(): TxRequest;
  createMandateTx(vault: Address, mandateId: Hex, m: MandateParams): TxRequest;
  setAllowedTx(
    vault: Address,
    mandateId: Hex,
    serviceHash: Hex,
    provider: Address,
    evaluator: Address,
  ): TxRequest;
  revokeMandateTx(vault: Address, mandateId: Hex): TxRequest;
  approveTx(spender: Address, amount: bigint): TxRequest;
  depositTx(vault: Address, amount: bigint): TxRequest;
  fundJobTx(quote: QuoteMessage, signature: Hex): TxRequest;
}

export interface MandateParams {
  agent: Address;
  validFrom: bigint;
  validUntil: bigint;
  maxJobDuration: bigint;
  totalCap: bigint;
  dailyCap: bigint;
  perJobCap: bigint;
}

/** Maps RPC failures to CHAIN_UNAVAILABLE (503, retryable) without leaking RPC error text. */
async function rpc<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    throw new FedoraError("CHAIN_UNAVAILABLE", "chain read failed", {
      cause: err instanceof Error ? err.name : "unknown",
    });
  }
}

export function createChain(config: Config, client?: PublicClient): Chain {
  const pc =
    client ??
    (createPublicClient({
      transport: http(config.rpcUrl, { timeout: 10_000, retryCount: 2 }),
    }) as PublicClient);
  const tx = (to: Address, data: Hex, description: string): TxRequest => ({
    chainId: config.chainId,
    to,
    data,
    value: "0",
    description,
  });

  return {
    async blockTimestamp() {
      return rpc(async () => (await pc.getBlock({ blockTag: "latest" })).timestamp);
    },
    async predictVault(owner) {
      return rpc(() =>
        pc.readContract({
          address: config.vaultFactory,
          abi: vaultFactoryAbi,
          functionName: "predictVault",
          args: [owner],
        }),
      );
    },
    async vaultExists(vault) {
      return rpc(async () => {
        const code = await pc.getCode({ address: vault });
        return code !== undefined && code !== "0x";
      });
    },
    async escrowPlatform() {
      return rpc(() =>
        pc.readContract({ address: config.escrow, abi: jobEscrowAbi, functionName: "platform" }),
      );
    },
    async mandateState({ vault, mandateId, serviceHash, provider, evaluator, now }) {
      if (!(await this.vaultExists(vault))) {
        return emptyMandate();
      }
      const v = { address: vault, abi: fedoraVaultAbi } as const;
      return rpc(async () => {
        const [m, allowed, cumulative, daily, available, owner] = await Promise.all([
          pc.readContract({ ...v, functionName: "getMandate", args: [mandateId] }),
          pc.readContract({
            ...v,
            functionName: "isAllowed",
            args: [mandateId, serviceHash, provider, evaluator],
          }),
          pc.readContract({ ...v, functionName: "cumulativeReserved", args: [mandateId] }),
          pc.readContract({ ...v, functionName: "dailyReserved", args: [mandateId, utcDay(now)] }),
          pc.readContract({ ...v, functionName: "availableBalance" }),
          pc.readContract({ ...v, functionName: "owner" }),
        ]);
        return {
          exists: m.exists,
          active: m.active,
          agent: m.agent,
          validFrom: BigInt(m.validFrom),
          validUntil: BigInt(m.validUntil),
          maxJobDuration: BigInt(m.maxJobDuration),
          totalCap: m.totalCap,
          dailyCap: m.dailyCap,
          perJobCap: m.perJobCap,
          cumulativeReserved: cumulative,
          dailyReserved: daily,
          vaultOwner: owner,
          vaultAvailable: available,
          tupleApproved: allowed,
        };
      });
    },
    createVaultTx() {
      return tx(
        config.vaultFactory,
        encodeFunctionData({ abi: vaultFactoryAbi, functionName: "createVault" }),
        "Create your Fedora vault (VaultFactory.createVault)",
      );
    },
    createMandateTx(vault, mandateId, m) {
      return tx(
        vault,
        encodeFunctionData({
          abi: fedoraVaultAbi,
          functionName: "createMandate",
          args: [mandateId, m],
        }),
        "Create the spending mandate (FedoraVault.createMandate)",
      );
    },
    setAllowedTx(vault, mandateId, serviceHash, provider, evaluator) {
      return tx(
        vault,
        encodeFunctionData({
          abi: fedoraVaultAbi,
          functionName: "setAllowed",
          args: [mandateId, serviceHash, provider, evaluator, true],
        }),
        `Approve service ${serviceHash.slice(0, 10)}… with provider ${provider} and evaluator ${evaluator}`,
      );
    },
    revokeMandateTx(vault, mandateId) {
      return tx(
        vault,
        encodeFunctionData({
          abi: fedoraVaultAbi,
          functionName: "revokeMandate",
          args: [mandateId],
        }),
        "Revoke the mandate (FedoraVault.revokeMandate)",
      );
    },
    approveTx(spender, amount) {
      return tx(
        config.token,
        encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [spender, amount] }),
        `Allow your vault to pull ${amount} base units of the stablecoin (ERC-20 approve)`,
      );
    },
    depositTx(vault, amount) {
      return tx(
        vault,
        encodeFunctionData({ abi: fedoraVaultAbi, functionName: "deposit", args: [amount] }),
        `Deposit ${amount} base units into your vault (FedoraVault.deposit)`,
      );
    },
    fundJobTx(quote, signature) {
      return tx(
        quote.vault,
        encodeFunctionData({
          abi: fedoraVaultAbi,
          functionName: "fundJob",
          args: [quote, signature],
        }),
        "Fund the job from the vault (FedoraVault.fundJob)",
      );
    },
  };
}

function emptyMandate(): MandateState {
  return {
    exists: false,
    active: false,
    agent: "0x0000000000000000000000000000000000000000",
    validFrom: 0n,
    validUntil: 0n,
    maxJobDuration: 0n,
    totalCap: 0n,
    dailyCap: 0n,
    perJobCap: 0n,
    cumulativeReserved: 0n,
    dailyReserved: 0n,
    vaultOwner: "0x0000000000000000000000000000000000000000",
    vaultAvailable: 0n,
    tupleApproved: false,
  };
}
