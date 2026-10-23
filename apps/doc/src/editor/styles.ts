/**
 * Formatting, as Docs models it (docs/GOOGLE_DOCS_EDITOR_INTERNALS.md §7.2–7.3): a `text` style on
 * every character, a `paragraph` style on every paragraph mark (`\n`) and a `document` style (page
 * margins) on the section start. A key that isn't set inherits: from the paragraph's named style
 * (Normal text, Heading 1, …), then the defaults.
 */

/** Character formatting (Docs' `ts_*` keys). Sizes are in points. */
export interface TextStyle {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strikethrough?: boolean;
  fontSize?: number;
  fontFamily?: string;
  /** Text colour. */
  color?: string;
  /** Highlight colour. */
  background?: string;
  verticalAlign?: 'superscript' | 'subscript';
}

export type NamedStyle = 'normal' | 'title' | 'subtitle' | 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6';
export type Alignment = 'left' | 'center' | 'right' | 'justify';
export type ListType = 'bullet' | 'number' | 'check';

/** Paragraph formatting (Docs' `ps_*` and `ls_*` keys). Lengths are in points. */
export interface ParagraphStyle {
  namedStyle?: NamedStyle;
  align?: Alignment;
  /** A multiple of the font's line height. */
  lineSpacing?: number;
  spaceBefore?: number;
  spaceAfter?: number;
  /** Where lines start, from the left margin (a list's level sets it, unless this does). */
  indentStart?: number;
  /** Where the first line starts, or a list item's bullet (else as its level or other lines). */
  indentFirstLine?: number;
  /** Where lines end, from the right margin. */
  indentEnd?: number;
  list?: ListType;
  /** 0 to 8. */
  listLevel?: number;
  /** Paragraphs of the same list count on from each other. */
  listId?: string;
  /** A checklist item that is ticked. */
  checked?: boolean;
}

/** The page's margins (Docs' `ds_m*` keys), in points. */
export interface DocumentStyle {
  marginTop?: number;
  marginBottom?: number;
  marginLeft?: number;
  marginRight?: number;
}

export type StyleType = 'text' | 'paragraph' | 'document';
export type StyleValue = string | number | boolean;
/** The keys an `as` mutation sets: a value, or null to go back to inheriting. */
export type StyleMap = Record<string, StyleValue | null>;

export const TEXT_KEYS = [
  'bold',
  'italic',
  'underline',
  'strikethrough',
  'fontSize',
  'fontFamily',
  'color',
  'background',
  'verticalAlign',
] as const satisfies readonly (keyof TextStyle)[];

export const PARAGRAPH_KEYS = [
  'namedStyle',
  'align',
  'lineSpacing',
  'spaceBefore',
  'spaceAfter',
  'indentStart',
  'indentFirstLine',
  'indentEnd',
  'list',
  'listLevel',
  'listId',
  'checked',
] as const satisfies readonly (keyof ParagraphStyle)[];

export const DOCUMENT_KEYS = [
  'marginTop',
  'marginBottom',
  'marginLeft',
  'marginRight',
] as const satisfies readonly (keyof DocumentStyle)[];

export const DEFAULT_FONT = 'Arial';
export const DEFAULT_LINE_SPACING = 1.15;
/** Docs' default page margins: an inch all round. */
export const DEFAULT_MARGIN = 72;
/** A list's levels are indented by this much each, and its bullet hangs this far before the text. */
export const LIST_INDENT = 36;
export const LIST_HANG = 18;

/** Fonts in the toolbar's menu (those every computer has, and Roboto, which the page loads). */
export const FONT_FAMILIES = [
  'Arial',
  'Comic Sans MS',
  'Courier New',
  'Georgia',
  'Impact',
  'Roboto',
  'Times New Roman',
  'Trebuchet MS',
  'Verdana',
];

/** The font sizes in the toolbar's menu, as Docs lists them. */
export const FONT_SIZES = [8, 9, 10, 11, 12, 14, 18, 24, 30, 36, 48, 60, 72, 96];

interface NamedStyleDefinition {
  label: string;
  text: TextStyle;
  spaceBefore: number;
  spaceAfter: number;
}

/** Docs' default paragraph styles (Format > Paragraph styles). */
export const NAMED_STYLES: Record<NamedStyle, NamedStyleDefinition> = {
  normal: { label: 'Normal text', text: {}, spaceBefore: 0, spaceAfter: 0 },
  title: { label: 'Title', text: { fontSize: 26 }, spaceBefore: 0, spaceAfter: 3 },
  subtitle: {
    label: 'Subtitle',
    text: { fontSize: 15, color: '#666666' },
    spaceBefore: 0,
    spaceAfter: 16,
  },
  h1: { label: 'Heading 1', text: { fontSize: 20 }, spaceBefore: 20, spaceAfter: 6 },
  h2: { label: 'Heading 2', text: { fontSize: 16 }, spaceBefore: 18, spaceAfter: 6 },
  h3: {
    label: 'Heading 3',
    text: { fontSize: 14, color: '#434343' },
    spaceBefore: 16,
    spaceAfter: 4,
  },
  h4: {
    label: 'Heading 4',
    text: { fontSize: 12, color: '#666666' },
    spaceBefore: 14,
    spaceAfter: 4,
  },
  h5: {
    label: 'Heading 5',
    text: { fontSize: 11, color: '#666666' },
    spaceBefore: 12,
    spaceAfter: 4,
  },
  h6: {
    label: 'Heading 6',
    text: { fontSize: 11, color: '#666666', italic: true },
    spaceBefore: 12,
    spaceAfter: 4,
  },
};

