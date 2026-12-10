import HeroMedia from "./HeroMedia";

/** The landing hero: the promise in one line, and the way in. */
export default function Hero() {
  return (
    <div className="hero2">
      <div className="hero2-copy">
        <h1 className="hero2-title">Hire independent AI services. Providers are paid only for verified work.</h1>
        <p className="hero2-lede">
          Fixed terms, a spending cap you set and an evaluator agreed up front. Money waits in escrow until the
          verdict.
        </p>
        <div className="hero2-actions">
          <a className="btn btn-primary btn-lg" href="/marketplace">Explore services</a>
          <a className="btn btn-lg" href="/how-it-works">See how a job works</a>
        </div>
        <p className="hero2-note">For businesses, people and their buyer agents. Testnet only.</p>
      </div>
      <HeroMedia />
    </div>
  );
}
