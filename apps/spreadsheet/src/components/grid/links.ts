import { addressRange, formatAddress, parseAddress } from './address.ts';
import type { Address } from './address.ts';
import type { SheetModel } from './model.ts';
import type { CellRange } from './selection.ts';
import type { Workbook } from './workbook.ts';

/** Part of a cell's text that links somewhere: its characters `start` to `end` (exclusive). */
export interface LinkRun {
  start: number;
  end: number;
  link: string;
}

/**
 * Links on parts of a cell's text (Sheets' text runs with links), kept with the text they were
 * made for: they apply only while the cell holds that text, so changing it any other way than by
 * editing it (pasting over it, find and replace, filling) leaves no stray links.
 */
export interface TextLinks {
  text: string;
  runs: LinkRun[];
}

/** Blue of linked text (as in Sheets), unless it's given a colour of its own. */
export const LINK_COLOR = '#1155cc';

/** Schemes a link may have, as Sheets allows; others (such as `javascript:`) aren't links. */
const SCHEMES = /^(https?|ftp|feed|gopher|mailto|mms|news|nntp|rtsp|tel|telnet|aim|callto|ichat):/i;

/** A domain name: labels of letters, digits and hyphens, ending in letters. */
const DOMAIN = /^([a-z\d]([a-z\d-]*[a-z\d])?\.)+[a-z]{2,}$/i;

/**
 * What typed text links to, as Sheets reads it: a place in this spreadsheet (`#gid=…`), an address
 * with a scheme Sheets allows, or a web address given `http://` (when its host is a domain or an IP
 * address). Null for anything else, such as plain words or a `javascript:` link.
 */
export function linkTarget(text: string): string | null {
  const link = text.trim();
  if (!link) return null;
  if (link.startsWith('#')) return link;
  if (SCHEMES.test(link)) return link;
  const url = `http://${link}`;
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    return null;
  }
  const ip = /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host === 'localhost';
  // Escapes already in the address (%20) are kept as they are.
  return DOMAIN.test(host) || ip ? encodeURI(url).replace(/%25([\da-f]{2})/gi, '%$1') : null;
}

/**
 * Top-level domains a bare address (`example.com`, no `http://` or `www.`) must end in to be
 * linked as it's typed, so that `file.txt` or `Mr.Smith` stay text.
 */
const TOP_LEVEL_DOMAINS = new Set(
  (
    'com org net edu gov mil int info biz name pro io co ai app dev me tv cc ly gl gg so to fm ' +
    'xyz online site tech store shop blog cloud page link news live media design ' +
    'us uk ca au nz ie in de fr es it nl be ch at se no dk fi is pl cz sk hu ro bg gr pt ' +
    'ru ua tr il ae sa eg za ng ke br mx ar cl pe jp kr cn hk tw sg my id ph th vn pk bd'
  ).split(' '),
);

/**
 * Web addresses, email addresses (`mailto:`) and bare domains, wherever they are in text. Matches
 * at the same place are tried in this order.
 */
const ADDRESS = new RegExp(
  [
    String.raw`\b(?:https?|ftp)://[^\s<>"]+`,
    String.raw`\bmailto:[^\s<>"]+`,
    String.raw`(?<![\w.+-])[\w.+-]+@(?:[a-z\d](?:[a-z\d-]*[a-z\d])?\.)+[a-z]{2,}\b`,
    String.raw`(?<![\w@.-])(?:[a-z\d](?:[a-z\d-]*[a-z\d])?\.)+[a-z]{2,}(?::\d{1,5})?(?:[/?#][^\s<>"]*)?`,
  ].join('|'),
  'gi',
);

/**
 * The addresses in text that become links as it's typed or pasted, as Sheets links them: web
 * addresses (`https://…`, `www.…` and bare domains such as `example.com`, which get `http://`) and
 * email addresses (which get `mailto:`). Punctuation ending a sentence isn't part of an address.
 */
export function findLinks(text: string): LinkRun[] {
  const runs: LinkRun[] = [];
  for (const match of text.matchAll(ADDRESS)) {
    const found = trimAddress(match[0]);
    const start = match.index;
    const link = addressLink(found);
    if (link) runs.push({ start, end: start + found.length, link });
  }
  return runs;
}

