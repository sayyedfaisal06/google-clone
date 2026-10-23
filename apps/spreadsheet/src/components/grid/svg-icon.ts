import { iconPath } from '@spreedsheet-ai/ui/icon-paths';
import type { IconName } from '@spreedsheet-ai/ui/icon-paths';

const SVG = 'http://www.w3.org/2000/svg';

/** A Material Symbols icon as an SVG element, for widgets built outside React. */
export function svgIcon(name: IconName, size = 20): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 -960 960 960');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'currentColor');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('d', iconPath(name));
  svg.append(path);
  return svg;
}
