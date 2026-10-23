import { charWidth, fontFace, PX_PER_PT } from './measure.ts';
import type { FontFace } from './measure.ts';
import type { DocModel } from './model.ts';
import { LINE_BREAK, PAGE_BREAK, PARAGRAPH_END } from './mutations.ts';
import { resolveDocument, resolveParagraph, resolveText } from './styles.ts';
import type {
  NamedStyle,
  ParagraphStyle,
  ResolvedParagraphStyle,
  ResolvedTextStyle,
  TextStyle,
} from './styles.ts';

/** A US Letter page at 96 dpi (Docs' default page setup; its margins are the document's style). */
export const PAGE_WIDTH = 816;
export const PAGE_HEIGHT = 1056;
/** Default tab stops every half inch, from the left margin. */
const TAB_STOP = 48;
/** How far a selection reaches past a paragraph's end (it includes the paragraph mark). */
const MARK_WIDTH = 5;

/** Docs' bullets and numbering by level, repeating every three levels. */
const BULLETS = ['●', '○', '■'];

/** A run of text drawn at once (one style, no tabs or breaks in it). Offsets are in its paragraph. */
export interface Fragment {
  from: number;
  to: number;
  text: string;
  /** Page x of its start, and its width (with any justification). */
  x: number;
  width: number;
  style: ResolvedTextStyle;
  face: FontFace;
}

/** A line as laid out in its paragraph (the same wherever the paragraph is). */
export interface LineShape {
  /** Offsets in the paragraph: the line holds `from`…`to - 1` (its paragraph's last line, the mark). */
  from: number;
  to: number;
  /** The caret's page x before each offset, `from` to `to`. */
  xs: Float64Array;
  height: number;
  /** From the line's top. */
  baseline: number;
  /** The tallest font on the line, above and below the baseline. */
  ascent: number;
  descent: number;
  fragments: Fragment[];
  /** It ends because the text wrapped: its end is also the next line's start. */
  wrapped: boolean;
  /** It ends with a page break, so the next line starts a new page. */
  pageBreak: boolean;
}

/** A list item's bullet, number or checkbox, before its first line. */
export interface Marker {
  /** The bullet or number; null for a checkbox. */
  text: string | null;
  checked: boolean;
  /** Page x. */
  x: number;
  face: FontFace;
  color: string;
}

interface ParagraphShape {
  lines: LineShape[];
  marker: Marker | null;
}

export interface Line {
  shape: LineShape;
  /** Document indexes of its first character and after its last. */
  start: number;
  end: number;
  page: number;
  /** Page y. */
  top: number;
  paragraph: Paragraph;
}

export interface Paragraph {
  start: number;
  /** Its mark's index. */
  end: number;
  style: ResolvedParagraphStyle;
  marker: Marker | null;
  lines: Line[];
}

export interface Page {
  lines: Line[];
}

/** Where the caret is drawn: on a page, in page coordinates. */
export interface CaretBox {
  page: number;
  x: number;
  top: number;
  height: number;
  line: Line;
}

/** A place in the document: before `position`, at the end of the line before when `atLineEnd`. */
export interface Place {
  position: number;
  atLineEnd: boolean;
}

/**
 * A document laid out on pages: paragraphs broken into lines (measured with canvas, as Docs does,
 * §3.6), and the lines put on pages. Answers where things are: the caret, selections, what's under
 * the pointer, the line above or below.
 */
export class DocumentLayout {
  readonly paragraphs: readonly Paragraph[];
  readonly lines: readonly Line[];
  readonly pages: readonly Page[];

  constructor(paragraphs: readonly Paragraph[], lines: readonly Line[], pages: readonly Page[]) {
    this.paragraphs = paragraphs;
    this.lines = lines;
    this.pages = pages;
  }

