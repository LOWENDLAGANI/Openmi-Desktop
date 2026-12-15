import React from "react";

interface OpenmiWordmarkProps {
  size?: "sm" | "md" | "lg";
  className?: string;
}

/**
 * Geometric dual-tone blocky wordmark spelling "openmi", inspired by the
 * crisp pixel-grid typography of OpenCode ("open" in muted gray, "mi" in
 * crisp foreground with subtle inner counter shading).
 */
export const OpenmiWordmark: React.FC<OpenmiWordmarkProps> = ({
  size = "md",
  className = "",
}) => {
  const height = size === "lg" ? 44 : size === "sm" ? 20 : 32;
  // Coordinate system: 1 unit = 4px block. Total width = 36 units (144px), height = 6 units (24px)
  // Letters (each height 5, baseline y=0..5, descender 'p' goes to y=6):
  // o: x=0..4, p: x=5..9, e: x=10..14, n: x=15..19  ("open" -> muted)
  // m: x=21..28, i: x=30..33 ("mi" -> bright foreground)
  return (
    <svg
      viewBox="0 0 136 24"
      height={height}
      aria-label="openmi"
      role="img"
      className={`select-none ${className}`}
      fill="none"
    >
      {/* === "open" (muted tone with subtle darker inner fill) === */}
      <g>
        {/* o (x=0..16, y=0..20) */}
        <rect x="4" y="4" width="8" height="12" fill="var(--text-subtle)" opacity="0.45" />
        <path
          d="M0 0h16v20H0V0zm4 4v12h8V4H4z"
          fill="var(--text-muted)"
          fillRule="evenodd"
        />

        {/* p (x=20..36, y=0..24) */}
        <rect x="24" y="4" width="8" height="12" fill="var(--text-subtle)" opacity="0.45" />
        <path
          d="M20 0h16v20H24v4h-4V0zm4 4v12h8V4h-8z"
          fill="var(--text-muted)"
          fillRule="evenodd"
        />

        {/* e (x=40..56, y=0..20) */}
        <rect x="44" y="4" width="8" height="4" fill="var(--text-subtle)" opacity="0.45" />
        <rect x="44" y="12" width="12" height="4" fill="var(--text-subtle)" opacity="0.3" />
        <path
          d="M40 0h16v12H44v4h12v4H40V0zm4 4v4h8V4h-8z"
          fill="var(--text-muted)"
          fillRule="evenodd"
        />

        {/* n (x=60..76, y=0..20) */}
        <rect x="64" y="4" width="8" height="16" fill="var(--text-subtle)" opacity="0.35" />
        <path
          d="M60 0h16v20h-4V4h-8v16h-4V0z"
          fill="var(--text-muted)"
        />
      </g>

      {/* === "mi" (bright foreground with subtle shadow cavity) === */}
      <g>
        {/* m (x=82..114, y=0..20) - crisp double-arch block m */}
        <rect x="86" y="4" width="8" height="16" fill="var(--text-muted)" opacity="0.3" />
        <rect x="98" y="4" width="8" height="16" fill="var(--text-muted)" opacity="0.3" />
        <path
          d="M82 0h28v20h-4V4h-8v16h-4V4h-8v16h-4V0z"
          fill="var(--text)"
        />

        {/* i (x=116..132, y=0..20) - bold geometric i with top block */}
        <rect x="118" y="0" width="8" height="4" fill="var(--text)" />
        <rect x="118" y="7" width="8" height="13" fill="var(--text)" />
        <rect x="126" y="7" width="4" height="13" fill="var(--text-muted)" opacity="0.28" />
      </g>
    </svg>
  );
};

/**
 * Compact square geometric "O" glyph for the 48px navigation rail.
 */
export const OpenmiGlyph: React.FC<{ className?: string }> = ({ className = "h-5 w-5" }) => (
  <svg viewBox="0 0 24 24" className={className} fill="none" aria-hidden="true">
    <rect x="6" y="6" width="12" height="12" fill="currentColor" opacity="0.22" />
    <path
      d="M3 3h18v18H3V3zm4 4v10h10V7H7z"
      fill="currentColor"
      fillRule="evenodd"
    />
  </svg>
);
