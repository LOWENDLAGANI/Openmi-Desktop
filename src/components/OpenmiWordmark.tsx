import React, { useId } from "react";

interface OpenmiWordmarkProps {
  size?: "sm" | "md" | "lg";
  className?: string;
}

/**
 * Sleek sculpted Openmi emblem (clean geometric open-arch mark with soft
 * vertical gradient depth — zero blocky pixels).
 */
export const OpenmiMark: React.FC<{ className?: string }> = ({ className = "h-12 w-12" }) => {
  const gradId = useId();
  return (
    <svg
      viewBox="0 0 64 64"
      className={`select-none ${className}`}
      fill="none"
      aria-label="Openmi"
      role="img"
    >
      <defs>
        <linearGradient id={gradId} x1="32" y1="6" x2="32" y2="58" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="currentColor" stopOpacity="0.92" />
          <stop offset="65%" stopColor="currentColor" stopOpacity="0.45" />
          <stop offset="100%" stopColor="currentColor" stopOpacity="0.14" />
        </linearGradient>
      </defs>
      {/* Smooth sculpted open-ring arch */}
      <path
        d="M32 9C19.85 9 10 18.85 10 31c0 8.55 4.88 15.96 12.01 19.59a3.5 3.5 0 0 0 4.71-1.56l1.34-2.69a3.5 3.5 0 0 0-1.54-4.68C22.07 39.4 19 35.51 19 31c0-7.18 5.82-13 13-13s13 5.82 13 13c0 4.51-3.07 8.4-7.52 10.66a3.5 3.5 0 0 0-1.54 4.68l1.34 2.69a3.5 3.5 0 0 0 4.71 1.56C49.12 46.96 54 39.55 54 31 54 18.85 44.15 9 32 9Z"
        fill={`url(#${gradId})`}
      />
      <circle cx="32" cy="31" r="4.5" fill="currentColor" fillOpacity="0.55" />
    </svg>
  );
};

/**
 * Clean modern sans-serif Openmi lockup for auth & splash views.
 */
export const OpenmiWordmark: React.FC<OpenmiWordmarkProps> = ({
  size = "md",
  className = "",
}) => {
  const iconSize = size === "lg" ? "h-10 w-10" : size === "sm" ? "h-5 w-5" : "h-7 w-7";
  const textSize =
    size === "lg"
      ? "text-2xl font-semibold tracking-[-0.03em]"
      : size === "sm"
        ? "text-sm font-semibold tracking-[-0.02em]"
        : "text-lg font-semibold tracking-[-0.025em]";

  return (
    <div className={`inline-flex items-center gap-2.5 select-none text-[var(--text)] ${className}`}>
      <OpenmiMark className={iconSize} />
      <span className={textSize}>Openmi</span>
    </div>
  );
};

/**
 * Compact geometric Openmi glyph for headers and settings.
 */
export const OpenmiGlyph: React.FC<{ className?: string }> = ({ className = "h-5 w-5" }) => (
  <svg viewBox="0 0 24 24" className={className} fill="none" aria-hidden="true">
    <path
      d="M12 3.25A8.75 8.75 0 0 0 7.9 19.72a1.35 1.35 0 0 0 1.82-.6l.52-1.04a1.35 1.35 0 0 0-.6-1.8A5.25 5.25 0 1 1 14.36 16.28a1.35 1.35 0 0 0-.6 1.8l.52 1.04a1.35 1.35 0 0 0 1.82.6A8.75 8.75 0 0 0 12 3.25Z"
      fill="currentColor"
    />
    <circle cx="12" cy="12" r="1.8" fill="currentColor" fillOpacity="0.7" />
  </svg>
);
