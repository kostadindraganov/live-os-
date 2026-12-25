/** A small porcelain "L" on its plate, cut from the same blocks as the buildings on the map. */
export function Logo({ className = "" }: { className?: string }) {
  return (
    <svg viewBox="0 0 48 48" className={className} aria-hidden="true">
      <path d="M24 20 45 32 24 44 3 32Z" fill="#fff" stroke="#b4c0d2" strokeWidth="1.2" strokeLinejoin="round" />
      <path d="M3 32 24 44v3L3 35Z" fill="#cbd4e2" /><path d="M45 32 24 44v3l21-12Z" fill="#b4c0d2" />
      <g stroke="#121a2c" strokeWidth="1.1" strokeLinejoin="round">
        <path d="M17 3 26 8 17 13 8 8Z" fill="#fff" />
        <path d="M8 8 17 13V36L8 31Z" fill="#cfd7e3" />
        <path d="M17 13 26 8V21L17 26Z" fill="#121a2c" />
        <path d="M26 21 40 29 31 34 17 26Z" fill="#fff" />
        <path d="M17 26 31 34V44L17 36Z" fill="#cfd7e3" />
        <path d="M31 34 40 29V39L31 44Z" fill="#121a2c" />
      </g>
    </svg>
  );
}
