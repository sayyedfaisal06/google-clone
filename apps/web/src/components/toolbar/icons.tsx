import type { ReactNode } from 'react';

import type { BorderTarget } from '../grid/commands.ts';
import type { Alignment, VerticalAlignment, WrapMode } from '../grid/format.ts';

/** An 18px line icon drawn in the current text colour. */
function Icon({ children }: { children: ReactNode }) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

export function MergeIcon() {
  return (
    <Icon>
      <path d="M3 5v14M21 5v14M7 12h10M10 9l-3 3 3-3M14 9l3 3-3 3" />
    </Icon>
  );
}

/** "A" over a bar in the chosen text colour. */
export function TextColorIcon({ color }: { color: string }) {
  return (
    <Icon>
      <path d="M7 15l5-11 5 11M9 11h6" />
      <rect x="3" y="18" width="18" height="4" fill={color} stroke="none" />
    </Icon>
  );
}

/** A paint bucket over a bar in the chosen fill colour. */
export function FillColorIcon({ color }: { color: string }) {
  return (
    <Icon>
      <path d="M5 9l6-6 7 7-6 6zM18 10l1 3a1.5 1.5 0 0 1-3 0z" />
      <rect x="3" y="18" width="18" height="4" fill={color} stroke="none" />
    </Icon>
  );
}

export function ClearFormattingIcon() {
  return (
    <Icon>
      <path d="M6 5h12M12 5l-3 14M4 4l16 16" />
    </Icon>
  );
}

export function FilterIcon() {
  return (
    <Icon>
      <path d="M4 5h16l-6 7v6l-4 2v-8z" />
    </Icon>
  );
}

export function ConditionalFormattingIcon() {
  return (
    <Icon>
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <path d="M3 9h18M9 21V9" />
      <path d="M13 13h5v5h-5z" fill="currentColor" stroke="none" />
    </Icon>
  );
}

const BORDER_PATHS: Record<BorderTarget, { solid: string; light: string }> = {
  all: { solid: 'M4 4h16v16H4zM12 4v16M4 12h16', light: '' },
  inner: { solid: 'M12 4v16M4 12h16', light: 'M4 4h16v16H4z' },
  horizontal: { solid: 'M4 12h16', light: 'M4 4h16v16H4zM12 4v16' },
  vertical: { solid: 'M12 4v16', light: 'M4 4h16v16H4zM4 12h16' },
  outer: { solid: 'M4 4h16v16H4z', light: 'M12 4v16M4 12h16' },
  left: { solid: 'M4 4v16', light: 'M4 4h16v16M4 20h16M12 4v16M4 12h16' },
  top: { solid: 'M4 4h16', light: 'M4 4v16h16V4M12 4v16M4 12h16' },
  right: { solid: 'M20 4v16', light: 'M20 4H4v16h16M12 4v16M4 12h16' },
  bottom: { solid: 'M4 20h16', light: 'M4 20V4h16v16M12 4v16M4 12h16' },
  none: { solid: '', light: 'M4 4h16v16H4zM12 4v16M4 12h16' },
};

/** A 2×2 grid with the edges a border choice sets drawn solid and the rest dotted. */
export function BorderIcon({ target }: { target: BorderTarget }) {
  const { solid, light } = BORDER_PATHS[target];
  return (
    <Icon>
      {light && <path d={light} strokeWidth="1" strokeDasharray="1 2" />}
      {solid && <path d={solid} />}
    </Icon>
  );
}

export function AlignIcon({ align }: { align: Alignment }) {
  const lines = {
    left: 'M4 6h16M4 10h10M4 14h16M4 18h10',
    center: 'M4 6h16M7 10h10M4 14h16M7 18h10',
    right: 'M4 6h16M10 10h10M4 14h16M10 18h10',
  };
  return (
    <Icon>
      <path d={lines[align]} />
    </Icon>
  );
}

export function VerticalAlignIcon({ align }: { align: VerticalAlignment }) {
  const shapes = {
    top: 'M4 4h16M12 8v12M8 12l4-4 4 4',
    middle: 'M4 12h16M12 3v5M12 16v5M9 6l3 2 3-2M9 18l3-2 3 2',
    bottom: 'M4 20h16M12 4v12M8 12l4 4 4-4',
  };
  return (
    <Icon>
      <path d={shapes[align]} />
    </Icon>
  );
}

export function WrapIcon({ mode }: { mode: WrapMode }) {
  const shapes = {
    overflow: 'M4 4v16M14 4v16M7 12h13M17 9l3 3-3 3',
    wrap: 'M4 4v16M20 4v16M7 8h8a3 3 0 0 1 0 6h-4M13 12l-2 2 2 2',
    clip: 'M4 4v16M14 4v16M7 12h7',
  };
  return (
    <Icon>
      <path d={shapes[mode]} />
    </Icon>
  );
}
