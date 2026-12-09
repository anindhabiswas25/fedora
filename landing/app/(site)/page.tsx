import Announcement from "@/components/Announcement";
import Hero from "@/components/Hero";
import Flow from "@/components/Flow";
import Platform from "@/components/Platform";
import Fundamentals from "@/components/Fundamentals";
import Solutions from "@/components/Solutions";
import TalkToTeam from "@/components/TalkToTeam";
import SiteFooter from "@/components/SiteFooter";

export default function Home() {
  return (
    <>
      <Announcement />
      <Hero />
      <Platform />
      <Fundamentals />
      <Solutions />
      <Flow />
      <TalkToTeam />
      <SiteFooter />
    </>
  );
}
