/**
 * The mark: a sprout, two leaves on a stem over a line of soil. It is drawn
 * in the text colour, so it reads in both themes and takes the accent
 * wherever a text-primary class is set on it. public/favicon.svg is the same
 * drawing.
 */
export function SeedMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" className={className} fill="currentColor" aria-hidden="true" focusable="false">
      <path d="M32 38C20 38 12 30 12 18C24 18 32 26 32 38Z" />
      <path d="M32 28C32 18 39 10 52 10C52 22 44 28 32 28Z" />
      <rect x="30" y="26" width="4" height="30" rx="2" />
      <rect x="18" y="54" width="28" height="4" rx="2" />
    </svg>
  );
}
