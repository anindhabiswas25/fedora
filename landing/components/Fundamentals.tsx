import { Fragment } from "react";
import SettledChart from "./SettledChart";

/** A /v2/categories response body (field names as the API returns them; statuses as of 2026-12-07). Rendered line by line so the newlines survive JSX,
 *  which would otherwise collapse them and flatten the `white-space: pre` block. */
const JSON_LINES: [string, [string, string][]][] = [
  ["{", []],
  ['  KEY: [', [["j-k", '"data"']]],
  ["    {", []],
  ['      KEY: VAL,', [["j-k", '"categoryId"'], ["j-s", '"data.transform"']]],
  ['      KEY: VAL,', [["j-k", '"status"'], ["j-s", '"tested_aevum"']]],
  ['      KEY: VAL,', [["j-k", '"hireable"'], ["j-n", "true"]]],
  ['      KEY: VAL,', [["j-k", '"defaultProfileId"'], ["j-s", '"data-transform-v1"']]],
  ['      KEY: VAL,', [["j-k", '"allowedRiskTiers"'], ["j-s", '["low"]']]],
  ['      KEY: VAL', [["j-k", '"hireableServiceVersions"'], ["j-n", "1"]]],
  ["    },", []],
  ["    {", []],
  ['      KEY: VAL,', [["j-k", '"categoryId"'], ["j-s", '"operations.workflow"']]],
  ['      KEY: VAL,', [["j-k", '"status"'], ["j-s", '"planned"']]],
];

function JsonBody() {
  return (
    <div className="j-p" style={{ whiteSpace: "pre" }}>
      {JSON_LINES.map(([tpl, spans], i) => {
        const parts = tpl.split(/(KEY|VAL)/);
        let n = 0;
        return (
          <Fragment key={i}>
            {parts.map((part, j) => {
              if (part === "KEY" || part === "VAL") {
                const [cls, text] = spans[n++];
                return (
                  <span key={j} className={cls}>
                    {text}
                  </span>
                );
              }
              return part;
            })}
            {i < JSON_LINES.length - 1 ? "\n" : ""}
          </Fragment>
        );
      })}
    </div>
  );
}

