/** The Cogito mark: braces around a point, "a thought, in code". Same artwork as app/icon.svg. */
export function CogitoMark({ size = 32, className }: { size?: number; className?: string }) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 64 64" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id="cogito-mark-bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#0A84FF" />
          <stop offset="1" stopColor="#5E5CE6" />
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="15" fill="url(#cogito-mark-bg)" />
      <path
        d="M25 16c-4.5 0-6.5 2.2-6.5 6.5v4c0 3.2-1.6 5.5-4.5 5.5 2.9 0 4.5 2.3 4.5 5.5v4c0 4.3 2 6.5 6.5 6.5M39 16c4.5 0 6.5 2.2 6.5 6.5v4c0 3.2 1.6 5.5 4.5 5.5-2.9 0-4.5 2.3-4.5 5.5v4c0 4.3-2 6.5-6.5 6.5"
        fill="none" stroke="#fff" strokeWidth="4.5" strokeLinecap="round" strokeLinejoin="round"
      />
      <circle cx="32" cy="32" r="4.5" fill="#fff" />
    </svg>
  );
}