  /** The line a place is on. */
  lineIndexAt({ position, atLineEnd }: Place): number {
    let low = 0;
    let high = this.lines.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (this.lines[middle].start <= position) low = middle;
      else high = middle - 1;
    }
    const before = this.lines[low - 1];
    if (atLineEnd && low > 0 && this.lines[low].start === position && before.shape.wrapped) {
      return low - 1;
    }
    return low;
  }

  /** Page x of the caret before `position` on `line`. */
  x(line: Line, position: number): number {
    const { xs } = line.shape;
    return xs[Math.max(0, Math.min(xs.length - 1, position - line.start))];
  }

  caret(place: Place): CaretBox {
    const line = this.lines[this.lineIndexAt(place)];
    const offset = place.position - line.paragraph.start;
    // As tall as the text before it (or after it, at a line's start).
    const fragment =
      line.shape.fragments.find((f) => f.from < offset && offset <= f.to) ??
      line.shape.fragments.find((f) => f.from >= offset) ??
      line.shape.fragments.at(-1);
    const face = fragment?.face;
    const ascent = face ? face.ascent : line.shape.ascent;
    const descent = face ? face.descent : line.shape.descent;
    const baseline = line.top + line.shape.baseline + (face?.shift ?? 0);
    return {
      page: line.page,
      x: this.x(line, place.position),
      top: baseline - ascent,
      height: ascent + descent,
      line,
    };
  }

  /** The place nearest page point (`x`, `y`) on page `page`. */
  hit(page: number, x: number, y: number): Place {
    const lines = this.pages[Math.max(0, Math.min(this.pages.length - 1, page))].lines;
    const line = lines.find((l) => y < l.top + l.shape.height) ?? lines[lines.length - 1];
    return this.hitLine(line, x);
  }

  /** The place on `line` nearest page x `x`. */
  hitLine(line: Line, x: number): Place {
    const { xs, wrapped } = line.shape;
    // A wrapped line's end is the next line's start; any other line ends before its last character
    // (its paragraph mark, or a line or page break).
    const last = wrapped ? xs.length - 1 : xs.length - 2;
    let best = 0;
    for (let k = 1; k <= last; k++) {
      if (Math.abs(xs[k] - x) < Math.abs(xs[best] - x)) best = k;
    }
    return { position: line.start + best, atLineEnd: wrapped && best === xs.length - 1 };
  }

  /** The start or end of the line a place is on (Home and End). */
  lineBoundary(place: Place, edge: 'start' | 'end'): Place {
    const line = this.lines[this.lineIndexAt(place)];
    if (edge === 'start') return { position: line.start, atLineEnd: false };
    if (line.shape.wrapped) return { position: line.end, atLineEnd: true };
    return { position: line.end - 1, atLineEnd: false };
  }

  /** The place on the line `lines` away (up is negative), nearest page x `x`; null past either end. */
  lineAway(place: Place, lines: number, x: number): Place | null {
    const target = this.lineIndexAt(place) + lines;
    if (target < 0 || target >= this.lines.length) return null;
    return this.hitLine(this.lines[target], x);
  }

  /** Rectangles covering `from`…`to - 1`, line by line (selections). */
  rects(
    from: number,
    to: number,
  ): { page: number; x: number; y: number; width: number; height: number }[] {
    const rects = [];
    if (from >= to) return [];
    for (
      let i = this.lineIndexAt({ position: from, atLineEnd: false });
      i < this.lines.length;
      i++
    ) {
      const line = this.lines[i];
      if (line.start >= to) break;
      const left = this.x(line, Math.max(from, line.start));
      const right = this.x(line, Math.min(to, line.end));
      if (right > left) {
        rects.push({
          page: line.page,
          x: left,
          y: line.top,
          width: right - left,
          height: line.shape.height,
        });
      }
    }
    return rects;
  }

  /** The paragraph `position` is in. */
  paragraphAt(position: number): Paragraph {
    return this.lines[this.lineIndexAt({ position, atLineEnd: false })].paragraph;
  }
}

/**
 * Lays out a document, again after each change: a paragraph whose text, formatting and list
 * marker haven't changed reuses its lines from last time, so only what changed is measured.
 */
export class Layouter {
  #cache = new Map<string, ParagraphShape>();
  readonly #styleIds = new WeakMap<object, number>();
  #nextStyleId = 1;
  readonly #resolved = new WeakMap<TextStyle, Map<NamedStyle, ResolvedTextStyle>>();