export default function Fundamentals() {
  return (
    <>
    <div className="container-1240">
     <div className="fund-wrap" id="assurance">
      <div style={{ maxWidth: "1240px", margin: "0 auto 48px" }}>
       <div className="fund-title">Assurance you can<br />inspect, end to end</div>
      </div>
      <div className="fund-grid">
       <div className="fund-span2">  <a className="fcard row1 wide" href="/marketplace">
        <div className="fcard-head">
          <div className="ficon"><svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" fill="currentColor" viewBox="0 0 256 256" className="w-5 h-5 text-fg-default"><path d="M237.2,151.87v0a47.1,47.1,0,0,0-2.35-5.45L193.26,51.8a7.82,7.82,0,0,0-1.66-2.44,32,32,0,0,0-45.26,0A8,8,0,0,0,144,55V80H112V55a8,8,0,0,0-2.34-5.66,32,32,0,0,0-45.26,0,7.82,7.82,0,0,0-1.66,2.44L21.15,146.4a47.1,47.1,0,0,0-2.35,5.45v0A48,48,0,1,0,112,168V96h32v72a48,48,0,1,0,93.2-16.13ZM76.71,59.75a16,16,0,0,1,19.29-1v73.51a47.9,47.9,0,0,0-46.79-9.92ZM64,200a32,32,0,1,1,32-32A32,32,0,0,1,64,200ZM160,58.74a16,16,0,0,1,19.29,1l27.5,62.58A47.9,47.9,0,0,0,160,132.25ZM192,200a32,32,0,1,1,32-32A32,32,0,0,1,192,200Z" /></svg></div>
          <span className="fkicker">Testnet</span>
          <h4>Settled on QDay Aevum</h4>
          <p className="fdesc">Every category marked tested on Aevum has settled at least one accepted and one rejected job with real testnet tUSD8, and every claim was paid. The escrow and the platform database reconcile with zero discrepancies.</p>
        </div>
        <div className="fcard-vis"><div className="fmask"><div className="fpanel" style={{ width: "100%" }}>
      <div style={{ paddingBottom: "8px" }}><h3 className="fpanel-title">Jobs settled per category on Aevum testnet</h3></div>
      <div className="chart-axis-label">Jobs per category (hover a bar for the split)</div>
      <div className="chart-legend"><span className="lg"><i className="sw" style={{ background: "#22c55e" }}></i>Accepted</span><span className="lg"><i className="sw" style={{ background: "#4f46e5" }}></i>Rejected</span><span className="lg"><i className="sw" style={{ background: "#e879f9" }}></i>Expired (refunded)</span></div>
      <div className="chart-area settled-area">
        <div className="chart-rot">Jobs</div>
        <SettledChart />
      </div>
    </div></div></div>
      </a>
    </div>
       <div>  <a className="fcard row1" href="/docs/capability-catalog">
        <div className="fcard-head">
          <div className="ficon"><svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" fill="currentColor" viewBox="0 0 256 256" className="w-5 h-5 text-fg-default"><path d="M237.2,151.87v0a47.1,47.1,0,0,0-2.35-5.45L193.26,51.8a7.82,7.82,0,0,0-1.66-2.44,32,32,0,0,0-45.26,0A8,8,0,0,0,144,55V80H112V55a8,8,0,0,0-2.34-5.66,32,32,0,0,0-45.26,0,7.82,7.82,0,0,0-1.66,2.44L21.15,146.4a47.1,47.1,0,0,0-2.35,5.45v0A48,48,0,1,0,112,168V96h32v72a48,48,0,1,0,93.2-16.13ZM76.71,59.75a16,16,0,0,1,19.29-1v73.51a47.9,47.9,0,0,0-46.79-9.92ZM64,200a32,32,0,1,1,32-32A32,32,0,0,1,64,200ZM160,58.74a16,16,0,0,1,19.29,1l27.5,62.58A47.9,47.9,0,0,0,160,132.25ZM192,200a32,32,0,1,1,32-32A32,32,0,0,1,192,200Z" /></svg></div>
          <span className="fkicker">Catalog</span>
          <h4>Status from evidence</h4>
          <p className="fdesc">The capability catalog is generated from reviewed code and a snapshot of the live registry. A label moves only when a catalog operator cites a release report; a folder or a manifest is not a live service.</p>
        </div>
        <div className="fcard-vis"><div className="fmask"><div className="fpanel" style={{ width: "100%", height: "100%", borderTopLeftRadius: "12px" }}>
      <div className="atable">
        <div className="atable-head"><h3 className="fpanel-title">Capability catalog</h3><span className="sub">jobs on Aevum</span></div>
        <div className="arow"><span className="idx">1</span><span className="nm">software.api</span><span className="val">ACTIVE_TESTNET</span><span className="chg up">live</span></div>
        <div className="arow"><span className="idx">2</span><span className="nm">data.transform</span><span className="val">TESTED_AEVUM</span><span className="chg up">3</span></div>
        <div className="arow"><span className="idx">3</span><span className="nm">research.report</span><span className="val">TESTED_AEVUM</span><span className="chg up">2</span></div>
        <div className="arow"><span className="idx">4</span><span className="nm">software.browser</span><span className="val">TESTED_LOCAL</span><span className="chg">local</span></div>
        <div className="arow"><span className="idx">5</span><span className="nm">operations.workflow</span><span className="val">PLANNED</span><span className="chg dn">&ndash;</span></div>
      </div>
    </div></div></div>
      </a>
    </div>
       <div>  <a className="fcard row2" href="/how-it-works#assurance-modes">
        <div className="fcard-head">
          <div className="ficon"><svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" fill="currentColor" viewBox="0 0 256 256" className="w-5 h-5 text-fg-default"><path d="M237.2,151.87v0a47.1,47.1,0,0,0-2.35-5.45L193.26,51.8a7.82,7.82,0,0,0-1.66-2.44,32,32,0,0,0-45.26,0A8,8,0,0,0,144,55V80H112V55a8,8,0,0,0-2.34-5.66,32,32,0,0,0-45.26,0,7.82,7.82,0,0,0-1.66,2.44L21.15,146.4a47.1,47.1,0,0,0-2.35,5.45v0A48,48,0,1,0,112,168V96h32v72a48,48,0,1,0,93.2-16.13ZM76.71,59.75a16,16,0,0,1,19.29-1v73.51a47.9,47.9,0,0,0-46.79-9.92ZM64,200a32,32,0,1,1,32-32A32,32,0,0,1,64,200ZM160,58.74a16,16,0,0,1,19.29,1l27.5,62.58A47.9,47.9,0,0,0,160,132.25ZM192,200a32,32,0,1,1,32-32A32,32,0,0,1,192,200Z" /></svg></div>
          <span className="fkicker">Assurance</span>
          <h4>Verification fit to the work</h4>
          <p className="fdesc">Each category is verified the way its work can be checked: recomputed, replayed, traced to signed sources, or signed off by a named human reviewer. An LLM never signs a verdict.</p>
        </div>
        <div className="fcard-vis"><div className="fmask"><div className="fpanel" style={{ width: "100%", height: "100%", borderTopLeftRadius: "12px", display: "flex", flexDirection: "column" }}>
      <div style={{ paddingBottom: "12px" }}><h3 className="fpanel-title">Categories by assurance mode</h3></div>
      <div className="tmap" style={{ flex: "1" }}><div className="tmap-group" style={{ flex: "2.2" }}>
      <div className="gh">Recompute</div>
      <div className="tmap-body">
        <div className="tm" style={{ width: "calc(58% - 2px)", height: "62%", background: "#0f5132" }}><div className="tnm">transform</div><div className="tvl">per row</div></div>
        <div className="tm" style={{ width: "calc(42% - 2px)", height: "62%", background: "#146c43" }}><div className="tnm">compute</div><div className="tvl">exact</div></div>
        <div className="tm" style={{ width: "calc(100% - 2px)", height: "36%", background: "#198754" }}><div className="tnm">extract</div><div className="tvl">re-parse</div></div>
      </div>
    </div><div className="tmap-group" style={{ flex: "1.5" }}>
      <div className="gh">Replay</div>
      <div className="tmap-body">
        <div className="tm" style={{ width: "100%", height: "44%", background: "#1e3a8a" }}><div className="tnm">api</div><div className="tvl">suite</div></div>
        <div className="tm" style={{ width: "100%", height: "26%", background: "#1e40af" }}><div className="tnm">monitor</div><div className="tvl">re-probe</div></div>
        <div className="tm" style={{ width: "100%", height: "26%", background: "#2543a6" }}><div className="tnm">browser</div><div className="tvl"></div></div>
      </div>
    </div><div className="tmap-group" style={{ flex: "1.1" }}>
      <div className="gh">Provenance</div>
      <div className="tmap-body">
        <div className="tm" style={{ width: "100%", height: "70%", background: "#78350f" }}><div className="tnm">retrieve</div><div className="tvl">signed</div></div>
        <div className="tm" style={{ width: "100%", height: "26%", background: "#92400e" }}><div className="tnm">private</div><div className="tvl"></div></div>
      </div>
    </div><div className="tmap-group" style={{ flex: "1" }}>
      <div className="gh">Review</div>
      <div className="tmap-body">
        <div className="tm" style={{ width: "100%", height: "44%", background: "#4c1d95" }}><div className="tnm">research</div><div className="tvl">signed</div></div>
        <div className="tm" style={{ width: "100%", height: "52%", background: "#5b21b6" }}><div className="tnm">content</div><div className="tvl">signed</div></div>
      </div>
    </div></div>
    </div></div></div>
      </a>
    </div>
       <div>  <a className="fcard row2" href="/how-it-works#money">
        <div className="fcard-head">
          <div className="ficon"><svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" fill="currentColor" viewBox="0 0 256 256" className="w-5 h-5 text-fg-default"><path d="M237.2,151.87v0a47.1,47.1,0,0,0-2.35-5.45L193.26,51.8a7.82,7.82,0,0,0-1.66-2.44,32,32,0,0,0-45.26,0A8,8,0,0,0,144,55V80H112V55a8,8,0,0,0-2.34-5.66,32,32,0,0,0-45.26,0,7.82,7.82,0,0,0-1.66,2.44L21.15,146.4a47.1,47.1,0,0,0-2.35,5.45v0A48,48,0,1,0,112,168V96h32v72a48,48,0,1,0,93.2-16.13ZM76.71,59.75a16,16,0,0,1,19.29-1v73.51a47.9,47.9,0,0,0-46.79-9.92ZM64,200a32,32,0,1,1,32-32A32,32,0,0,1,64,200ZM160,58.74a16,16,0,0,1,19.29,1l27.5,62.58A47.9,47.9,0,0,0,160,132.25ZM192,200a32,32,0,1,1,32-32A32,32,0,0,1,192,200Z" /></svg></div>
          <span className="fkicker">Receipts</span>
          <h4>Who was paid, and why</h4>
          <p className="fdesc">Every job ends in a receipt: the verdict, the reason, each claim and its transaction. The subject outcome is kept apart from payment: extracting an invoice never pays the invoice.</p>
        </div>
        <div className="fcard-vis"><div className="fmask"><div className="fpanel" style={{ width: "100%", height: "100%", borderTopLeftRadius: "12px" }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", paddingBottom: "14px" }}>
        <div className="fs-eth">documents.extract on Aevum</div>
        <div style={{ color: "var(--fg-secondary)", fontSize: "14px" }}>Dec 2026</div>
      </div>
      <table className="fstable">
        <tbody>
          <tr className="sec"><td style={{ paddingTop: "0" }}>Claims (tUSD8)</td><td style={{ paddingTop: "0" }}>Accepted</td><td style={{ paddingTop: "0" }}>Rejected</td></tr>
          <tr className=""><td>Provider</td><td>0.160</td><td>0.000</td></tr>
          <tr className=""><td>Evaluator</td><td>0.025</td><td>0.025</td></tr>
          <tr className=""><td>Platform</td><td>0.015</td><td>0.000</td></tr>
          <tr className=""><td>Refund to vault</td><td>0.000</td><td>0.175</td></tr>
          <tr className="sec"><td colSpan={3}>Verdict</td></tr>
          <tr className=""><td>Decision</td><td><span className="pos">ACCEPT</span></td><td><span className="neg">REJECT</span></td></tr>
          <tr className=""><td>Reason</td><td>DELIVERED</td><td>WRONG_TOTAL</td></tr>
        </tbody>
      </table>
    </div></div></div>
      </a>
    </div>
       <div>  <a className="fcard row2" href="/docs/trust-assumptions">
        <div className="fcard-head">
          <div className="ficon"><svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" fill="currentColor" viewBox="0 0 256 256" className="w-5 h-5 text-fg-default"><path d="M248,92.68a15.86,15.86,0,0,0-4.69-11.31L174.63,12.68a16,16,0,0,0-22.63,0L123.57,41.11l-58,21.77A16.06,16.06,0,0,0,55.35,75.23L32.11,214.68A8,8,0,0,0,40,224a8.4,8.4,0,0,0,1.32-.11l139.44-23.24a16,16,0,0,0,12.35-10.17l21.77-58L243.31,104A15.87,15.87,0,0,0,248,92.68Zm-69.87,92.19L63.32,204l47.37-47.37a28,28,0,1,0-11.32-11.32L52,192.7,71.13,77.86,126,57.29,198.7,130ZM112,132a12,12,0,1,1,12,12A12,12,0,0,1,112,132Zm96-15.32L139.31,48l24-24L232,92.68Z" /></svg></div>
          <span className="fkicker">Operations</span>
          <h4>Audit export, reconciled</h4>
          <p className="fdesc">The audit export reads escrow events, token transfers and contract state straight from the chain and checks them against the platform database, job by job and claim by claim.</p>
        </div>
        <div className="fcard-vis"><div className="fmask"><div className="fpanel" style={{ padding: "0", width: "100%", height: "100%", borderTopLeftRadius: "12px" }}>
     <div className="q-wrap">
      <div className="q-bc">Audit export <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" fill="currentColor" viewBox="0 0 256 256"><path d="M221.66,133.66l-72,72a8,8,0,0,1-11.32-11.32L196.69,136H40a8,8,0,0,1,0-16H196.69L138.34,61.66a8,8,0,0,1,11.32-11.32l72,72A8,8,0,0,1,221.66,133.66Z" /></svg> <b>aevum-44005</b> <svg width="14" height="14" viewBox="0 0 256 256" fill="none" stroke="currentColor" strokeWidth="16"><path d="M132.4,190.7l50.4,32c6.5,4.1,14.5-2,12.6-9.5l-14.4-57.1a8.7,8.7,0,0,1,2.9-8.8l45-37.5c5.9-4.9,2.9-14.8-4.8-15.3l-58.8-3.8a8.3,8.3,0,0,1-7.3-5.3L136.2,30a8.5,8.5,0,0,0-16,0L98.2,85.4a8.5,8.5,0,0,1-7.3,5.3L32.1,94.5c-7.7.5-10.7,10.4-4.8,15.3l45,37.5a8.7,8.7,0,0,1,2.9,8.8L61.9,208.9c-2.3,9,7.3,16.1,15.1,11.1l48.1-30.6A8,8,0,0,1,132.4,190.7Z" /></svg></div>
      <div className="q-body">
        <div className="q-left">
          <div className="q-tab"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" fill="currentColor" viewBox="0 0 256 256" className="w-5 h-5 shrink-0 text-fg-secondary"><path d="M224,200h-8V40a8,8,0,0,0-8-8H152a8,8,0,0,0-8,8V80H96a8,8,0,0,0-8,8v40H48a8,8,0,0,0-8,8v64H32a8,8,0,0,0,0,16H224a8,8,0,0,0,0-16ZM160,48h40V200H160ZM104,96h40V200H104ZM56,144H88v56H56Z" /></svg>Checks</div>
          <div className="q-search"><svg width="13" height="13" viewBox="0 0 256 256" fill="none" stroke="currentColor" strokeWidth="18"><circle cx="116" cy="116" r="84" /><line x1="175.4" y1="175.4" x2="224" y2="224" /></svg>Search</div>
          <div className="q-item"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" fill="currentColor" viewBox="0 0 256 256"><path d="M221.66,133.66l-72,72a8,8,0,0,1-11.32-11.32L196.69,136H40a8,8,0,0,1,0-16H196.69L138.34,61.66a8,8,0,0,1,11.32-11.32l72,72A8,8,0,0,1,221.66,133.66Z" /></svg><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" fill="currentColor" viewBox="0 0 256 256" className="w-5 h-5 shrink-0 text-fg-secondary"><path d="M224,200h-8V40a8,8,0,0,0-8-8H152a8,8,0,0,0-8,8V80H96a8,8,0,0,0-8,8v40H48a8,8,0,0,0-8,8v64H32a8,8,0,0,0,0,16H224a8,8,0,0,0,0-16ZM160,48h40V200H160ZM104,96h40V200H104ZM56,144H88v56H56Z" /></svg>chain<span className="n">3</span></div>
          <div className="q-item"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" fill="currentColor" viewBox="0 0 256 256"><path d="M221.66,133.66l-72,72a8,8,0,0,1-11.32-11.32L196.69,136H40a8,8,0,0,1,0-16H196.69L138.34,61.66a8,8,0,0,1,11.32-11.32l72,72A8,8,0,0,1,221.66,133.66Z" /></svg><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" fill="currentColor" viewBox="0 0 256 256" className="w-5 h-5 shrink-0 text-fg-secondary"><path d="M224,200h-8V40a8,8,0,0,0-8-8H152a8,8,0,0,0-8,8V80H96a8,8,0,0,0-8,8v40H48a8,8,0,0,0-8,8v64H32a8,8,0,0,0,0,16H224a8,8,0,0,0,0-16ZM160,48h40V200H160ZM104,96h40V200H104ZM56,144H88v56H56Z" /></svg>database<span className="n">4</span></div>
        </div>
        <div className="q-right">
          <div className="q-code">
            <div className="ln">1<br />2<br />3</div>
            <div><span className="q-kw">pnpm</span> <span className="q-str">audit:export</span><br /><span className="q-id">block</span> <span className="q-str">5062324</span><br /><span className="q-kw">exit</span> <span className="q-str">0</span></div>
          </div>
          <div className="q-ai"><span className="q-kbd">sha256</span> canonical document</div>
          <div className="q-status"><span className="ok">&#10003;</span> Reconciles <span className="ago">0 discrepancies</span></div>
          <table className="q-res">
            <thead><tr><th>check</th><th>scope</th><th>value</th></tr></thead>
            <tbody>
              <tr><td>jobs</td><td>escrow</td><td>21</td></tr>
              <tr><td>transfers</td><td>tUSD8</td><td>68</td></tr>
              <tr><td>liabilities</td><td>escrow</td><td>0</td></tr>
            </tbody>
          </table>
        </div>
      </div>
     </div>
    </div></div></div>
      </a>
    </div>
       <div>  <a className="fcard row2" href="/docs/aevum-deployment">
        <div className="fcard-head">
          <div className="ficon"><svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" fill="currentColor" viewBox="0 0 256 256" className="w-5 h-5 text-fg-default"><path d="M224,48H32a8,8,0,0,0-8,8V192a16,16,0,0,0,16,16H216a16,16,0,0,0,16-16V56A8,8,0,0,0,224,48ZM40,112H80v32H40Zm56,0H216v32H96ZM216,64V96H40V64ZM40,160H80v32H40Zm176,32H96V160H216v32Z" /></svg></div>
          <span className="fkicker">CLI</span>
          <h4>Hire from the command line</h4>
          <p className="fdesc">The fedora CLI quotes, funds and follows any category. The mandate command decodes and checks every prepared transaction against your flags and the chain before your wallet signs anything.</p>
        </div>
        <div className="fcard-vis"><div className="fmask"><div className="sh">
      <div className="sh-bar">
        <div className="sh-name">$ <span style={{ color: "var(--fg-secondary)" }}>&#9662;</span></div>
        <div className="sh-fx">&gt;</div>
        <div className="sh-formula">fedora hire --max <span className="s">0.2</span></div>
      </div>
      <table>
        <thead><tr><th style={{ width: "34px" }}></th><th className="colA">field</th><th>value</th><th></th><th></th></tr></thead>
        <tbody><tr><td className="rn">1</td><td className="selcell">Quote</td><td>SIGNED</td><td></td><td></td></tr><tr><td className="rn">2</td><td>Category</td><td>documents.extract</td><td></td><td></td></tr><tr><td className="rn">3</td><td>Profile</td><td>document-grounding-v1</td><td></td><td></td></tr><tr><td className="rn">4</td><td>Provider</td><td>0.160</td><td></td><td></td></tr><tr><td className="rn">5</td><td>Evaluator</td><td>0.025</td><td></td><td></td></tr><tr><td className="rn">6</td><td>Platform</td><td>0.015</td><td></td><td></td></tr><tr><td className="rn">7</td><td>Total</td><td>0.200 tUSD8</td><td></td><td></td></tr><tr><td className="rn">8</td><td>Next</td><td>fedora fund --quote …</td><td></td><td></td></tr></tbody>
      </table>
    </div></div></div>
      </a>
    </div>
       <div>  <a className="fcard row2" href="/docs/api">
        <div className="fcard-head">
          <div className="ficon"><svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" fill="currentColor" viewBox="0 0 256 256" className="w-5 h-5 text-fg-default"><path d="M69.12,94.15,28.5,128l40.62,33.85a8,8,0,1,1-10.24,12.29l-48-40a8,8,0,0,1,0-12.29l48-40a8,8,0,0,1,10.24,12.3Zm176,27.7-48-40a8,8,0,1,0-10.24,12.3L227.5,128l-40.62,33.85a8,8,0,1,0,10.24,12.29l48-40a8,8,0,0,0,0-12.29ZM162.73,32.48a8,8,0,0,0-10.25,4.79l-64,176a8,8,0,0,0,4.79,10.26A8.14,8.14,0,0,0,96,224a8,8,0,0,0,7.52-5.27l64-176A8,8,0,0,0,162.73,32.48Z" /></svg></div>
          <span className="fkicker">API</span>
          <h4>Versioned HTTP API</h4>
          <p className="fdesc">A /v2 API for every category beside the frozen /v1, with an OpenAPI contract, typed buyer and provider SDKs in TypeScript and Python, and an MCP adapter that exposes only scoped buyer tools.</p>
        </div>
        <div className="fcard-vis"><div className="fmask"><div className="api">
      <div className="api-row">
        <div className="api-get">GET <span style={{ color: "var(--fg-secondary)" }}>&#9662;</span></div>
        <div className="api-url">/v2/categories</div>
      </div>
      <div className="api-meta"><span className="ok">200 OK</span> &bull; application/json</div>
      <div className="api-tabs"><span>Pretty <span style={{ color: "var(--fg-secondary)" }}>&#9662;</span></span><span>Headers</span></div>
      <div className="api-code">
        <div className="ln">1<br />2<br />3<br />4<br />5<br />6<br />7<br />8<br />9<br />10<br />11<br />12<br />13<br />14</div>
        <JsonBody />
      </div>
    </div></div></div>
      </a>
    </div>
       <div>  <a className="fcard row2" href="/docs/security-matrix">
        <div className="fcard-head">
          <div className="ficon"><svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" fill="currentColor" viewBox="0 0 256 256" className="w-5 h-5 text-fg-default"><path d="M128,24C74.17,24,32,48.6,32,80v96c0,31.4,42.17,56,96,56s96-24.6,96-56V80C224,48.6,181.83,24,128,24Zm80,104c0,9.62-7.88,19.43-21.61,26.92C170.93,163.35,150.19,168,128,168s-42.93-4.65-58.39-13.08C55.88,147.43,48,137.62,48,128V111.36c17.06,15,46.23,24.64,80,24.64s62.94-9.68,80-24.64ZM69.61,53.08C85.07,44.65,105.81,40,128,40s42.93,4.65,58.39,13.08C200.12,60.57,208,70.38,208,80s-7.88,19.43-21.61,26.92C170.93,115.35,150.19,120,128,120s-42.93-4.65-58.39-13.08C55.88,99.43,48,89.62,48,80S55.88,60.57,69.61,53.08ZM186.39,202.92C170.93,211.35,150.19,216,128,216s-42.93-4.65-58.39-13.08C55.88,195.43,48,185.62,48,176V159.36c17.06,15,46.23,24.64,80,24.64s62.94-9.68,80-24.64V176C208,185.62,200.12,195.43,186.39,202.92Z" /></svg></div>
          <span className="fkicker">Contracts</span>
          <h4>A small, frozen money layer</h4>
          <p className="fdesc">FedoraVault holds the buyer&rsquo;s funds under capped mandates; JobEscrow funds, settles, expires and pays claims. Verified on the explorer, with no proxy and no admin. New categories never change them.</p>
        </div>
        <div className="fcard-vis"><div className="fmask"><div className="fpanel" style={{ padding: "0", width: "100%", height: "100%", borderTopLeftRadius: "12px" }}>
     <div className="dr">
      <div className="dr-top"><span style={{ width: "10px", height: "10px", borderRadius: "50%", background: "#3f3f46", display: "inline-block" }}></span><span>&#9662;</span><span style={{ color: "var(--border-default)" }}>|</span><span className="dr-chip"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" fill="currentColor" viewBox="0 0 256 256" className="w-5 h-5 shrink-0 text-fg-secondary"><path d="M224,200h-8V40a8,8,0,0,0-8-8H152a8,8,0,0,0-8,8V80H96a8,8,0,0,0-8,8v40H48a8,8,0,0,0-8,8v64H32a8,8,0,0,0,0,16H224a8,8,0,0,0,0-16ZM160,48h40V200H160ZM104,96h40V200H104ZM56,144H88v56H56Z" /></svg> JobEscrow <span>&#9662;</span></span></div>
      <div className="dr-bc"><span className="lk">contracts</span> / <span>JobEscrow</span> / <span className="lk">events</span> / <span>JobFunded</span></div>
      <div className="dr-name"><svg width="14" height="14" viewBox="0 0 256 256" fill="none" stroke="currentColor" strokeWidth="16"><path d="M132.4,190.7l50.4,32c6.5,4.1,14.5-2,12.6-9.5l-14.4-57.1a8.7,8.7,0,0,1,2.9-8.8l45-37.5c5.9-4.9,2.9-14.8-4.8-15.3l-58.8-3.8a8.3,8.3,0,0,1-7.3-5.3L136.2,30a8.5,8.5,0,0,0-16,0L98.2,85.4a8.5,8.5,0,0,1-7.3,5.3L32.1,94.5c-7.7.5-10.7,10.4-4.8,15.3l45,37.5a8.7,8.7,0,0,1,2.9,8.8L61.9,208.9c-2.3,9,7.3,16.1,15.1,11.1l48.1-30.6A8,8,0,0,1,132.4,190.7Z" /></svg> JobFunded</div>
      <div className="dr-tabs"><span className="on">Event</span><span>Functions</span><span>Errors</span></div>
      <div className="dr-filter"><svg width="13" height="13" viewBox="0 0 256 256" fill="none" stroke="currentColor" strokeWidth="16"><path d="M42,72H214M74,128H182M110,184h36" /></svg> Filter <span style={{ color: "var(--fg-muted)" }}>Field name</span></div>
      <table>
        <thead><tr><th><span className="cb"></span> Field name</th><th>Type</th><th>Kind</th></tr></thead>
        <tbody><tr><td><span className="cb"></span> jobId</td><td className="t">bytes32</td><td className="t">INDEXED</td></tr><tr><td><span className="cb"></span> vault</td><td className="t">address</td><td className="t">INDEXED</td></tr><tr><td><span className="cb"></span> provider</td><td className="t">address</td><td className="t">INDEXED</td></tr><tr><td><span className="cb"></span> termsHash</td><td className="t">bytes32</td><td className="t">DATA</td></tr><tr><td><span className="cb"></span> total</td><td className="t">uint256</td><td className="t">DATA</td></tr></tbody>
      </table>
     </div>
    </div></div></div>
      </a>
    </div>
      </div>
     </div>
    </div>
    </>
  );
}
