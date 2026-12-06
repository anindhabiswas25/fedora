import type { Candidate, DataClass } from "@fedora/policy";
import type { ServiceManifest } from "@fedora/schemas";
import type { Db } from "./db.ts";

/**
 * Loads registry rows as policy candidates. Capacity counts quotes that hold a slot: pending or signed
 * and unexpired, or funded into a job that is not finished yet (FUNDED or SUBMITTED).
 */
export interface CatalogRow extends Candidate {
  orgId: string;
  providerId: string;
  providerName: string;
  firstParty: boolean;
  version: string;
  manifest: ServiceManifest;
  payoutAddress: `0x${string}`;
  endpoint: string;
  qualificationId: string | null;
}

/**
 * SQL condition on a quote row `qt`: does it hold one of the version's concurrency slots? An open quote
 * holds one until it expires; a funded job holds one until it is final. A quote whose job is already final
 * holds none, even while the quote itself has not expired (a quote keeps its SIGNED status for life).
 */
export const SLOT_HELD = `((qt.status IN ('PENDING_SIGNATURE', 'SIGNED') AND qt.quote_expiry > now()
    AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.quote_id = qt.id
                     AND j.status IN ('COMPLETED', 'REJECTED', 'EXPIRED')))
  OR EXISTS (SELECT 1 FROM jobs j WHERE j.quote_id = qt.id AND j.status IN ('FUNDED', 'SUBMITTED')))`;

interface Row {
  id: string;
  org_id: string;
  service_id: string;
  version: string;
  status: string;
  manifest: ServiceManifest;
  service_version_hash: `0x${string}`;
  payout_address: `0x${string}`;
  price_base_units: string;
  endpoint: string;
  provider_id: string;
  display_name: string;
  first_party: boolean;
  qualification_id: string | null;
  qualification_expires_at: Date | null;
  report: { trials?: number; validDeliveries?: number } | null;
  in_flight: string;
}

export async function loadCatalog(
  db: Db,
  filter: { serviceVersionId?: string; activeOnly?: boolean; capability?: string },
): Promise<CatalogRow[]> {
  const rows = await db<Row[]>`
    SELECT sv.id, sv.org_id, sv.service_id, sv.version, sv.status, sv.manifest, sv.service_version_hash,
           sv.payout_address, sv.price_base_units::text, sv.endpoint,
           p.id AS provider_id, p.display_name, p.first_party,
           q.id AS qualification_id, q.expires_at AS qualification_expires_at, q.report,
           (SELECT count(*) FROM quotes qt
             WHERE qt.service_version_id = sv.id AND ${db.unsafe(SLOT_HELD)})::text AS in_flight
      FROM service_versions sv
      JOIN services s ON s.id = sv.service_id
      JOIN providers p ON p.id = s.provider_id
      LEFT JOIN LATERAL (
        SELECT id, expires_at, report FROM qualifications
         WHERE service_version_id = sv.id AND status = 'QUALIFIED'
         ORDER BY expires_at DESC LIMIT 1) q ON true
     WHERE sv.schema_version = '1.0'   -- the v1 catalog reads v1 manifests only (ADR-010 §7)
       ${filter.serviceVersionId ? db`AND sv.id = ${filter.serviceVersionId}` : db``}
       ${filter.activeOnly ? db`AND sv.status = 'ACTIVE'` : db``}
       ${filter.capability ? db`AND s.capability = ${filter.capability}` : db``}`;
  return rows.map(toCandidate);
}

function toCandidate(r: Row): CatalogRow {
  const trials = r.report?.trials;
  const valid = r.report?.validDeliveries;
  return {
    serviceVersionId: r.id,
    serviceId: r.service_id,
    serviceVersionHash: r.service_version_hash,
    status: r.status,
    capability: r.manifest.capability,
    evaluationProfile: r.manifest.evaluationProfile,
    dataClassMax: r.manifest.dataClassMax as DataClass,
    priceBaseUnits: BigInt(r.price_base_units),
    qualificationExpiresAt: r.qualification_expires_at
      ? Math.floor(r.qualification_expires_at.getTime() / 1000)
      : null,
    quality:
      Number.isSafeInteger(trials) && Number.isSafeInteger(valid)
        ? { validDeliveries: valid as number, trials: trials as number }
        : null,
    maxConcurrency: r.manifest.maxConcurrency,
    inFlight: Number(r.in_flight),
    orgId: r.org_id,
    providerId: r.provider_id,
    providerName: r.display_name,
    firstParty: r.first_party,
    version: r.version,
    manifest: r.manifest,
    payoutAddress: r.payout_address,
    endpoint: r.endpoint,
    qualificationId: r.qualification_id,
  };
}

/** Public view of a catalog entry (no internal-only fields). */
export function publicEntry(c: CatalogRow) {
  return {
    serviceVersionId: c.serviceVersionId,
    serviceId: c.serviceId,
    version: c.version,
    status: c.status,
    serviceVersionHash: c.serviceVersionHash,
    provider: { id: c.providerId, name: c.providerName, firstParty: c.firstParty },
    capability: c.capability,
    evaluationProfile: c.evaluationProfile,
    dataClassMax: c.dataClassMax,
    priceBaseUnits: c.priceBaseUnits.toString(),
    payoutAddress: c.payoutAddress,
    maxRuntimeSeconds: c.manifest.maxRuntimeSeconds,
    retentionDays: c.manifest.retentionDays,
    runtimeTier: c.manifest.runtimeTier,
    trainingOnCustomerData: c.manifest.trainingOnCustomerData,
    qualification: c.qualificationId
      ? {
          id: c.qualificationId,
          expiresAt: c.qualificationExpiresAt
            ? new Date(c.qualificationExpiresAt * 1000).toISOString()
            : null,
          // Raw counts only (PRD §19); null means not yet measured.
          observed: c.quality,
        }
      : null,
  };
}
