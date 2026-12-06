import { type BuyerClient, FedoraApiError } from "@fedora/buyer-sdk";
import { quoteFromAgreement, quoteToWire } from "@fedora/qday";
import type { AgreementV2 } from "@fedora/schemas";
import type { Address, Hex } from "viem";
import { preparedMismatch } from "../gateway.ts";
import type { FundingSigner } from "../signer.ts";

/**
 * The buyer's operations runner (plan Step 11; ADR-014). The platform keeps schedules and workflows; the
 * runner, holding only a scoped signer, ticks them and funds what they quoted.
 *
 * W-02: a funding attempt has an external effect (a transaction) whose outcome can be uncertain, e.g. the
 * signer sent it and the process died before reporting. So before every attempt the runner reconciles:
 * if the job already exists (reported, or indexed from the chain), it does not fund again. The escrow is
 * the final guard: a second fundJob for the same jobId reverts (JobExists), so no payment is duplicated.
 */
export interface RunnerPolicy {
  chainId: number;
  vault: Address;
  mandateId: Hex;
  /** Largest total the runner funds without a human, base units. */
  maxPerJobBaseUnits: bigint;
}

export type FundAction =
  | { quoteId: string; jobId: Hex; outcome: "FUNDED"; txHash: Hex }
  | { quoteId: string; jobId: Hex; outcome: "ALREADY_FUNDED"; status: string }
  | { quoteId: string; jobId: Hex; outcome: "REFUSED"; reasons: string[] }
  | { quoteId: string; jobId: Hex; outcome: "UNCERTAIN"; detail: string };

interface FundingRequest {
  source: string;
  sourceId: string;
  quoteId: string;
  jobId: Hex;
  mandateId: string;
  totalBaseUnits: string;
}

export function createOperationsRunner(o: {
  client: BuyerClient;
  signer: FundingSigner;
  policy: RunnerPolicy;
}) {
  const { client, policy } = o;

  async function existingJob(jobId: Hex): Promise<string | null> {
    try {
      return (await client.v2.getJob(jobId)).status;
    } catch (e) {
      if (e instanceof FedoraApiError && e.status === 404) return null;
      throw e;
    }
  }

  /** One pass: fund every signed, unfunded quote the platform lists, reconciling first. */
  async function fundPending(): Promise<FundAction[]> {
    const list = (await client.call("GET", "/v2/funding-requests")) as { data: FundingRequest[] };
    const actions: FundAction[] = [];
    for (const r of list.data) {
      const base = { quoteId: r.quoteId, jobId: r.jobId };
      if (r.mandateId.toLowerCase() !== policy.mandateId.toLowerCase()) {
        actions.push({ ...base, outcome: "REFUSED", reasons: ["MANDATE_MISMATCH"] });
        continue;
      }
      // Reconcile before any effect: an earlier attempt may have funded it already.
      const status = await existingJob(r.jobId);
      if (status !== null) {
        actions.push({ ...base, outcome: "ALREADY_FUNDED", status });
        continue;
      }
      const q = await client.v2.getQuote(r.quoteId);
      const a = q.agreement as unknown as AgreementV2;
      const total = BigInt(a.price.worker) + BigInt(a.price.evaluator) + BigInt(a.price.platform);
      if (total > policy.maxPerJobBaseUnits) {
        actions.push({ ...base, outcome: "REFUSED", reasons: ["ABOVE_RUNNER_LIMIT"] });
        continue;
      }
      const expected = quoteFromAgreement(a);
      let prep: Awaited<ReturnType<BuyerClient["v2"]["prepareJob"]>>;
      try {
        prep = await client.v2.prepareJob(r.quoteId, policy.mandateId, {
          idempotencyKey: `runner:prepare:${r.quoteId}`,
        });
      } catch (e) {
        if (!(e instanceof FedoraApiError)) throw e;
        const reasons = (e.details as { reasons?: string[] } | undefined)?.reasons ?? [];
        actions.push({ ...base, outcome: "REFUSED", reasons: [e.code, ...reasons] });
        continue;
      }
      const mismatch = preparedMismatch(prep, expected, policy);
      if (mismatch.length > 0) {
        actions.push({ ...base, outcome: "REFUSED", reasons: mismatch });
        continue;
      }
      let funded: Awaited<ReturnType<FundingSigner["fund"]>>;
      try {
        funded = await o.signer.fund({ ...prep.transaction, expect: quoteToWire(expected) });
      } catch (e) {
        // The transaction may or may not have been sent: the next pass reconciles, never blindly retries.
        actions.push({ ...base, outcome: "UNCERTAIN", detail: (e as Error).message });
        continue;
      }
      if (!funded.ok) {
        actions.push({ ...base, outcome: "REFUSED", reasons: funded.reasons });
        continue;
      }
      await client.v2.reportFunding(r.jobId, funded.txHash, {
        idempotencyKey: `runner:fund:${r.quoteId}`,
      });
      actions.push({ ...base, outcome: "FUNDED", txHash: funded.txHash });
    }
    return actions;
  }

  return {
    fundPending,
    tickSchedule: (id: string) => client.call("POST", `/v2/schedules/${id}/tick`, {}),
    advanceWorkflow: (runId: string) =>
      client.call("POST", `/v2/workflow-runs/${runId}/advance`, {}),
  };
}
