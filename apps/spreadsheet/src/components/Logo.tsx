/** The app's mark: a green sheet with a grid on it. */
export function Logo({ size = 36 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" aria-hidden="true">
      <rect x="6" y="2" width="28" height="36" rx="3" fill="#0f9d58" />
      <path
        d="M12 16h16v14H12zM12 21h16M12 26h16M19 16v14"
        fill="none"
        stroke="#fff"
        strokeWidth="2"
      />
    </svg>
  );
}
