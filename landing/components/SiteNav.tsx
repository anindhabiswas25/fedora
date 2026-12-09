"use client";

import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";

const LINKS = [
  { href: "/marketplace", label: "Explore" },
  { href: "/how-it-works", label: "How it works" },
  { href: "/developers", label: "Developers" },
  { href: "/enterprise", label: "Enterprise" },
  { href: "/docs", label: "Docs" },
] as const;

/**
 * Transparent at the top of the page; once anything has scrolled it fades to
 * bg-surface/75 with a 20px backdrop blur and a bottom border, over 400ms.
 * Below 1024px the links move into a disclosure menu with the same order.
 */
export default function SiteNav() {
  const [scrolled, setScrolled] = useState(false);
  const [open, setOpen] = useState(false);
  const pathname = usePathname();

  useEffect(() => {
    let ticking = false;
    const apply = () => {
      setScrolled(window.scrollY > 0);
      ticking = false;
    };
    const onScroll = () => {
      if (!ticking) {
        ticking = true;
        requestAnimationFrame(apply);
      }
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    apply();
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  // A navigation closes the menu.
  useEffect(() => setOpen(false), [pathname]);

  const current = (href: string) =>
    pathname === href || pathname.startsWith(`${href}/`) ? "page" : undefined;

  return (
    <header className="site-nav" data-is-scrolled={scrolled || open ? "true" : "false"}>
      <div className="nav-inner">
        <nav className="nav" aria-label="Main">
          <a className="logo" href="/" aria-label="fedora_ home">fedora<span className="logo-accent">_</span></a>
          <div className="nav-links">
            {LINKS.map((l) => (
              <a key={l.href} href={l.href} aria-current={current(l.href)}>{l.label}</a>
            ))}
          </div>
          <div className="nav-right">
            <a className="nav-secondary" href="/app">Open workspace</a>
            <a className="explorer-btn" href="/marketplace" id="explore-button">Explore services</a>
            <button
              type="button"
              className="nav-menu-btn"
              aria-expanded={open}
              aria-controls="mobile-nav"
              onClick={() => setOpen((o) => !o)}
            >
              <span className="sr-only">{open ? "Close menu" : "Open menu"}</span>
              <svg aria-hidden="true" width="18" height="18" viewBox="0 0 256 256" fill="currentColor">
                {open ? (
                  <path d="M205.66,194.34a8,8,0,0,1-11.32,11.32L128,139.31,61.66,205.66a8,8,0,0,1-11.32-11.32L116.69,128,50.34,61.66A8,8,0,0,1,61.66,50.34L128,116.69l66.34-66.35a8,8,0,0,1,11.32,11.32L139.31,128Z" />
                ) : (
                  <path d="M224,128a8,8,0,0,1-8,8H40a8,8,0,0,1,0-16H216A8,8,0,0,1,224,128ZM40,72H216a8,8,0,0,0,0-16H40a8,8,0,0,0,0,16ZM216,184H40a8,8,0,0,0,0,16H216a8,8,0,0,0,0-16Z" />
                )}
              </svg>
            </button>
          </div>
        </nav>
        {open && (
          <div className="mobile-nav" id="mobile-nav">
            {LINKS.map((l) => (
              <a key={l.href} href={l.href} aria-current={current(l.href)}>{l.label}</a>
            ))}
            <a href="/app">Open workspace</a>
            <a href="/status">Status</a>
          </div>
        )}
      </div>
    </header>
  );
}
