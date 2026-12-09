import type { ReactNode } from "react";

/**
 * Shared building blocks for the public sub-pages (How it works, Developers, Docs), in the landing's
 * visual language: a gradient hero title, mono eyebrows, 16px cards with an icon tile and a hover lift.
 * Server components only; styles live in app/pages.css under "premium sub-pages".
 */

const PATHS: Record<string, ReactNode> = {
  file: <><path d="M6 3h9l5 5v13H6z" /><path d="M15 3v5h5" /><path d="M9 13h7M9 17h5" /></>,
  lock: <><rect x="4.5" y="10.5" width="15" height="10" rx="2.5" /><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5" /><path d="M12 14.5v2.5" /></>,
  box: <><path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z" /><path d="M4 7.5l8 4.5 8-4.5M12 12v9" /></>,
  shield: <><path d="M12 3l7.5 3v5.5c0 5-3.3 8.5-7.5 10.5-4.2-2-7.5-5.5-7.5-10.5V6z" /><path d="M8.5 12l2.5 2.5 4.5-5" /></>,
  split: <><path d="M12 3v6" /><path d="M12 9c0 4-6 3-6 8M12 9c0 4 6 3 6 8M12 9v8" /><circle cx="6" cy="19.5" r="1.6" /><circle cx="12" cy="19.5" r="1.6" /><circle cx="18" cy="19.5" r="1.6" /></>,
  search: <><circle cx="11" cy="11" r="6.5" /><path d="M16 16l4.5 4.5" /></>,
  gauge: <><path d="M4 16a8 8 0 1 1 16 0" /><path d="M12 16l4-5" /><path d="M4 19.5h16" /></>,
  pen: <><path d="M4 20l1-4.5L15.5 5a2.1 2.1 0 0 1 3 3L8 18.5z" /><path d="M13.5 7l3 3" /></>,
  link: <><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1" /><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" /></>,
  repeat: <><path d="M4 11V9a3 3 0 0 1 3-3h12l-3-3" /><path d="M20 13v2a3 3 0 0 1-3 3H5l3 3" /></>,
  quote: <><path d="M5 6h14v9H9l-4 4z" /><path d="M9 10h6" /></>,
  user: <><circle cx="12" cy="8" r="3.5" /><path d="M5 20c.8-3.6 3.6-5.5 7-5.5s6.2 1.9 7 5.5" /></>,
  bot: <><rect x="5" y="8" width="14" height="11" rx="3" /><path d="M12 4v4M9 13h.01M15 13h.01" /><path d="M2.5 13.5v-2M21.5 13.5v-2" /></>,
  server: <><rect x="4" y="4" width="16" height="7" rx="2" /><rect x="4" y="13" width="16" height="7" rx="2" /><path d="M8 7.5h.01M8 16.5h.01" /></>,
  scale: <><path d="M12 4v16M7 20h10M5 7h14" /><path d="M5 7l-2.5 6a3 3 0 0 0 5 0zM19 7l-2.5 6a3 3 0 0 0 5 0z" /></>,
  puzzle: <><path d="M9 4h4v2.5a1.5 1.5 0 0 0 3 0V4h4v5h-2.5a1.5 1.5 0 0 0 0 3H20v8H4v-8h2.5a1.5 1.5 0 0 0 0-3H4V4z" /></>,
  plug: <><path d="M9 3v5M15 3v5" /><path d="M6 8h12v3a6 6 0 0 1-12 0z" /><path d="M12 17v4" /></>,
  cart: <><path d="M3 4h2.5l2 11h10l2-8H7" /><circle cx="9.5" cy="19" r="1.4" /><circle cx="16.5" cy="19" r="1.4" /></>,
  terminal: <><rect x="3" y="4.5" width="18" height="15" rx="3" /><path d="M7 10l3 2.5L7 15M12.5 15H17" /></>,
  network: <><circle cx="12" cy="5" r="2.2" /><circle cx="5" cy="18" r="2.2" /><circle cx="19" cy="18" r="2.2" /><path d="M11 7l-5 9M13 7l5 9M7.2 18h9.6" /></>,
  key: <><circle cx="8" cy="15" r="4" /><path d="M11 12l8-8M16 7l2.5 2.5M14 9l2 2" /></>,
  book: <><path d="M5 4.5A1.5 1.5 0 0 1 6.5 3H19v15H6.5A1.5 1.5 0 0 0 5 19.5z" /><path d="M5 19.5A1.5 1.5 0 0 0 6.5 21H19v-3" /></>,
  flag: <><path d="M5 21V4" /><path d="M5 4h11l-2 4 2 4H5" /></>,
  layers: <><path d="M12 3l9 5-9 5-9-5z" /><path d="M3 13l9 5 9-5" /></>,
  rocket: <><path d="M14 4c3.5 0 6 2.5 6 6l-7 7-6-6z" /><path d="M7 11l-3 1 3 4M13 17l-1 3-4-3" /><circle cx="15" cy="9" r="1.5" /></>,
  chart: <><path d="M4 20V4M4 20h16" /><path d="M8 16v-4M12 16V8M16 16v-6" /></>,
};
export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 20 }: { name: IconName; size?: number }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      {PATHS[name]}
    </svg>
  );
}

export function IconTile({ name }: { name: IconName }) {
  return <span className="px-ic"><Icon name={name} /></span>;
}

/** A page hero: eyebrow pill, title with an optional mint-gradient tail, one-line lede, actions. */
export function PxHero({ eyebrow, title, accent, lede, actions, children }: {
  eyebrow: string;
  title: ReactNode;
  accent?: ReactNode;
  lede?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <header className="px-hero">
      <span className="px-pill">{eyebrow}</span>
      <h1 className="px-title">{title}{accent && <> <span className="px-accent">{accent}</span></>}</h1>
      {lede && <p className="px-lede">{lede}</p>}
      {actions && <div className="px-actions">{actions}</div>}
      {children}
    </header>
  );
}

/** A section heading: mono kicker, title, short lede, optional link on the right. */
export function PxHead({ id, kicker, title, lede, aside }: { id: string; kicker?: string; title: ReactNode; lede?: ReactNode; aside?: ReactNode }) {
  return (
    <div className="px-head">
      <div className="px-head-copy">
        {kicker && <span className="px-kicker">{kicker}</span>}
        <h2 className="px-h2" id={id}>{title}</h2>
        {lede && <p className="px-sub">{lede}</p>}
      </div>
      {aside && <div className="px-head-aside">{aside}</div>}
    </div>
  );
}

/** A feature card: icon tile, optional mono label, title, short text, optional chip or footer. */
export function PxCard({ icon, label, title, children, chip, href, foot, id }: {
  icon?: IconName;
  label?: ReactNode;
  title: ReactNode;
  children?: ReactNode;
  chip?: ReactNode;
  href?: string;
  foot?: ReactNode;
  id?: string;
}) {
  const body = (
    <>
      {icon && <IconTile name={icon} />}
      {label && <span className="px-label">{label}</span>}
      <span className="px-card-title">{title}</span>
      {children && <span className="px-card-text">{children}</span>}
      {chip && <span className="px-chip">{chip}</span>}
      {foot && <span className="px-card-foot">{foot}</span>}
    </>
  );
  return href ? (
    <a className="px-card px-card-link" href={href} id={id}>{body}</a>
  ) : (
    <div className="px-card" id={id}>{body}</div>
  );
}
