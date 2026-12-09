import SiteNav from "@/components/SiteNav";
import NavSpacer from "@/components/NavSpacer";

/** Every public page shares the landing's navigation. The footer is on the home page only. */
export default function SiteLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <a className="skip-link" href="#main">Skip to content</a>
      <SiteNav />
      <NavSpacer />
      <main id="main">{children}</main>
    </>
  );
}
