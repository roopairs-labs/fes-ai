/* The FES AI mark: an ink rounded square holding three bars, the
   prototype's brand-mark. It inverts with the theme (ink square in light,
   light square in dark) so it always reads as the one dark-on-light
   object in the chrome. Static on purpose; the animated variant lives in
   public/fes-ai-animate.svg for activity states. */
export function FesLogo({
  size = 20,
  className = "",
}: {
  size?: number;
  className?: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 22 22"
      fill="none"
      aria-hidden
      className={`shrink-0 ${className}`}
    >
      <rect width="22" height="22" rx="5" className="fill-foreground" />
      <path
        d="M7 8h8M7 11h6M7 14h4"
        className="stroke-surface"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}
