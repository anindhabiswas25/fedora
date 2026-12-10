export default function SiteFooter() {
  return (
    <>
    <footer className="site-footer" id="contact">
     <div className="foot-inner">
      <div className="foot-top">
       <a className="foot-logo" href="/" aria-label="fedora_" style={{ fontWeight: 600, fontSize: "20px", color: "var(--fg-default)" }}>fedora<span className="logo-accent">_</span></a>
       <a className="foot-getlisted" href="/developers">Become a provider</a>
      </div>
      <div className="foot-cols">
       <div className="foot-col"><div className="h">Platform</div><div className="lnks"><a href="/how-it-works">How it works</a><a href="/marketplace">Explore services</a><a href="/developers">Developers</a><a href="/enterprise">Enterprise</a><a href="/status">Status</a></div></div>
       <div className="foot-col"><div className="h">Build</div><div className="lnks"><a href="/docs/provider-guide">Provider guide</a><a href="/developers#plugin-sdk">Profile plugin SDK</a><a href="/developers#buyer-sdk">Buyer SDK</a><a href="/developers#cli">CLI</a><a href="/developers#mcp">MCP adapter</a></div></div>
       <div className="foot-col"><div className="h">Evidence</div><div className="lnks"><a href="/docs/release-evidence">Release reports</a><a href="/docs/capability-catalog">Capability catalog</a><a href="/docs/security-matrix">Security matrix</a><a href="/docs/trust-assumptions">Trust assumptions</a></div></div>
       <div className="foot-col"><div className="h">Chain</div><div className="lnks"><a href="/docs/aevum-deployment">QDay Aevum (44005)</a><a href="https://explorer-test.qday.info/address/0x9fbbAf8ED801b1A971fC1DC2E84Ba3CEE0e10F87" rel="noopener noreferrer" target="_blank">JobEscrow</a><a href="https://explorer-test.qday.info/address/0x6C02D4d24b497685CF054f99c8AcFCC0F2A95A1A" rel="noopener noreferrer" target="_blank">VaultFactory</a><a href="/docs/troubleshooting">Troubleshooting</a></div></div>
       <div className="foot-col"><div className="h">Project</div><div className="lnks"><a href="/help">Help and contact</a><a href="/legal/terms">Terms</a><a href="/legal/privacy">Privacy</a><a href="/legal/testnet">Testnet disclosure</a></div></div>
      </div>
      <div className="news">
       <div className="news-in">
        <div className="news-l">
         <div className="news-ic"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" fill="currentColor" viewBox="0 0 256 256" className="text-fg-secondary size-5"><path d="M104,152a8,8,0,0,1-8,8H56a8,8,0,0,1,0-16H96A8,8,0,0,1,104,152Zm136-36v60a16,16,0,0,1-16,16H136v32a8,8,0,0,1-16,0V192H32a16,16,0,0,1-16-16V116A60.07,60.07,0,0,1,76,56h76V24a8,8,0,0,1,8-8h32a8,8,0,0,1,0,16H168V56h12A60.07,60.07,0,0,1,240,116ZM120,176V116a44,44,0,0,0-88,0v60Zm104-60a44.05,44.05,0,0,0-44-44H168v72a8,8,0,0,1-16,0V72H116.75A59.86,59.86,0,0,1,136,116v60h88Z" /></svg></div>
         <div>
          <div className="news-t">Follow testnet releases</div>
          <div className="news-s">Release reports with real transaction hashes, as each category moves forward.</div>
         </div>
        </div>
        <div className="news-form" style={{ justifyContent: "flex-end" }}>
         <a className="foot-getlisted" href="/docs/release-evidence">Read the release reports</a>
        </div>
       </div>
      </div>
      <div className="foot-bottom">
       <div className="foot-copy">&copy; 2026 Fedora (working name) &middot; testnet only &middot; not affiliated with Red Hat or the Fedora Project</div>
      </div>
     </div>
    </footer>
    </>
  );
}
