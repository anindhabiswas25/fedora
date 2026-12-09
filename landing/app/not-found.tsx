import SiteFooter from "@/components/SiteFooter";
import SiteNav from "@/components/SiteNav";
import NavSpacer from "@/components/NavSpacer";
import { StateBlock } from "@/components/ui";

/** Not-found state (UX PRD §5 state contracts) */
export default function NotFound() {
  return (
    <>
      <SiteNav />
      <NavSpacer />
      <main id="main" className="page page-narrow">
        <StateBlock title="Page not found" action={<div className="row"><a className="btn btn-primary" href="/marketplace">Explore services</a><a className="btn" href="/docs">Docs</a></div>}>
          The link may be old, or the resource may belong to an organization you're not signed in to.
        </StateBlock>
      </main>
      <SiteFooter />
    </>
  );
}
