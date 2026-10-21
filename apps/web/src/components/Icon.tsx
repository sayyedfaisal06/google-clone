import { PATHS } from './icon-paths.ts';
import type { IconName } from './icon-paths.ts';

export type { IconName } from './icon-paths.ts';

interface IconProps {
  name: IconName;
  /** In CSS px (the paths are drawn for 20). */
  size?: number;
}

/** An icon in the current text colour. */
export function Icon({ name, size = 20 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 -960 960 960" fill="currentColor" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  );
}

/** Text, fill or border colour: the icon with the chosen colour in the bar under it, as in Sheets. */
export function ColorIcon({
  name,
  color,
  size = 20,
}: {
  name: 'format_color_text' | 'format_color_fill' | 'border_color';
  color: string;
  size?: number;
}) {
  return (
    <svg width={size} height={size} viewBox="0 -960 960 960" fill="currentColor" aria-hidden="true">
      <path d={PATHS[`${name}_glyph`]} />
      <rect x="96" y="-192" width="768" height="192" fill={color} />
    </svg>
  );
}
