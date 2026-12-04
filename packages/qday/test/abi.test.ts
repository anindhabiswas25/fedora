import { toEventSignature } from "viem";
import { describe, expect, it } from "vitest";
import { fedoraTypes, fedoraVaultAbi, jobEscrowAbi, vaultFactoryAbi } from "../src/index.ts";

type AbiItem = {
  type: string;
  name?: string;
  inputs?: readonly {
    name: string;
    type: string;
    components?: readonly { name: string; type: string }[];
  }[];
};

const fn = (abi: readonly AbiItem[], name: string) => {
  const item = abi.find((i) => i.type === "function" && i.name === name);
  if (!item) throw new Error(`missing function ${name}`);
  return item;
};
const events = (abi: readonly AbiItem[]) =>
  abi
    .filter((i) => i.type === "event")
    .map((e) => toEventSignature(e as Parameters<typeof toEventSignature>[0]));

describe("contract ABI vs EIP-712 types", () => {
  it("FedoraVault.fundJob takes the Quote struct in the signed field order", () => {
    const quote = fn(fedoraVaultAbi, "fundJob").inputs?.[0]?.components;
    expect(quote?.map((c) => [c.name, c.type])).toEqual(
      fedoraTypes.Quote.map((f) => [f.name, f.type]),
    );
  });

  it("JobEscrow.settle takes the Verdict struct in the signed field order", () => {
    const verdict = fn(jobEscrowAbi, "settle").inputs?.[1]?.components;
    expect(verdict?.map((c) => [c.name, c.type])).toEqual(
      fedoraTypes.Verdict.map((f) => [f.name, f.type]),
    );
  });

  it("exposes the PRD §14 events with frozen signatures", () => {
    expect(events(jobEscrowAbi)).toEqual(
      expect.arrayContaining([
        "JobFunded(bytes32,address,address,bytes32,uint256)",
        "EvidenceSubmitted(bytes32,bytes32)",
        "JobFinalized(bytes32,uint8,bytes32)",
        "ClaimCredited(bytes32,address,uint256)",
        "ClaimPaid(bytes32,address,uint256)",
        "FactoryBound(address)",
      ]),
    );
    expect(events(fedoraVaultAbi)).toEqual(
      expect.arrayContaining([
        "Deposited(address,uint256)",
        "Withdrawn(address,uint256)",
        "MandateCreated(bytes32,address)",
        "MandateRevoked(bytes32)",
        "AllowedChanged(bytes32,bytes32,bool)",
        "JobReserved(bytes32,bytes32,uint256,uint256)",
      ]),
    );
    expect(events(vaultFactoryAbi)).toEqual(["VaultCreated(address,address)"]);
  });

  it("has no privileged sweep, upgrade or arbitrary-call surface (ADR-001)", () => {
    const names = [...jobEscrowAbi, ...fedoraVaultAbi, ...vaultFactoryAbi]
      .filter((i) => i.type === "function")
      .map((i) => (i as AbiItem).name ?? "");
    for (const forbidden of [
      "sweep",
      "upgradeTo",
      "upgradeToAndCall",
      "execute",
      "multicall",
      "setPlatform",
      "pause",
      "transferOwnership",
      "rescue",
    ]) {
      expect(names).not.toContain(forbidden);
    }
  });
});
