import { linkTarget } from './links.ts';
import type { LinkRun } from './links.ts';

/**
 * Tab-separated text, as Sheets and Excel put on the clipboard. Values containing a tab, line
 * break or quote are quoted, with quotes doubled.
 */
export function toTsv(rows: string[][], newline = '\n'): string {
  return rows
    .map((row) =>
      row
        .map((text) => (/[\t\n\r"]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text))
        .join('\t'),
    )
    .join(newline);
}

/** Cells as an HTML table, their linked parts (by row and column) as links. */
export function toHtml(rows: string[][], links: (readonly LinkRun[] | undefined)[][] = []): string {
  const body = rows
    .map(
      (row, r) =>
        `<tr>${row.map((text, c) => `<td>${linkedHtml(text, links[r]?.[c] ?? [])}</td>`).join('')}</tr>`,
    )
    .join('');
  return `<table><tbody>${body}</tbody></table>`;
}

/** Text as HTML, its linked parts as links. */
function linkedHtml(text: string, links: readonly LinkRun[]): string {
  let html = '';
  let at = 0;
  for (const { start, end, link } of links) {
    html += escapeHtml(text.slice(at, start));
    html += `<a href="${escapeHtml(link)}">${escapeHtml(text.slice(start, end))}</a>`;
    at = end;
  }
  return html + escapeHtml(text.slice(at));
}

/** Parses tab-separated text; quoted fields may contain tabs, line breaks and doubled quotes. */
export function parseTsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let atFieldStart = true;

  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char !== '"') field += char;
      else if (text[i + 1] === '"') {
        field += '"';
        i++;
      } else quoted = false;
      continue;
    }
    if (char === '"' && atFieldStart) {
      quoted = true;
      atFieldStart = false;
    } else if (char === '\t') {
      row.push(field);
      field = '';
      atFieldStart = true;
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      atFieldStart = true;
    } else {
      field += char;
      atFieldStart = false;
    }
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

/** Cell text of the first `<table>` in clipboard HTML, or `null` if there is none. */
export function parseHtmlTable(html: string): string[][] | null {
  const table = new DOMParser().parseFromString(html, 'text/html').querySelector('table');
  if (!table) return null;
  return [...table.rows].map((tr) => [...tr.cells].map((cell) => cell.textContent ?? ''));
}

/** A link in clipboard HTML: its text (as shown, spaces collapsed) and where it goes. */
export interface HtmlLink {
  text: string;
  link: string;
}

/** The links in clipboard HTML, in order (only those whose address is a link, see linkTarget). */
export function htmlLinks(html: string): HtmlLink[] {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  return [...doc.querySelectorAll('a[href]')].flatMap((anchor) => {
    const text = (anchor.textContent ?? '').replace(/\s+/g, ' ').trim();
    const link = linkTarget(anchor.getAttribute('href') ?? '');
    return text && link ? [{ text, link }] : [];
  });
}

/**
 * Where links copied with some text go in the cells pasted from it: each link on the first place
 * its text is found after the one before it, reading the cells row by row (as HTML lists them).
 * Links whose text isn't found are left out.
 */
export function matchLinks(rows: string[][], links: readonly HtmlLink[]): LinkRun[][][] {
  const result = rows.map((row) => row.map((): LinkRun[] => []));
  let at = { row: 0, col: 0, index: 0 };
  for (const { text, link } of links) {
    search: for (let row = at.row; row < rows.length; row++) {
      for (let col = row === at.row ? at.col : 0; col < rows[row].length; col++) {
        const from = row === at.row && col === at.col ? at.index : 0;
        const index = rows[row][col].indexOf(text, from);
        if (index === -1) continue;
        result[row][col].push({ start: index, end: index + text.length, link });
        at = { row, col, index: index + text.length };
        break search;
      }
    }
  }
  return result;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
