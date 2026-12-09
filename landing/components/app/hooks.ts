"use client";

import { type ApiState, useApi } from "@/lib/api";

export interface MandateView {
  id: string;
  status: string;
  chainId: number;
  vault: string;
  ownerAddress: string;
  mandateId: string;
  agentAddress: string;
  validFrom: number;
  validUntil: number;
  maxJobDuration: number;
  totalCap: string;
  dailyCap: string;
  perJobCap: string;
  allowed: unknown;
  syncedAt: string | null;
}

export interface Page<T> {
  data: T[];
  nextCursor: string | null;
}

/** The workspace's mandates (GET /v1/mandates), newest first; ACTIVE only when asked. */
export function useMandates(org: string, status?: "ACTIVE" | "PREPARED" | "REVOKED"): ApiState<Page<MandateView>> {
  return useApi<Page<MandateView>>(`/v1/mandates?limit=100${status ? `&status=${status}` : ""}`, org);
}
