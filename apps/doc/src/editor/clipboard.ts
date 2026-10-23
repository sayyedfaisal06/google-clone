import { DocModel } from './model.ts';
import { LINE_BREAK, PAGE_BREAK, PARAGRAPH_END, SECTION_START } from './mutations.ts';
import type { Mutation } from './mutations.ts';
import { PARAGRAPH_KEYS, resolveParagraph, TEXT_KEYS, toStyleMap } from './styles.ts';
import type { ListType, NamedStyle, ParagraphStyle, StyleMap, TextStyle } from './styles.ts';

/**
 * The clipboard, as Docs fills it (docs/GOOGLE_DOCS_EDITOR_INTERNALS.md §5.4): plain text, and
 * HTML for other apps wrapped in a `<b id="docs-internal-guid-…">` that also carries the slice
 * itself (the mutations that insert it, from index 0), so pasting it back loses nothing.
 */

const SLICE_ATTRIBUTE = 'data-doc-slice';
const HEADING_TAGS: Partial<Record<NamedStyle, string>> = {
  h1: 'h1',
  h2: 'h2',
  h3: 'h3',
  h4: 'h4',
  h5: 'h5',
  h6: 'h6',
};

/** A slice's text for other apps: breaks become new lines. */
export function sliceText(slice: readonly Mutation[]): string {
  const insert = slice[0];
  return insert?.ty === 'is' ? insert.s.replace(/[\v\f]/g, '\n') : '';
}

/** A slice as HTML (paragraphs, headings, lists and formatted spans), carrying the slice. */
export function sliceHtml(slice: readonly Mutation[]): string {
  const model = new DocModel();
  for (const op of slice) model.apply(shift(op, 1));
  const text = model.text;
  let html = '';
  let openList: string | null = null;
  for (let start = 1; start < text.length;) {
    const end = text.indexOf(PARAGRAPH_END, start);
    const paragraph = resolveParagraph(model.paragraphStyleAt(end));
    const listTag = paragraph.list ? (paragraph.list === 'number' ? 'ol' : 'ul') : null;
    if (openList !== listTag) {
      if (openList) html += `</${openList}>`;
      if (listTag) html += `<${listTag}>`;
      openList = listTag;
    }
    const tag = listTag ? 'li' : (HEADING_TAGS[paragraph.namedStyle] ?? 'p');
    const css = [
      paragraph.align !== 'left' ? `text-align:${paragraph.align}` : '',
      paragraph.listLevel ? `margin-left:${paragraph.listLevel * 36}pt` : '',
    ].filter(Boolean);
    html += `<${tag}${css.length ? ` style="${css.join(';')}"` : ''}>`;
    let runStart = start;
    for (let i = start; i <= end; i++) {
      if (i < end && model.textStyleAt(i) === model.textStyleAt(runStart)) continue;
      if (i > runStart) html += span(text.slice(runStart, i), model.textStyleAt(runStart));
      runStart = i;
    }
    if (start === end) html += '<br>';
    html += `</${tag}>`;
    start = end + 1;
  }
  if (openList) html += `</${openList}>`;
  const id = `docs-internal-guid-${crypto.randomUUID()}`;
  const data = escapeHtml(JSON.stringify(slice));
  return `<meta charset="utf-8"><b style="font-weight:normal;" id="${id}" ${SLICE_ATTRIBUTE}="${data}">${html}</b>`;
}

function span(text: string, style: TextStyle): string {
  const css = [
    style.bold ? 'font-weight:700' : '',
    style.italic ? 'font-style:italic' : '',
    style.underline || style.strikethrough
      ? `text-decoration:${[style.underline && 'underline', style.strikethrough && 'line-through'].filter(Boolean).join(' ')}`
      : '',
    style.fontSize ? `font-size:${style.fontSize}pt` : '',
    style.fontFamily ? `font-family:${style.fontFamily}` : '',
    style.color ? `color:${style.color}` : '',
    style.background ? `background-color:${style.background}` : '',
    style.verticalAlign
      ? `vertical-align:${style.verticalAlign === 'superscript' ? 'super' : 'sub'}`
      : '',
    'white-space:pre-wrap',
  ].filter(Boolean);
  const content = escapeHtml(text).replace(/[\v\f]/g, '<br>');
  return `<span style="${css.join(';')}">${content}</span>`;
}

