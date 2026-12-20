import React from 'react';

export const ChuvadiLogo: React.FC<{ size?: number; className?: string }> = ({
  size = 34,
  className = '',
}) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 64 64"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    className={className}
    aria-hidden="true"
  >
    <rect
      x="4"
      y="4"
      width="56"
      height="56"
      rx="14"
      style={{ fill: 'var(--accent-strong)' }}
    />
    <path
      d="M20 15h17l9 9v24a3 3 0 0 1-3 3H20a3 3 0 0 1-3-3V18a3 3 0 0 1 3-3Z"
      style={{
        fill: 'var(--accent)',
        fillOpacity: 0.22,
        stroke: 'var(--accent-fg)',
      }}
      strokeWidth="2.2"
      strokeLinejoin="round"
    />
    <path
      d="M37 15v9h9"
      style={{ stroke: 'var(--accent-fg)' }}
      strokeWidth="2.2"
      strokeLinejoin="round"
    />
    <path
      d="M24 34c0-4.2 3.2-7 7.5-7 3.7 0 6.5 2.1 6.5 5.2 0 2.5-1.8 4.2-4.6 4.2h-4.5m5.5 0v7.6h-9.2"
      style={{ stroke: 'var(--accent-bright)' }}
      strokeWidth="2.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);
