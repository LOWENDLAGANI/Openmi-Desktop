import React from 'react';

interface OpenmiLogoProps {
  size?: number;
  className?: string;
}

/**
 * Authentic Openmi barred-ring emblem styled in crisp Codex monochrome.
 */
export const OpenmiLogo: React.FC<OpenmiLogoProps> = ({ size = 24, className = '' }) => {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 100 100"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-label="Openmi"
    >
      <rect width="100" height="100" rx="22" fill="var(--bg-surface)" />
      <rect
        x="1.5"
        y="1.5"
        width="97"
        height="97"
        rx="20.5"
        stroke="var(--border-strong)"
        strokeWidth="3"
      />
      <g transform="translate(16, 16) scale(2.83)">
        <path
          fillRule="evenodd"
          clipRule="evenodd"
          d="M13.04,2.78 A8.96,9.22 0 1,1 13.04,21.22 A8.96,9.22 0 1,1 13.04,2.78 Z M13.04,5.68 A5.54,6.32 0 1,0 13.04,18.32 A5.54,6.32 0 1,0 13.04,5.68 Z"
          fill="var(--text-primary)"
        />
        <path d="M2.0,8.73 L20.2,8.73 L20.2,12.0 L2.0,12.0 Z" fill="var(--text-primary)" />
      </g>
    </svg>
  );
};
