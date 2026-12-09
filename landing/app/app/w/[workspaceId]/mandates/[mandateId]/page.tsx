"use client";

import { use, useState } from "react";
import type { MandateView } from "@/components/app/hooks";
import { ActionResult, ApiView, RawRecord, TxRunner } from "@/components/app/kit";
import { useWorkspace } from "@/components/app/shell";
import { AddressLink, Amount, Crumbs, Hash, KV, Notice, PageHeader, StatusBadge } from "@/components/ui";
import { api, newIdempotencyKey, useApi } from "@/lib/api";
import { utc } from "@/lib/format";
import type { TxRequest } from "@/lib/wallet";

/** B14: one mandate, synced from chain on request; revoke is an owner transaction. */
export default function MandatePage({ params }: { params: Promise<{ mandateId: string }> }) {
  const { mandateId: id } = use(params);
  const { org, base } = useWorkspace();
  const m = useApi<MandateView>(`/v1/mandates/${encodeURIComponent(id)}`, org);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [revoke, setRevoke] = useState<{ signer: string; transactions: TxRequest[] } | null>(null);

  async function sync() {
    setBusy(true);
    setError(null);
    try {
      await api(`/v1/mandates/${id}/sync`, { method: "POST", org, body: {}, idempotencyKey: newIdempotencyKey() });
      m.reload();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  async function prepareRevoke() {
    setBusy(true);
    setError(null);
    try {
      setRevoke(await api(`/v1/mandates/${id}/revoke`, { method: "POST", org, body: {}, idempotencyKey: newIdempotencyKey() }));
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <Crumbs items={[{ href: `${base}/wallet`, label: "Wallet and mandates" }, { label: id }]} />
      <ApiView s={m} what="this mandate">
        {(d) => (
          <div className="stack">
            <PageHeader title="Mandate" sub={<span className="mono-sm">{d.id}</span>} actions={<StatusBadge status={d.status} />} />
            {d.status === "PREPARED" && <Notice tone="info">Prepared but not yet confirmed on chain. Send the transactions from the creation page, then sync.</Notice>}
            <KV rows={[
              ["Per job", <Amount key="p" baseUnits={d.perJobCap} />],
              ["Per day", <Amount key="d" baseUnits={d.dailyCap} />],
              ["Total", <Amount key="t" baseUnits={d.totalCap} />],
              ["Valid", `${utc(d.validFrom)} to ${utc(d.validUntil)}`],
              ["Longest job", `${d.maxJobDuration} s`],
              ["Owner", <AddressLink key="o" address={d.ownerAddress} />],
              ["Agent", <AddressLink key="a" address={d.agentAddress} />],
              ["Vault", <AddressLink key="v" address={d.vault} />],
              ["On-chain mandate ID", <Hash key="m" value={d.mandateId} />],
              ["Last synced from chain", utc(d.syncedAt)],
            ]} />
            <ActionResult error={error} />
            <div className="row">
              <button type="button" className="btn" disabled={busy} onClick={() => void sync()}>Sync from chain</button>
              {d.status === "ACTIVE" && !revoke && <button type="button" className="btn btn-danger" disabled={busy} onClick={() => void prepareRevoke()}>Revoke…</button>}
            </div>
            {revoke && (
              <div className="card stack">
                <h2 className="h3">Revoke this mandate</h2>
                <p className="small" style={{ margin: 0 }}>The agent can't fund new jobs afterwards. Jobs already funded continue under their own terms.</p>
                <TxRunner txs={revoke.transactions} from={revoke.signer} onDone={() => sync()} doneLabel="Revoked on chain. Syncing…" />
              </div>
            )}
            <RawRecord value={d} />
          </div>
        )}
      </ApiView>
    </div>
  );
}