  /** Forgets every paragraph's lines (fonts changed). */
  clear() {
    this.#cache = new Map();
  }

  layout(model: DocModel): DocumentLayout {
    const text = model.text;
    const used = new Map<string, ParagraphShape>();
    const paragraphs: Paragraph[] = [];
    const lines: Line[] = [];
    const pages: Page[] = [{ lines: [] }];
    // Numbered lists count per list and level.
    const counters = new Map<string, number[]>();
    const margins = resolveDocument(model.documentStyle);
    const top = margins.marginTop * PX_PER_PT;
    const bottom = PAGE_HEIGHT - margins.marginBottom * PX_PER_PT;
    const sides = { left: margins.marginLeft * PX_PER_PT, right: margins.marginRight * PX_PER_PT };
    let y = top;

    for (let start = 1; start < text.length;) {
      const end = text.indexOf(PARAGRAPH_END, start);
      const style = resolveParagraph(model.paragraphStyleAt(end) as ParagraphStyle);
      const markerText = style.list ? this.#markerText(style, counters) : null;
      const key = `${sides.left},${sides.right}\u0001${this.#key(model, start, end, markerText)}`;
      let shape = used.get(key) ?? this.#cache.get(key);
      if (!shape) shape = this.#layoutParagraph(model, start, end, style, markerText, sides);
      used.set(key, shape);

      const paragraph: Paragraph = { start, end, style, marker: shape.marker, lines: [] };
      paragraphs.push(paragraph);
      y += style.spaceBefore * PX_PER_PT;
      for (const lineShape of shape.lines) {
        const page = pages[pages.length - 1];
        if (y + lineShape.height > bottom && page.lines.length > 0) {
          pages.push({ lines: [] });
          y = top;
        }
        const line: Line = {
          shape: lineShape,
          start: start + lineShape.from,
          end: start + lineShape.to,
          page: pages.length - 1,
          top: y,
          paragraph,
        };
        paragraph.lines.push(line);
        lines.push(line);
        pages[pages.length - 1].lines.push(line);
        y += lineShape.height;
        if (lineShape.pageBreak) {
          pages.push({ lines: [] });
          y = top;
        }
      }
      y += style.spaceAfter * PX_PER_PT;
      start = end + 1;
    }
    this.#cache = used;
    return new DocumentLayout(
      paragraphs,
      lines,
      pages.filter((page) => page.lines.length > 0),
    );
  }

