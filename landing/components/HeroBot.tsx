/**
 * Hero illustration: an original buyer-agent robot, drawn in SVG in the landing page's palette.
 * It hovers over a mint ring, blinks, and its chest screen keeps re-drawing a check mark: the
 * "verified work" the headline promises. Decorative only; all motion stops under reduced motion.
 */
export default function HeroBot() {
  return (
    <div className="hero-bot" aria-hidden="true">
      <svg viewBox="0 0 400 440" className="hb-svg">
        <defs>
          <linearGradient id="hb-shell" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#f3f6f5" />
            <stop offset=".55" stopColor="#d5ddda" />
            <stop offset="1" stopColor="#8f9b97" />
          </linearGradient>
          <linearGradient id="hb-shell-dark" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#c9d2cf" />
            <stop offset="1" stopColor="#7d8985" />
          </linearGradient>
          <linearGradient id="hb-visor" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#1a2523" />
            <stop offset="1" stopColor="#070b0a" />
          </linearGradient>
          <linearGradient id="hb-shine" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0" stopColor="#ffffff" stopOpacity=".22" />
            <stop offset="1" stopColor="#ffffff" stopOpacity="0" />
          </linearGradient>
        </defs>

        {/* ground: a soft shadow and the hover ring */}
        <ellipse className="hb-shadow" cx="200" cy="402" rx="74" ry="10" fill="#000" opacity=".45" />
        <ellipse className="hb-ring" cx="200" cy="400" rx="78" ry="13" fill="none" stroke="#6EE7B7" strokeWidth="2" />
        <ellipse className="hb-ring hb-ring-2" cx="200" cy="400" rx="78" ry="13" fill="none" stroke="#6EE7B7" strokeWidth="1.5" />

        <g className="hb-float">
          {/* antenna */}
          <line x1="200" y1="62" x2="200" y2="34" stroke="#8f9b97" strokeWidth="5" strokeLinecap="round" />
          <circle className="hb-tip" cx="200" cy="28" r="8" fill="#6EE7B7" />

          {/* head */}
          <rect x="112" y="58" width="176" height="128" rx="52" fill="url(#hb-shell)" />
          <rect x="132" y="80" width="136" height="84" rx="38" fill="url(#hb-visor)" />
          <path d="M146 96 q20 -12 60 -10" stroke="url(#hb-shine)" strokeWidth="6" strokeLinecap="round" fill="none" />
          <g className="hb-eyes">
            <rect x="166" y="110" width="20" height="26" rx="10" fill="#6EE7B7" />
            <rect x="214" y="110" width="20" height="26" rx="10" fill="#6EE7B7" />
          </g>
          {/* ear pods */}
          <rect x="98" y="100" width="18" height="44" rx="9" fill="url(#hb-shell-dark)" />
          <rect x="284" y="100" width="18" height="44" rx="9" fill="url(#hb-shell-dark)" />

          {/* neck and torso */}
          <rect x="182" y="184" width="36" height="16" rx="6" fill="#6f7a77" />
          <path d="M136 214 q0 -18 18 -18 h92 q18 0 18 18 l-10 92 q-4 38 -54 38 q-50 0 -54 -38 z" fill="url(#hb-shell)" />
          {/* chest screen with a check that keeps re-drawing */}
          <rect x="166" y="226" width="68" height="52" rx="14" fill="url(#hb-visor)" />
          <path className="hb-check" d="M184 252 l11 11 l22 -24" fill="none" stroke="#6EE7B7" strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" />
        </g>

        {/* floating hands, each on its own rhythm */}
        <g className="hb-hand hb-hand-l">
          <rect x="86" y="236" width="30" height="62" rx="15" fill="url(#hb-shell)" />
          <rect x="91" y="296" width="20" height="8" rx="4" fill="#6EE7B7" opacity=".85" />
        </g>
        <g className="hb-hand hb-hand-r">
          <rect x="284" y="236" width="30" height="62" rx="15" fill="url(#hb-shell)" />
          <rect x="289" y="296" width="20" height="8" rx="4" fill="#6EE7B7" opacity=".85" />
        </g>
      </svg>
    </div>
  );
}
