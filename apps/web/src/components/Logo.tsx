/** Brand mark: a serving bowl with a leaf-shaped lamp flame. Decorative. */
export function LogoMark({ size = 34 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" aria-hidden="true" focusable="false">
      <circle cx="20" cy="20" r="20" fill="#b0361a" />
      <path d="M20 6.5c3.6 3.2 3.9 7 .3 10.6-.1.1-.2.1-.3 0-3.6-3.6-3.3-7.4 0-10.6z" fill="#f6c443" />
      <path d="M20 9.5v6" stroke="#b0361a" strokeWidth="1.1" strokeLinecap="round" />
      <path d="M8 21.5h24c0 5.2-4.6 9-12 9s-12-3.8-12-9z" fill="#fdebcc" />
      <rect x="14" y="31" width="12" height="2.6" rx="1.3" fill="#fdebcc" />
    </svg>
  );
}