function escapeHtml(text: string): string {
  return text.replace(
    /[&<>"]/g,
    (char) => `&${{ '&': 'amp', '<': 'lt', '>': 'gt', '"': 'quot' }[char]};`,
  );
}

function shift(op: Mutation, by: number): Mutation {
  if (op.ty === 'is') return { ...op, ibi: op.ibi + by };
  if (op.ty === 'ds') return { ...op, si: op.si + by, ei: op.ei + by };
  return { ...op, si: op.si + by, ei: op.ei + by };
}

/**
 * The slice to paste from HTML on the clipboard: the one this app put there, or one read from
 * another app's HTML (paragraphs, headings, lists, bold, italic, underline, strikethrough,
 * superscript and subscript). Null if there's nothing in it.
 */
export function sliceFromHtml(html: string): Mutation[] | null {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const carried = doc.querySelector(`[${SLICE_ATTRIBUTE}]`)?.getAttribute(SLICE_ATTRIBUTE);
  if (carried) {
    try {
      const slice = validSlice(JSON.parse(carried));
      if (slice) return slice;
    } catch {
      // Not a slice after all: read the HTML.
    }
  }
  return readHtml(doc.body);
}

/** A slice from the clipboard, if it is one (inserted text first, then styles inside it). */
function validSlice(value: unknown): Mutation[] | null {
  if (!Array.isArray(value)) return null;
  const [insert, ...styles] = value as Record<string, unknown>[];
  if (insert?.ty !== 'is' || insert.ibi !== 0 || typeof insert.s !== 'string') return null;
  const s = insert.s.replaceAll(SECTION_START, '');
  if (!s || s.length !== insert.s.length) return null;
  const slice: Mutation[] = [{ ty: 'is', ibi: 0, s }];
  for (const op of styles) {
    const keys: readonly string[] =
      op.st === 'text' ? TEXT_KEYS : op.st === 'paragraph' ? PARAGRAPH_KEYS : [];
    const { si, ei, sm } = op;
    if (
      op.ty !== 'as' ||
      keys.length === 0 ||
      !Number.isInteger(si) ||
      !Number.isInteger(ei) ||
      (si as number) < 0 ||
      (si as number) > (ei as number) ||
      (ei as number) >= s.length ||
      typeof sm !== 'object' ||
      sm === null
    ) {
      continue;
    }
    const map: StyleMap = {};
    for (const [key, entry] of Object.entries(sm)) {
      if (keys.includes(key) && ['string', 'number', 'boolean'].includes(typeof entry)) {
        map[key] = entry as string | number | boolean;
      }
    }
    slice.push({
      ty: 'as',
      st: op.st as 'text' | 'paragraph',
      si: si as number,
      ei: ei as number,
      sm: map,
    });
  }
  return slice;
}

interface ReadParagraph {
  text: string;
  /** Formatting runs: from an offset on, until the next. */
  runs: { at: number; style: TextStyle }[];
  style: ParagraphStyle;
}

const BLOCKS = new Set([
  'P',
  'DIV',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'LI',
  'BLOCKQUOTE',
  'PRE',
  'TR',
  'SECTION',
  'ARTICLE',
  'HEADER',
  'FOOTER',
]);

function readHtml(body: HTMLElement): Mutation[] | null {
  const paragraphs: ReadParagraph[] = [];
  let current: ReadParagraph | null = null;
  const open = (style: ParagraphStyle) => {
    current = { text: '', runs: [], style };
    paragraphs.push(current);
    return current;
  };
  // Lists get an id each, and their items a level by how deep the list is.
  const lists = new Map<Element, { id: string; type: ListType; level: number }>();

  const walk = (node: Node, text: TextStyle, paragraph: ParagraphStyle, pre: boolean) => {
    if (node.nodeType === Node.TEXT_NODE) {
      let value = node.textContent ?? '';
      if (!pre) value = value.replace(/\s+/g, ' ');
      if (!value || (!pre && value === ' ' && !current?.text)) return;
      const target: ReadParagraph = current ?? open(paragraph);
      target.runs.push({ at: target.text.length, style: text });
      target.text += value;
      return;
    }
    if (!(node instanceof HTMLElement)) return;
    const tag = node.tagName;
    if (tag === 'STYLE' || tag === 'SCRIPT' || tag === 'META' || tag === 'TITLE') return;
    if (tag === 'BR') {
      (current ?? open(paragraph)).text += LINE_BREAK;
      return;
    }
    const style = { ...text, ...inlineStyle(node) };
    let block = paragraph;
    if (tag === 'UL' || tag === 'OL') {
      const parent = node.parentElement?.closest('ul, ol');
      const level = parent ? Math.min(8, (lists.get(parent)?.level ?? -1) + 1) : 0;
      lists.set(node, {
        id: `kix.${crypto.randomUUID().slice(0, 12)}`,
        type: tag === 'OL' ? 'number' : 'bullet',
        level,
      });
    }
    if (BLOCKS.has(tag)) {
      block = { ...paragraph };
      const heading = /^H([1-6])$/.exec(tag);
      if (heading) block.namedStyle = `h${heading[1]}` as NamedStyle;
      const align = node.style.textAlign;
      if (align === 'center' || align === 'right' || align === 'justify') block.align = align;
      if (tag === 'LI') {
        const list = lists.get(node.closest('ul, ol') as Element);
        if (list)
          Object.assign(block, {
            list: list.type,
            listId: list.id,
            listLevel: list.level || undefined,
          });
      }
      current = null;
    }
    for (const child of node.childNodes) walk(child, style, block, pre || tag === 'PRE');
    if (BLOCKS.has(tag)) current = null;
  };
  walk(body, {}, {}, false);

  const kept = paragraphs.filter((p, i) => p.text.trim() || i < paragraphs.length - 1);
  if (kept.length === 0) return null;
  let text = '';
  const styles: Mutation[] = [];
  kept.forEach((paragraph, i) => {
    const start = text.length;
    text += paragraph.text;
    paragraph.runs.forEach((run, r) => {
      const end = start + (paragraph.runs[r + 1]?.at ?? paragraph.text.length) - 1;
      const sm = toStyleMap(run.style);
      if (Object.keys(sm).length > 0 && start + run.at <= end) {
        styles.push({ ty: 'as', st: 'text', si: start + run.at, ei: end, sm });
      }
    });
    // Every paragraph but the last ends with a mark of its own (the last joins the one pasted into).
    if (i < kept.length - 1) {
      text += PARAGRAPH_END;
      const sm = toStyleMap(paragraph.style);
      if (Object.keys(sm).length > 0) {
        styles.push({ ty: 'as', st: 'paragraph', si: text.length - 1, ei: text.length - 1, sm });
      }
    }
  });
  if (!text) return null;
  return [{ ty: 'is', ibi: 0, s: text.replace(PAGE_BREAK, '') }, ...styles];
}

/** The formatting an element gives its text (its tag, and its inline style). */
function inlineStyle(element: HTMLElement): TextStyle {
  const style: TextStyle = {};
  const tag = element.tagName;
  if (tag === 'B' || tag === 'STRONG') style.bold = true;
  if (tag === 'I' || tag === 'EM') style.italic = true;
  if (tag === 'U' || tag === 'INS') style.underline = true;
  if (tag === 'S' || tag === 'STRIKE' || tag === 'DEL') style.strikethrough = true;
  if (tag === 'SUP') style.verticalAlign = 'superscript';
  if (tag === 'SUB') style.verticalAlign = 'subscript';
  const css = element.style;
  const weight = css.fontWeight;
  if (weight === 'bold' || Number(weight) >= 600) style.bold = true;
  else if (weight === 'normal' || (weight && Number(weight) < 600)) delete style.bold;
  if (css.fontStyle === 'italic') style.italic = true;
  const decoration = `${css.textDecoration} ${css.textDecorationLine}`;
  if (decoration.includes('underline')) style.underline = true;
  if (decoration.includes('line-through')) style.strikethrough = true;
  if (css.verticalAlign === 'super') style.verticalAlign = 'superscript';
  if (css.verticalAlign === 'sub') style.verticalAlign = 'subscript';
  return style;
}