  #styleId(style: object): number {
    let id = this.#styleIds.get(style);
    if (id === undefined) {
      id = this.#nextStyleId++;
      this.#styleIds.set(style, id);
    }
    return id;
  }

  /** Everything a paragraph's lines depend on. */
  #key(model: DocModel, start: number, end: number, markerText: string | null): string {
    let runs = '';
    let previous: object | null = null;
    for (let i = start; i <= end; i++) {
      const style = model.textStyleAt(i);
      if (style !== previous) {
        runs += `${i - start}:${this.#styleId(style)},`;
        previous = style;
      }
    }
    const paragraphStyle = this.#styleId(model.paragraphStyleAt(end));
    return `${paragraphStyle}\u0001${markerText ?? ''}\u0001${runs}\u0001${model.text.slice(start, end)}`;
  }

  #resolve(style: Readonly<TextStyle>, namedStyle: NamedStyle): ResolvedTextStyle {
    let byName = this.#resolved.get(style);
    if (!byName) {
      byName = new Map();
      this.#resolved.set(style, byName);
    }
    let resolved = byName.get(namedStyle);
    if (!resolved) {
      resolved = resolveText(style, namedStyle);
      byName.set(namedStyle, resolved);
    }
    return resolved;
  }

  #markerText(style: ResolvedParagraphStyle, counters: Map<string, number[]>): string {
    const level = style.listLevel;
    if (style.list === 'bullet') return BULLETS[level % 3];
    if (style.list === 'check') return '';
    const id = style.listId ?? '';
    const counts = counters.get(id) ?? [];
    counters.set(id, counts);
    counts[level] = (counts[level] ?? 0) + 1;
    counts.length = level + 1;
    const n = counts[level];
    const kind = level % 3;
    return `${kind === 0 ? n : kind === 1 ? alphabetic(n) : roman(n)}.`;
  }

  #layoutParagraph(
    model: DocModel,
    start: number,
    end: number,
    paragraph: ResolvedParagraphStyle,
    markerText: string | null,
    margins: { left: number; right: number },
  ): ParagraphShape {
    const text = model.text.slice(start, end);
    const n = text.length;
    const styles: ResolvedTextStyle[] = [];
    const faces: FontFace[] = [];
    const widths = new Float64Array(n + 1);
    for (let i = 0; i <= n; i++) {
      const style = this.#resolve(model.textStyleAt(start + i), paragraph.namedStyle);
      styles.push(style);
      faces.push(fontFace(style));
    }
    for (let i = 0; i < n; i++) {
      const code = text.charCodeAt(i);
      if (code >= 0xd800 && code <= 0xdbff && i + 1 < n) {
        // A surrogate pair is measured together; its second half takes no space.
        widths[i] = charWidth(faces[i].font, text.slice(i, i + 2));
        widths[++i] = 0;
      } else if (text[i] === LINE_BREAK || text[i] === PAGE_BREAK) {
        widths[i] = 0;
      } else {
        widths[i] = charWidth(faces[i].font, text[i]);
      }
    }
    widths[n] = MARK_WIDTH;

    // A list item's first line starts at the text's indent (its bullet is at the first-line one).
    const { indentStart } = paragraph;
    const firstIndent = paragraph.list ? indentStart : paragraph.indentFirstLine;
    const left = (indent: number) => margins.left + indent * PX_PER_PT;
    const right = PAGE_WIDTH - margins.right - paragraph.indentEnd * PX_PER_PT;
    const tabWidth = (x: number) => {
      const fromMargin = x - margins.left;
      return Math.max(1, (Math.floor(fromMargin / TAB_STOP) + 1) * TAB_STOP - fromMargin);
    };

    const lines: LineShape[] = [];
    let from = 0;
    for (;;) {
      const lineLeft = left(lines.length === 0 ? firstIndent : indentStart);
      // At least a character fits, however narrow the indents leave it.
      const available = Math.max(1, right - lineLeft);
      let x = 0;
      let breakAfter = -1;
      let i = from;
      let forced: string | null = null;
      for (; i < n; i++) {
        const char = text[i];
        if (char === LINE_BREAK || char === PAGE_BREAK) {
          forced = char;
          i++;
          break;
        }
        const width = char === '\t' ? tabWidth(lineLeft + x) : widths[i];
        if (char !== ' ' && x + width > available && i > from) {
          if (breakAfter > from) i = breakAfter;
          else if (isLowSurrogate(text.charCodeAt(i)) && i - 1 > from) i--;
          break;
        }
        x += width;
        if (char === ' ' || char === '\t' || char === '-') breakAfter = i + 1;
      }
      const last = i >= n && forced === null;
      const to = last ? n + 1 : i;
      lines.push(
        this.#line(text, styles, faces, widths, paragraph, {
          from,
          to,
          left: lineLeft,
          available,
          wrapped: !last && forced === null,
          pageBreak: forced === PAGE_BREAK,
          tabWidth,
        }),
      );
      if (last) break;
      from = to;
    }

    let marker: Marker | null = null;
    if (markerText !== null) {
      const style = styles[n];
      const face = fontFace(style);
      marker = {
        text: paragraph.list === 'check' ? null : markerText,
        checked: paragraph.checked,
        x: left(paragraph.indentFirstLine),
        face,
        color: style.color,
      };
    }
    return { lines, marker };
  }

  #line(
    text: string,
    styles: ResolvedTextStyle[],
    faces: FontFace[],
    widths: Float64Array,
    paragraph: ResolvedParagraphStyle,
    line: {
      from: number;
      to: number;
      left: number;
      available: number;
      wrapped: boolean;
      pageBreak: boolean;
      tabWidth: (x: number) => number;
    },
  ): LineShape {
    const { from, to, left, available } = line;
    const n = text.length;
    const visibleEnd = Math.min(to, n);
    // What the text takes, without spaces at the end (they hang past the margin).
    let used = visibleEnd;
    while (used > from && /[ \v\f]/.test(text[used - 1])) used--;
    const advances = new Float64Array(to - from);
    let width = 0;
    for (let i = from; i < to; i++) {
      const advance = text[i] === '\t' ? line.tabWidth(left + width) : widths[i];
      advances[i - from] = advance;
      if (i < used) width += advance;
    }
    const spaces: number[] = [];
    let offset = 0;
    if (paragraph.align === 'center') offset = (available - width) / 2;
    else if (paragraph.align === 'right') offset = available - width;
    else if (paragraph.align === 'justify' && line.wrapped) {
      for (let i = from; i < used; i++) if (text[i] === ' ') spaces.push(i);
    }
    const extra = spaces.length > 0 ? (available - width) / spaces.length : 0;
    const xs = new Float64Array(to - from + 1);
    xs[0] = left + Math.max(0, offset);
    for (let i = from; i < to; i++) {
      const stretch = extra && text[i] === ' ' && i < used ? extra : 0;
      xs[i - from + 1] = xs[i - from] + advances[i - from] + stretch;
    }

    let ascent = 0;
    let descent = 0;
    for (let i = from; i < visibleEnd; i++) {
      if (text[i] === LINE_BREAK || text[i] === PAGE_BREAK) continue;
      ascent = Math.max(ascent, faces[i].ascent - faces[i].shift);
      descent = Math.max(descent, faces[i].descent + faces[i].shift);
    }
    if (ascent === 0 && descent === 0) {
      // Nothing on the line: as tall as the paragraph mark's font.
      ascent = faces[Math.min(to, n)].ascent;
      descent = faces[Math.min(to, n)].descent;
    }
    const natural = ascent + descent;
    const height = natural * paragraph.lineSpacing;

    // Runs of one style, split at tabs and breaks (not drawn), and at spaces when justified.
    const fragments: Fragment[] = [];
    let runStart = from;
    const flush = (runEnd: number) => {
      if (runEnd > runStart) {
        fragments.push({
          from: runStart,
          to: runEnd,
          text: text.slice(runStart, runEnd),
          x: xs[runStart - from],
          width: xs[runEnd - from] - xs[runStart - from],
          style: styles[runStart],
          face: faces[runStart],
        });
      }
    };
    for (let i = from; i < visibleEnd; i++) {
      const char = text[i];
      const skip = char === '\t' || char === LINE_BREAK || char === PAGE_BREAK;
      const split = extra > 0 && (char === ' ' || text[i - 1] === ' ');
      if (skip || split || styles[i] !== styles[runStart]) {
        flush(i);
        runStart = skip ? i + 1 : i;
      }
    }
    flush(visibleEnd);

    return {
      from,
      to,
      xs,
      height,
      baseline: height - descent,
      ascent,
      descent,
      fragments,
      wrapped: line.wrapped,
      pageBreak: line.pageBreak,
    };
  }
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

/** 1 → a, 26 → z, 27 → aa. */
function alphabetic(n: number): string {
  let result = '';
  for (let k = n; k > 0; k = Math.floor((k - 1) / 26)) {
    result = String.fromCharCode(97 + ((k - 1) % 26)) + result;
  }
  return result;
}

function roman(n: number): string {
  const numerals: [number, string][] = [
    [1000, 'm'],
    [900, 'cm'],
    [500, 'd'],
    [400, 'cd'],
    [100, 'c'],
    [90, 'xc'],
    [50, 'l'],
    [40, 'xl'],
    [10, 'x'],
    [9, 'ix'],
    [5, 'v'],
    [4, 'iv'],
    [1, 'i'],
  ];
  let result = '';
  let rest = n;
  for (const [value, numeral] of numerals) {
    while (rest >= value) {
      result += numeral;
      rest -= value;
    }
  }
  return result;
}
