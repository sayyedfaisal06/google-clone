/** The app's mark: a blue page with lines of text on it. */
export function Logo({ size = 36 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" aria-hidden="true">
      <rect x="6" y="2" width="28" height="36" rx="3" fill="#4285f4" />
      <path d="M12 15h16M12 20h16M12 25h16M12 30h10" fill="none" stroke="#fff" strokeWidth="2" />
    </svg>
  );
}
