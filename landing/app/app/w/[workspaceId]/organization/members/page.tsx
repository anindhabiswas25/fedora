"use client";

import { useState } from "react";
import { ActionResult, ApiView } from "@/components/app/kit";
import { useWorkspace } from "@/components/app/shell";
import { PageHeader, StatusBadge } from "@/components/ui";
import { api, newIdempotencyKey, useApi } from "@/lib/api";
import { relative, shortHash } from "@/lib/format";

const ROLES = ["owner", "admin", "member", "finance_approver", "security_admin", "operator", "provider_manager", "reviewer", "auditor"];
interface Member { principalId: string; role: string; wallets: string[]; since: string }

/** G02: members and roles. The API enforces separation of duties; this page just explains its answers. */
export default function MembersPage() {
  const { org, me } = useWorkspace();
  const m = useApi<{ data: Member[] }>("/v2/members", org);
  const [address, setAddress] = useState("");
  const [role, setRole] = useState("member");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [ok, setOk] = useState<string | null>(null);

  async function put(addr: string, r: string) {
    setBusy(true);
    setError(null);
    setOk(null);
    try {
      const res = await api<{ status?: string; role: string }>("/v2/members", { method: "PUT", org, body: { address: addr, role: r }, idempotencyKey: newIdempotencyKey() });
      setOk(res.status === "INVITED" ? "Invited. They become a member when they accept from their workspace list." : `Role set to ${res.role}.`);
      m.reload();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  async function remove(id: string) {
    if (!window.confirm("Remove this member? They lose access immediately.")) return;
    try {
      await api(`/v2/members/${id}`, { method: "DELETE", org, idempotencyKey: newIdempotencyKey() });
      m.reload();
    } catch (e) {
      setError(e);
    }
  }

  return (
    <div className="stack">
      <PageHeader title="Members and roles" sub="Only an owner grants or removes owner, admin or finance approver. Nobody changes their own role, and the last owner can't be removed." />
      <section className="card stack">
        <h2 className="h3">Invite or change a role</h2>
        <div className="grid-3">
          <div className="field"><label htmlFor="addr">Wallet address</label><input id="addr" className="input mono-sm" value={address} onChange={(e) => setAddress(e.target.value.trim())} placeholder="0x…" /><span className="help">The person must have signed in to Fedora once.</span></div>
          <div className="field"><label htmlFor="role">Role</label><select id="role" className="select" value={role} onChange={(e) => setRole(e.target.value)}>{ROLES.map((r) => <option key={r} value={r}>{r.replace(/_/g, " ")}</option>)}</select></div>
        </div>
        <ActionResult error={error} ok={ok} />
        <div><button type="button" className="btn btn-primary" disabled={busy || !/^0x[0-9a-fA-F]{40}$/.test(address)} onClick={() => void put(address, role)}>{busy ? "Saving…" : "Invite or update"}</button></div>
      </section>
      <ApiView s={m} what="members">
        {(d) => (
          <div className="table-wrap">
            <table className="dtable">
              <thead><tr><th scope="col">Member</th><th scope="col">Wallets</th><th scope="col">Role</th><th scope="col">Since</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
              <tbody>
                {d.data.map((x) => (
                  <tr key={x.principalId}>
                    <td className="mono-sm">{x.principalId}{x.principalId === me.principalId ? " (you)" : ""}</td>
                    <td className="mono-sm">{x.wallets.map((w) => shortHash(w)).join(", ") || "—"}</td>
                    <td>
                      {x.principalId === me.principalId || !x.wallets[0] ? <StatusBadge status="INFO">{x.role}</StatusBadge> : (
                        <select aria-label={`Role of ${x.principalId}`} className="select" style={{ minHeight: 32, padding: "4px 8px" }} value={x.role} disabled={busy} onChange={(e) => void put(x.wallets[0] as string, e.target.value)}>
                          {ROLES.map((r) => <option key={r} value={r}>{r.replace(/_/g, " ")}</option>)}
                        </select>
                      )}
                    </td>
                    <td className="small muted">{relative(x.since)}</td>
                    <td>{x.principalId !== me.principalId && <button type="button" className="btn btn-sm btn-danger" onClick={() => void remove(x.principalId)}>Remove</button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </ApiView>
    </div>
  );
}
