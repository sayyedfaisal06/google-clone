import type { DocumentLayout, Line, Marker } from './layout.ts';
import { PAGE_HEIGHT, PAGE_WIDTH } from './layout.ts';
import { setTextRendering } from './measure.ts';

/** Docs' selection: a light blue behind the text. */
const SELECTION = 'rgba(26, 115, 232, 0.25)';
/** Others' selections are their colour, fainter. */
const COLLABORATOR_ALPHA = 0.22;

export interface PaintOptions {
  /** Device pixels per document pixel (zoom × devicePixelRatio). */
  scale: number;
  /** This session's selection (when it isn't just a caret). */
  selection: { from: number; to: number } | null;
  /** Others' selections. */
  collaborators: readonly { from: number; to: number; color: string }[];
}

/**
 * Paints one page onto a canvas, as Docs' tiles are painted (docs/GOOGLE_DOCS_EDITOR_INTERNALS.md
 * §3.3): the page, then selections (others', then this session's), then each line's highlights,
 * text and decorations, and list markers. The canvas is sized for the page at `scale`.
 */
export function paintPage(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  layout: DocumentLayout,
  pageIndex: number,
  options: PaintOptions,
) {
  ctx.setTransform(options.scale, 0, 0, options.scale, 0, 0);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, PAGE_WIDTH, PAGE_HEIGHT);
  setTextRendering(ctx);

  for (const { from, to, color } of options.collaborators) {
    ctx.globalAlpha = COLLABORATOR_ALPHA;
    ctx.fillStyle = color;
    for (const rect of layout.rects(from, to)) {
      if (rect.page === pageIndex) ctx.fillRect(rect.x, rect.y, rect.width, rect.height);
    }
    ctx.globalAlpha = 1;
  }
  if (options.selection) {
    ctx.fillStyle = SELECTION;
    for (const rect of layout.rects(options.selection.from, options.selection.to)) {
      if (rect.page === pageIndex) ctx.fillRect(rect.x, rect.y, rect.width, rect.height);
    }
  }

  const page = layout.pages[pageIndex];
  if (!page) return;
  for (const line of page.lines) {
    paintLine(ctx, line);
    if (line.paragraph.marker && line === line.paragraph.lines[0]) {
      paintMarker(ctx, line, line.paragraph.marker);
    }
  }
}

function paintLine(ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, line: Line) {
  const baseline = line.top + line.shape.baseline;
  // A ticked checklist item is struck through.
  const struck = line.paragraph.style.list === 'check' && line.paragraph.style.checked;
  for (const fragment of line.shape.fragments) {
    const { face, style } = fragment;
    const y = baseline + face.shift;
    if (style.background) {
      ctx.fillStyle = style.background;
      ctx.fillRect(fragment.x, y - face.ascent, fragment.width, face.ascent + face.descent);
    }
    ctx.font = face.font;
    ctx.fillStyle = style.color;
    // Runs are laid out left to right, so the browser mustn't reorder them (as Docs does, §3.5).
    ctx.fillText(`‭${fragment.text}‬`, fragment.x, y);
    const thickness = Math.max(1, face.size / 15);
    if (style.underline) {
      ctx.fillRect(fragment.x, y + face.size * 0.12, fragment.width, thickness);
    }
    if (style.strikethrough || struck) {
      ctx.fillRect(fragment.x, y - face.size * 0.3, fragment.width, thickness);
    }
  }
}

function paintMarker(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  line: Line,
  marker: Marker,
) {
  const baseline = line.top + line.shape.baseline;
  const { face } = marker;
  if (marker.text !== null) {
    ctx.font = face.font;
    ctx.fillStyle = marker.color;
    ctx.fillText(marker.text, marker.x, baseline);
    return;
  }
  // A checklist's box, ticked when checked.
  const size = face.size * 0.8;
  const top = baseline - size * 0.9;
  ctx.lineWidth = Math.max(1, face.size / 12);
  ctx.strokeStyle = '#444746';
  ctx.beginPath();
  ctx.roundRect(marker.x, top, size, size, size * 0.15);
  ctx.stroke();
  if (!marker.checked) return;
  ctx.strokeStyle = '#1a73e8';
  ctx.lineWidth = Math.max(1.5, face.size / 9);
  ctx.beginPath();
  ctx.moveTo(marker.x + size * 0.2, top + size * 0.52);
  ctx.lineTo(marker.x + size * 0.42, top + size * 0.74);
  ctx.lineTo(marker.x + size * 0.82, top + size * 0.28);
  ctx.stroke();
}

/** A picture of the first page, `width` pixels wide (for the document's card on the home page). */
export async function firstPageThumbnail(
  layout: DocumentLayout,
  width: number,
): Promise<Blob | null> {
  const scale = width / PAGE_WIDTH;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(PAGE_WIDTH * scale);
  canvas.height = Math.round(PAGE_HEIGHT * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  paintPage(ctx, layout, 0, { scale, selection: null, collaborators: [] });
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
}
