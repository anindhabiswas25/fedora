import type { ReactNode } from "react";
import {
  CHAIN_NAME,
  displayAmount,
  explorerAddress,
  explorerTx,
  isTxHash,
  shortHash,
  statusTone,
  statusWords,
} from "@/lib/format";

export function ArrowIcon() {
  return (
    <svg className="arrow-ico" aria-hidden="true" width="14" height="14" fill="currentColor" viewBox="0 0 256 256">
      <path d="M221.66,133.66l-72,72a8,8,0,0,1-11.32-11.32L196.69,136H40a8,8,0,0,1,0-16H196.69L138.34,61.66a8,8,0,0,1,11.32-11.32l72,72A8,8,0,0,1,221.66,133.66Z" />
    </svg>
  );
}

function InfoIcon() {
  return (
    <svg className="ico" aria-hidden="true" width="16" height="16" fill="currentColor" viewBox="0 0 256 256">
      <path d="M128,24A104,104,0,1,0,232,128,104.11,104.11,0,0,0,128,24Zm0,192a88,88,0,1,1,88-88A88.1,88.1,0,0,1,128,216Zm16-40a8,8,0,0,1-8,8,16,16,0,0,1-16-16V128a8,8,0,0,1,0-16,16,16,0,0,1,16,16v40A8,8,0,0,1,144,176ZM112,84a12,12,0,1,1,12,12A12,12,0,0,1,112,84Z" />
    </svg>
  );
}

/** A status badge: always text plus a glyph, never colour alone (WCAG 1.4.1). */
export function StatusBadge({ status, children }: { status: string; children?: ReactNode }) {
  return <span className={`badge ${statusTone(status)}`}>{children ?? statusWords(status)}</span>;
}

export function Crumbs({ items }: { items: { href?: string; label: string }[] }) {
  return (
    <nav className="crumbs" aria-label="Breadcrumb">
      {items.map((it, i) => (
        <span key={`${it.label}-${i}`} className="row" style={{ gap: 6 }}>
          {i > 0 && <span className="sep" aria-hidden="true">/</span>}
          {it.href ? <a href={it.href}>{it.label}</a> : <span aria-current="page">{it.label}</span>}
        </span>
      ))}
    </nav>
  );
}

export function PageHeader({
  eyebrow,
  title,
  sub,
  actions,
}: {
  eyebrow?: ReactNode;
  title: ReactNode;
  sub?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="page-head">
      <div className="page-head-copy">
        {eyebrow && <div className="eyebrow">{eyebrow}</div>}
        <h1 className="page-title">{title}</h1>
        {sub && <p className="page-sub">{sub}</p>}
      </div>
      {actions && <div className="page-actions">{actions}</div>}
    </div>
  );
}

export function Notice({
  tone = "info",
  title,
  children,
}: {
  tone?: "info" | "warn" | "bad" | "ok";
  title?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className={`notice ${tone}`} role={tone === "bad" ? "alert" : undefined}>
      <InfoIcon />
      <div>
        {title && <strong>{title}</strong>}
        {title && children ? " " : null}
        {children}
      </div>
    </div>
  );
}

/** The one disclosure every money surface carries (UX PRD §9.1). */
export function TestnetNotice() {
  return (
    <Notice tone="warn" title={`${CHAIN_NAME}.`}>
      Amounts are in tUSD8, a testnet token with no real-world value. The contracts are unaudited. Do not use
      real funds.
    </Notice>
  );
}

export function StateBlock({
  title,
  children,
  action,
  requestId,
}: {
  title: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
  requestId?: string | null;
}) {
  return (
    <div className="state" role="status">
      <div className="state-title">{title}</div>
      {children && <div>{children}</div>}
      {requestId && <div className="reqid">Request ID {requestId}</div>}
      {action}
    </div>
  );
}

export function KV({ rows }: { rows: [ReactNode, ReactNode][] }) {
  return (
    <dl className="kv">
      {rows.map(([k, v], i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: static rows
        <Fragment2 key={i} k={k} v={v} />
      ))}
    </dl>
  );
}
function Fragment2({ k, v }: { k: ReactNode; v: ReactNode }) {
  return (
    <>
      <dt>{k}</dt>
      <dd>{v ?? <span className="muted">Unknown</span>}</dd>
    </>
  );
}

/** A tUSD8 amount from base units. Never a "$": tUSD8 is testnet-only (UX PRD §9.1). */
export function Amount({ baseUnits, unit = "tUSD8" }: { baseUnits: string | bigint | null | undefined; unit?: string }) {
  if (baseUnits === null || baseUnits === undefined) return <span className="muted">Unknown</span>;
  let shown: string;
  try {
    shown = displayAmount(baseUnits);
  } catch {
    return <span className="muted">Unreadable amount</span>;
  }
  return (
    <span className="amount">
      {shown}
      <span className="unit">{unit}</span>
    </span>
  );
}

/** A transaction link only for a real 32-byte hash; anything else is shown as absent, never guessed. */
export function TxLink({ hash, label }: { hash: string | null | undefined; label?: string }) {
  if (!isTxHash(hash)) return <span className="muted">None yet</span>;
  return (
    <a className="hash" href={explorerTx(hash)} target="_blank" rel="noopener noreferrer">
      {label ?? shortHash(hash, 8, 6)} <span className="sr-only">(opens the QDay explorer)</span>
    </a>
  );
}

export function AddressLink({ address }: { address: string | null | undefined }) {
  if (!address || !/^0x[0-9a-fA-F]{40}$/.test(address)) return <span className="muted">—</span>;
  return (
    <a className="hash" href={explorerAddress(address)} target="_blank" rel="noopener noreferrer">
      {shortHash(address, 6, 4)} <span className="sr-only">(opens the QDay explorer)</span>
    </a>
  );
}

export function Hash({ value }: { value: string | null | undefined }) {
  if (!value) return <span className="muted">—</span>;
  return (
    <span className="hash" title={value}>
      {value}
    </span>
  );
}

export function Section({
  id,
  title,
  sub,
  children,
}: {
  id?: string;
  title: ReactNode;
  sub?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="section" id={id} aria-labelledby={id ? `${id}-title` : undefined}>
      <h2 className="section-title" id={id ? `${id}-title` : undefined}>
        {title}
      </h2>
      {sub && <p className="section-sub">{sub}</p>}
      {children}
    </section>
  );
}
