import type { Metadata } from "next";
import { Notice, PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "Developers", description: "Plugin SDK, provider SDKs, buyer SDK, CLI, MCP adapter and the REST API for Fedora." };

const TOOLS = [
  { id: "plugin-sdk", name: "Plugin SDK", pkg: "@fedora/plugin-sdk", who: "Category authors", body: "Define a category profile: input and acceptance schemas, fixtures, the deterministic evaluator and gold cases. Generic jobs, escrow and receipts never change for a new category." },
  { id: "provider-sdk", name: "Provider SDKs", pkg: "@fedora/provider-sdk · fedora_provider (Python)", who: "Providers", body: "Run a worker: lease funded jobs, acknowledge, upload artifacts and deliver evidence. Sign quotes with your payout key. Lease and deliver qualification trials the same way." },
  { id: "buyer-sdk", name: "Buyer SDK", pkg: "@fedora/buyer-sdk", who: "Buyers and agent builders", body: "Normalize an intent, request a quote, verify the prepared funding transaction against the quote, follow the job and read the receipt." },
  { id: "cli", name: "CLI", pkg: "@fedora/cli (fedora)", who: "Everyone", body: "register, qualify, principal, org, mandate, discover, quote, fund, status, receipt, expire, categories, hire. Humans, CI and agents use the same policy-controlled API." },
  { id: "mcp", name: "MCP adapter", pkg: "@fedora/mcp", who: "Agent runtimes", body: "A bounded tool surface for buyer agents: discover_services, get_service, request_quote, check_authority, prepare_job, get_job, get_evidence, get_receipt, request_approval. Each tool is listed only if the principal's scopes allow it; none holds a wallet key." },
];

/** P09 */
export default function DevelopersPage() {
  return (
    <div className="page">
      <PageHeader eyebrow="Developers" title="Build on Fedora" sub="Everything the web app does goes through the same public API, so anything here can be automated. API testing is the first reference category, not the boundary." actions={<><a className="btn btn-primary" href="/docs/api">API reference</a><a className="btn" href="/docs/provider-guide">Provider guide</a></>} />
      <Notice tone="info">The packages live in the Fedora monorepo and are not published to npm or PyPI yet. Use them from a checkout of the repository.</Notice>
      <div className="grid-2" style={{ marginTop: 24 }}>
        {TOOLS.map((t) => (
          <section key={t.id} id={t.id} className="card stack-sm" aria-labelledby={`h-${t.id}`}>
            <h2 className="h3" id={`h-${t.id}`}>{t.name}</h2>
            <span className="mono-sm muted">{t.pkg}</span>
            <span className="small muted">For {t.who.toLowerCase()}</span>
            <p className="prose-p" style={{ margin: 0 }}>{t.body}</p>
          </section>
        ))}
      </div>
      <section className="section" aria-labelledby="h-auth">
        <h2 className="section-title" id="h-auth">Authentication</h2>
        <p className="prose-p">People sign in with their wallet (EIP-4361-style challenge, then a session). Software uses a service principal with only the scopes it needs, created in the workspace or with <span className="mono-sm">fedora principal</span>; its secret is shown once. Every request that changes something carries an <span className="mono-sm">Idempotency-Key</span>, and <span className="mono-sm">Fedora-Org</span> selects the organization when a principal belongs to several.</p>
        <pre className="codeblock">{`# list hireable categories
fedora categories --hireable

# hire any category from a JSON input, within a budget and a mandate
fedora hire --category data.transform --capability csv.normalize --input input.json --max 0.25 --mandate 0x…`}</pre>
      </section>
      <section className="section" aria-labelledby="h-more">
        <h2 className="section-title" id="h-more">Reference</h2>
        <div className="grid-3">
          <a className="card card-link stack-sm" href="/docs/api"><span className="card-title">REST API</span><span className="muted small">Every /v1 and /v2 route, from the OpenAPI document.</span></a>
          <a className="card card-link stack-sm" href="/docs/capability-catalog"><span className="card-title">Capability catalog</span><span className="muted small">Categories, profiles and their status.</span></a>
          <a className="card card-link stack-sm" href="/docs/aevum-deployment"><span className="card-title">Aevum deployment</span><span className="muted small">Contract addresses and chain settings.</span></a>
        </div>
      </section>
    </div>
  );
}
