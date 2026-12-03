import { describe, expect, it } from "vitest";
import { FedoraError } from "../src/errors.ts";
import { sha256Label } from "../src/hashing.ts";
import { isBytes32, newId, randomBytes32, ulid } from "../src/ids.ts";
import {
  canTransitionJob,
  canTransitionProvider,
  isTerminalJobState,
  OnChainJobStatus,
} from "../src/states.ts";

describe("state machines", () => {
  it("freezes the on-chain enum order", () => {
    expect(OnChainJobStatus).toEqual({
      NONE: 0,
      FUNDED: 1,
      SUBMITTED: 2,
      COMPLETED: 3,
      REJECTED: 4,
      EXPIRED: 5,
    });
  });

  it("allows only the PRD §13 job transitions", () => {
    expect(canTransitionJob("FUNDED", "SUBMITTED")).toBe(true);
    expect(canTransitionJob("FUNDED", "EXPIRED")).toBe(true);
    expect(canTransitionJob("FUNDED", "COMPLETED")).toBe(false);
    expect(canTransitionJob("SUBMITTED", "REJECTED")).toBe(true);
    for (const terminal of ["COMPLETED", "REJECTED", "EXPIRED"] as const) {
      expect(isTerminalJobState(terminal)).toBe(true);
      expect(canTransitionJob(terminal, "FUNDED")).toBe(false);
    }
  });

  it("allows only the PRD §07 provider transitions", () => {
    expect(canTransitionProvider("DRAFT", "ACTIVE")).toBe(false);
    expect(canTransitionProvider("QUALIFIED", "ACTIVE")).toBe(true);
    expect(canTransitionProvider("QUALIFYING", "FAILED")).toBe(true);
    expect(canTransitionProvider("RETIRED", "ACTIVE")).toBe(false);
  });
});

describe("ids and hashing", () => {
  it("creates bytes32 and sortable ULIDs", () => {
    expect(isBytes32(randomBytes32())).toBe(true);
    expect(randomBytes32()).not.toBe(randomBytes32());
    expect(ulid(0)).toMatch(/^0000000000[0-9A-Z]{16}$/);
    expect(ulid(1) < ulid(2)).toBe(true);
    expect(newId("svc")).toMatch(/^svc_[0-9A-Z]{26}$/);
  });

  it("labels SHA-256 digests", () => {
    expect(sha256Label("abc")).toBe(
      "sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });
});

describe("errors", () => {
  it("maps codes to the PRD §21 status classes", () => {
    const e = new FedoraError("BUDGET_EXCEEDED", "over per-job cap");
    expect(e.status).toBe(403);
    expect(new FedoraError("CHAIN_UNAVAILABLE", "rpc down").retryable).toBe(true);
    expect(e.toErrorObject("req_1")).toEqual({
      code: "BUDGET_EXCEEDED",
      message: "over per-job cap",
      requestId: "req_1",
      retryable: false,
    });
  });
});
