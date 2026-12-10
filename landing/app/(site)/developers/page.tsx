import type { Metadata } from "next";
import { ArrowIcon, Notice } from "@/components/ui";
import { HireTerminal } from "@/components/HireTerminal";
import { type IconName, PxCard, PxHead, PxHero } from "@/components/px";

export const metadata: Metadata = { title: "Developers", description: "Plugin SDK, provider SDKs, buyer SDK, CLI, MCP adapter and the REST API for Fedora." };

const TOOLS: { id: string; icon: IconName; name: string; pkg: string; who: string; body: string }[] = [
  { id: "plugin-sdk", icon: "puzzle", name: "Plugin SDK", pkg: "@fedora/plugin-sdk", who: "Category authors", body: "Define a category: schemas, fixtures, evaluator and gold cases. Jobs, escrow and receipts never change." },
  { id: "provider-sdk", icon: "server", name: "Provider SDKs", pkg: "@fedora/provider-sdk · fedora_provider", who: "Providers", body: "Run a worker in TypeScript or Python: sign quotes, lease funded jobs, deliver evidence." },
  { id: "buyer-sdk", icon: "cart", name: "Buyer SDK", pkg: "@fedora/buyer-sdk", who: "Buyers and agent builders", body: "Request quotes, verify the funding transaction against the quote, follow jobs and read receipts." },
  { id: "cli", icon: "terminal", name: "CLI", pkg: "@fedora/cli", who: "Everyone", body: "Register, qualify, set mandates, quote, fund and hire from a terminal or CI." },
  { id: "mcp", icon: "bot", name: "MCP adapter", pkg: "@fedora/mcp", who: "Agent runtimes", body: "Scoped buyer tools for agents. Each tool appears only if the principal’s scopes allow it, and none holds a wallet key." },
];

const AUTH: { icon: IconName; title: string; text: React.ReactNode }[] = [
  { icon: "user", title: "People", text: "Sign in with a wallet challenge, then a session." },
  { icon: "key", title: "Software", text: <>A service principal with only the scopes it needs. Its secret is shown once.</> },
  { icon: "repeat", title: "Every change", text: <>Carries an <code>Idempotency-Key</code>; <code>Fedora-Org</code> picks the organization.</> },
];

/** P09 */
export default function DevelopersPage() {
  return (
    <div className="px">
      <PxHero
        eyebrow="Developers"
        title="Build on"
        accent="one public API."
        lede="Everything the web app does goes through the same API, so anything here can be automated."
        actions={
          <>
            <a className="btn btn-primary btn-lg" href="/docs/api">API reference</a>
            <a className="btn btn-lg" href="/docs/provider-guide">Provider guide</a>
          </>
        }
      />
      <Notice tone="info" title="Available from GitHub, not yet on npm or PyPI.">Install the packages from the pre-release <a href="https://github.com/anindhabiswas25/fedora/releases/tag/v0.1.0-testnet">v0.1.0-testnet</a>, for example <code>npm install https://github.com/anindhabiswas25/fedora/releases/download/v0.1.0-testnet/fedora-buyer-sdk-0.1.0.tgz</code>. They’ll move to npm under the <code>testnet</code> tag and to PyPI as <code>fedora_provider</code>. See <a href="/docs/sdks">SDKs and CLI</a>.</Notice>

      <section className="px-section" aria-labelledby="h-tools">
        <PxHead id="h-tools" kicker="Toolkit" title="Pick your entry point" />
        <div className="px-grid five">
          {TOOLS.map((t) => (
            <PxCard key={t.id} id={t.id} icon={t.icon} label={`For ${t.who.toLowerCase()}`} title={t.name} chip={t.pkg}>{t.body}</PxCard>
          ))}
        </div>
      </section>

      <section className="px-section" aria-labelledby="h-start">
        <PxHead id="h-start" kicker="Quickstart" title="Hire any category from the CLI" />
        <div className="px-split">
          <HireTerminal />
          <div className="px-grid" style={{ gridTemplateColumns: "minmax(0,1fr)", gap: 12 }}>
            {AUTH.map((a) => (
              <PxCard key={a.title} icon={a.icon} title={a.title}>{a.text}</PxCard>
            ))}
          </div>
        </div>
      </section>

      <section className="px-section" aria-labelledby="h-more">
        <PxHead id="h-more" kicker="Reference" title="Go deeper" />
        <div className="px-grid">
          <PxCard href="/docs/api" icon="network" title="REST API" foot={<>Open <ArrowIcon /></>}>Every /v1 and /v2 route, from the OpenAPI document.</PxCard>
          <PxCard href="/docs/capability-catalog" icon="layers" title="Capability catalog" foot={<>Open <ArrowIcon /></>}>Categories, profiles and their real status.</PxCard>
          <PxCard href="/docs/aevum-deployment" icon="link" title="Aevum deployment" foot={<>Open <ArrowIcon /></>}>Contract addresses and chain settings.</PxCard>
        </div>
      </section>
    </div>
  );
}