/** An address's link, or null for a bare domain whose ending isn't a known top-level domain. */
function addressLink(address: string): string | null {
  if (/^(?:https?|ftp):\/\/|^mailto:/i.test(address)) return address;
  if (address.includes('@')) return `mailto:${address}`;
  const host = /^[^:/?#]+/.exec(address)?.[0].toLowerCase() ?? '';
  const ending = host.slice(host.lastIndexOf('.') + 1);
  if (!host.startsWith('www.') && !TOP_LEVEL_DOMAINS.has(ending)) return null;
  return linkTarget(address);
}

/** An address without the punctuation after it (and a closing bracket it didn't open). */
function trimAddress(address: string): string {
  let text = address;
  for (;;) {
    const last = text[text.length - 1];
    if (/[.,;:!?'"]/.test(last)) text = text.slice(0, -1);
    else if (last === ')' && count(text, ')') > count(text, '(')) text = text.slice(0, -1);
    else return text;
  }
}

function count(text: string, char: string): number {
  return text.split(char).length - 1;
}

/** The link covering all of `text`, if its runs are one such link. */
export function wholeLink(text: string, runs: readonly LinkRun[]): string | null {
  const [run] = runs;
  return runs.length === 1 && run.start === 0 && run.end >= text.length ? run.link : null;
}

/** Runs with `run` added over them (what it covers no longer links elsewhere), in order. */
export function withRun(runs: readonly LinkRun[], run: LinkRun): LinkRun[] {
  return [...withoutSpan(runs, run.start, run.end), run].sort((a, b) => a.start - b.start);
}

/** Runs with characters `start` to `end` no longer linked (a run across them is split). */
export function withoutSpan(runs: readonly LinkRun[], start: number, end: number): LinkRun[] {
  return runs.flatMap((run) => {
    if (run.end <= start || run.start >= end) return [run];
    const parts: LinkRun[] = [];
    if (run.start < start) parts.push({ ...run, end: start });
    if (run.end > end) parts.push({ ...run, start: end });
    return parts;
  });
}

/**
 * Runs moved along with an edit from `before` to `after` (worked out from what the two texts share
 * at their start and end). Text typed inside a link becomes part of it; text typed at either end
 * of one doesn't; a link whose text is all replaced goes.
 */
export function remapRuns(runs: readonly LinkRun[], before: string, after: string): LinkRun[] {
  if (before === after || runs.length === 0) return [...runs];
  const shortest = Math.min(before.length, after.length);
  let prefix = 0;
  while (prefix < shortest && before[prefix] === after[prefix]) prefix++;
  let suffix = 0;
  while (
    suffix < shortest - prefix &&
    before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
  ) {
    suffix++;
  }
  const removedEnd = before.length - suffix;
  const insertedEnd = after.length - suffix;
  const delta = after.length - before.length;
  return runs.flatMap(({ start, end, link }) => {
    let moved: [number, number];
    if (end <= prefix) moved = [start, end];
    else if (start >= removedEnd) moved = [start + delta, end + delta];
    else if (start < prefix) moved = [start, end > removedEnd ? end + delta : prefix];
    else moved = [insertedEnd, end > removedEnd ? end + delta : insertedEnd];
    return moved[1] > moved[0] ? [{ start: moved[0], end: moved[1], link }] : [];
  });
}

/** Runs plus the addresses in `text` that aren't linked yet (see findLinks). */
export function withFoundLinks(text: string, runs: readonly LinkRun[]): LinkRun[] {
  const found = findLinks(text).filter(
    (link) => !runs.some((run) => run.start < link.end && run.end > link.start),
  );
  return [...runs, ...found].sort((a, b) => a.start - b.start);
}

/**
 * A place in a workbook written as Excel writes one (`#'Sheet 1'!A1:B2`, `#Sheet1!A1`), as links
 * in .xlsx files and HYPERLINK formulas made in Excel go to: the sheet's name and the cells, if
 * given. Null for anything else (such as Sheets' own `#gid=…`).
 */
export function sheetLocation(link: string): { sheet: string; address: Address | null } | null {
  if (!link.startsWith('#') || link.startsWith('#gid=')) return null;
  const location = link.slice(1);
  const address = parseAddress(location);
  if (address?.sheet) return { sheet: address.sheet, address };
  // Just a sheet: `#'Sheet 1'` or `#Sheet1`.
  const name = /^'((?:[^']|'')+)'$/.exec(location)?.[1].replace(/''/g, "'") ?? location;
  return name && !name.includes('!') ? { sheet: name, address: null } : null;
}

/** A link to a range of a sheet in this spreadsheet, as Sheets writes one. */
export function rangeLink(sheet: SheetModel, range: CellRange): string {
  return `#gid=${sheet.gid}&range=${formatAddress(range, sheet.rowCount, sheet.columnCount)}`;
}

/** A place in a workbook a link goes to, and how its card names it. */
export interface LinkPlace {
  sheet: SheetModel;
  range: CellRange | null;
  label: string;
}

/**
 * The place in the workbook a link goes to, if it's one: `#gid=…` (and `&range=…`), as Sheets
 * writes them, or a sheet by name, as Excel does (see sheetLocation).
 */
export function linkPlace(workbook: Workbook, link: string): LinkPlace | null {
  if (!link.startsWith('#')) return null;
  const location = sheetLocation(link);
  if (location) {
    const sheet = workbook.sheetByName(location.sheet);
    if (!sheet) return null;
    const range = location.address
      ? addressRange(location.address, sheet.rowCount, sheet.columnCount)
      : null;
    return {
      sheet,
      range,
      label: range
        ? `${sheet.name}!${formatAddress(range, sheet.rowCount, sheet.columnCount)}`
        : sheet.name,
    };
  }
  const params = new URLSearchParams(link.slice(1));
  const gid = params.get('gid');
  const sheet = gid !== null && /^\d+$/.test(gid) ? workbook.sheetByGid(Number(gid)) : undefined;
  if (!sheet) return null;
  const address = params.get('range');
  const parsed = address ? parseAddress(address) : null;
  const range = parsed ? addressRange(parsed, sheet.rowCount, sheet.columnCount) : null;
  return { sheet, range, label: range ? `${sheet.name}!${address}` : sheet.name };
}

/**
 * A link to a sheet by name (Excel's, from an imported file) as a link to it by gid, which still
 * goes there once it's renamed; `sheet` finds the sheet a name now is. Other links stay as they are.
 */
export function gidLink(link: string, sheet: (name: string) => SheetModel | undefined): string {
  const location = sheetLocation(link);
  const target = location && sheet(location.sheet);
  if (!location || !target) return link;
  return location.address
    ? rangeLink(target, addressRange(location.address, target.rowCount, target.columnCount))
    : `#gid=${target.gid}`;
}