export const NAMED_STYLE_ORDER: NamedStyle[] = [
  'normal',
  'title',
  'subtitle',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
];

/** A text style with every key worked out (what is drawn). */
export interface ResolvedTextStyle {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strikethrough: boolean;
  fontSize: number;
  fontFamily: string;
  color: string;
  background: string | null;
  verticalAlign: 'superscript' | 'subscript' | null;
}

export interface ResolvedParagraphStyle {
  namedStyle: NamedStyle;
  align: Alignment;
  lineSpacing: number;
  spaceBefore: number;
  spaceAfter: number;
  indentStart: number;
  /** Where the first line starts; in a list, where the bullet is (the text starts at indentStart). */
  indentFirstLine: number;
  indentEnd: number;
  list: ListType | null;
  listLevel: number;
  listId: string | null;
  checked: boolean;
}

export function resolveParagraph(style: ParagraphStyle): ResolvedParagraphStyle {
  const namedStyle = style.namedStyle ?? 'normal';
  const named = NAMED_STYLES[namedStyle];
  const listLevel = style.listLevel ?? 0;
  // A list item's indents come from its level unless set, with the bullet hanging before the text.
  const indentStart = style.indentStart ?? (style.list ? (listLevel + 1) * LIST_INDENT : 0);
  return {
    namedStyle,
    align: style.align ?? 'left',
    lineSpacing: style.lineSpacing ?? DEFAULT_LINE_SPACING,
    spaceBefore: style.spaceBefore ?? named.spaceBefore,
    spaceAfter: style.spaceAfter ?? named.spaceAfter,
    indentStart,
    indentFirstLine: style.indentFirstLine ?? (style.list ? indentStart - LIST_HANG : indentStart),
    indentEnd: style.indentEnd ?? 0,
    list: style.list ?? null,
    listLevel,
    listId: style.listId ?? null,
    checked: style.checked ?? false,
  };
}

export interface ResolvedDocumentStyle {
  marginTop: number;
  marginBottom: number;
  marginLeft: number;
  marginRight: number;
}

export function resolveDocument(style: DocumentStyle): ResolvedDocumentStyle {
  return {
    marginTop: style.marginTop ?? DEFAULT_MARGIN,
    marginBottom: style.marginBottom ?? DEFAULT_MARGIN,
    marginLeft: style.marginLeft ?? DEFAULT_MARGIN,
    marginRight: style.marginRight ?? DEFAULT_MARGIN,
  };
}

export function resolveText(style: TextStyle, namedStyle: NamedStyle): ResolvedTextStyle {
  const named = NAMED_STYLES[namedStyle].text;
  return {
    bold: style.bold ?? named.bold ?? false,
    italic: style.italic ?? named.italic ?? false,
    underline: style.underline ?? named.underline ?? false,
    strikethrough: style.strikethrough ?? named.strikethrough ?? false,
    fontSize: style.fontSize ?? named.fontSize ?? 11,
    fontFamily: style.fontFamily ?? named.fontFamily ?? DEFAULT_FONT,
    color: style.color ?? named.color ?? '#000000',
    background: style.background ?? named.background ?? null,
    verticalAlign: style.verticalAlign ?? null,
  };
}

// -------------------------------------------------------------------------------------------------
// Style objects are shared: every character with the same formatting holds the same frozen object,
// so a long document doesn't hold one per character, and layout can compare them by identity.

const interned = new Map<string, Readonly<Record<string, StyleValue>>>();

function intern<T extends object>(style: T): Readonly<T> {
  const entries = Object.entries(style)
    .filter(([, value]) => value !== undefined && value !== null)
    .sort(([a], [b]) => (a < b ? -1 : 1));
  const key = JSON.stringify(entries);
  let shared = interned.get(key);
  if (!shared) {
    shared = Object.freeze(Object.fromEntries(entries) as Record<string, StyleValue>);
    interned.set(key, shared);
  }
  return shared as Readonly<T>;
}

export const EMPTY_TEXT: Readonly<TextStyle> = intern<TextStyle>({});
export const EMPTY_PARAGRAPH: Readonly<ParagraphStyle> = intern<ParagraphStyle>({});
export const EMPTY_DOCUMENT: Readonly<DocumentStyle> = intern<DocumentStyle>({});

/** `style` with `map` applied: keys set to a value take it, keys set to null are removed. */
export function applyStyleMap<T extends object>(style: Readonly<T>, map: StyleMap): Readonly<T> {
  const next: Record<string, unknown> = { ...style };
  for (const [key, value] of Object.entries(map)) {
    if (value === null) delete next[key];
    else next[key] = value;
  }
  return intern(next as T);
}

/** The keys of `style` as a style map (only those set). */
export function toStyleMap(style: object): StyleMap {
  return { ...style } as StyleMap;
}

/** `style`'s values for `keys`, null for those not set (what puts them back). */
export function pick(style: object, keys: Iterable<string>): StyleMap {
  const values = style as Record<string, StyleValue | undefined>;
  const map: StyleMap = {};
  for (const key of keys) map[key] = values[key] ?? null;
  return map;
}

export function sameMap(a: StyleMap, b: StyleMap): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
}
