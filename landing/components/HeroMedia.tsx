"use client";

import { useEffect, useRef } from "react";

/**
 * Hero visual: a looping animated sphere (video from a Pinterest upload, used as is).
 * NOTE: the creator and licence of this clip are unknown; it needs a licence, or a replacement,
 * before the site is published.
 * Muted autoplay loop; under reduced motion it stays on the first frame.
 */
export default function HeroMedia() {
  const ref = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => (mq.matches ? v.pause() : void v.play().catch(() => {}));
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);

  return (
    <div className="hero-media" aria-hidden="true">
      <video ref={ref} src="/hero/sphere.mp4" poster="/hero/sphere-poster.jpg" muted loop playsInline autoPlay preload="auto" />
    </div>
  );
}
