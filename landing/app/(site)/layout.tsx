import SiteNav from "@/components/SiteNav";
import NavSpacer from "@/components/NavSpacer";
import SiteFooter from "@/components/SiteFooter";

/** Every public page shares the landing's navigation and footer. */
export default function SiteLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <a className="skip-link" href="#main">Skip to content</a>
      <SiteNav />
      <NavSpacer />
      <main id="main">{children}</main>
      <SiteFooter />
    </>
  );
}
