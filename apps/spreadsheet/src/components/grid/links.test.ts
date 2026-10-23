import { describe, expect, it } from 'vitest';

import { matchLinks, toHtml } from './clipboard.ts';
import { inputEdit, pasteEdit } from './commands.ts';
import {
  findLinks,
  gidLink,
  linkPlace,
  linkTarget,
  remapRuns,
  sheetLocation,
  wholeLink,
  withRun,
} from './links.ts';
import type { LinkRun } from './links.ts';
import { CELL_FONT_SIZE } from './constants.ts';
import { linkAtPoint } from './render.ts';
import type { SheetModel } from './model.ts';
import { cell, range, type } from './testing.ts';
import { Workbook } from './workbook.ts';
import { readXlsx, writeXlsx } from './xlsx.ts';

function sheet() {
  return new Workbook().sheets[0];
}

/** Types into a cell as the grid does when an edit is committed (see inputEdit). */
function enter(s: SheetModel, address: string, text: string, links: LinkRun[] = []) {
  const edit = inputEdit(s, cell(address), text, links);
  if (edit) s.apply(edit);
}

/** The linked parts of a cell's text, as `[text, link]`. */
function linksAt(s: SheetModel, address: string): [string, string][] {
  const { row, col } = cell(address);
  const display = s.getDisplay(row, col);
  return (display?.links ?? []).map((run) => [
    display?.text.slice(run.start, run.end) ?? '',
    run.link,
  ]);
}

describe('linkTarget', () => {
  it('reads addresses as Sheets does', () => {
    expect(linkTarget('example.com')).toBe('http://example.com');
    expect(linkTarget('  www.example.com/a b  ')).toBe('http://www.example.com/a%20b');
    expect(linkTarget('example.com/search?q=a%20b')).toBe('http://example.com/search?q=a%20b');
    expect(linkTarget('https://example.com/x')).toBe('https://example.com/x');
    expect(linkTarget('mailto:someone@example.com')).toBe('mailto:someone@example.com');
    expect(linkTarget('192.168.0.1:8080')).toBe('http://192.168.0.1:8080');
    expect(linkTarget('#gid=0&range=A1')).toBe('#gid=0&range=A1');
  });

  it('refuses what isn’t a link', () => {
    for (const text of ['', 'hello', 'two words.com', 'javascript:alert(1)', 'data:text/html,x']) {
      expect(linkTarget(text), text).toBeNull();
    }
  });
});

describe('findLinks', () => {
  const found = (text: string) =>
    findLinks(text).map((run) => [text.slice(run.start, run.end), run.link]);

  it('finds web and email addresses in text', () => {
    expect(found('See example.com, or https://docs.example.org/a?b=1.')).toEqual([
      ['example.com', 'http://example.com'],
      ['https://docs.example.org/a?b=1', 'https://docs.example.org/a?b=1'],
    ]);
    expect(found('Mail ana.b+x@mail.example.co.uk')).toEqual([
      ['ana.b+x@mail.example.co.uk', 'mailto:ana.b+x@mail.example.co.uk'],
    ]);
    expect(found('(www.example.zz/a)')).toEqual([['www.example.zz/a', 'http://www.example.zz/a']]);
    expect(found('https://en.wikipedia.org/wiki/Link_(film)')).toEqual([
      ['https://en.wikipedia.org/wiki/Link_(film)', 'https://en.wikipedia.org/wiki/Link_(film)'],
    ]);
  });

  it('leaves file names, abbreviations and numbers as text', () => {
    for (const text of ['notes.txt', 'Mr.Smith', 'e.g. this', '3.14', 'v1.2.3', 'javascript:x']) {
      expect(found(text), text).toEqual([]);
    }
  });
});

describe('link runs', () => {
  const run = (start: number, end: number, link = 'L'): LinkRun => ({ start, end, link });

  it('move with the text as it’s edited', () => {
    const runs = [run(4, 11)];
    // Typed inside the link: part of it. At either end: not.
    expect(remapRuns(runs, 'see example', 'see exXample')).toEqual([run(4, 12)]);
    expect(remapRuns(runs, 'see example', 'see example!')).toEqual([run(4, 11)]);
    expect(remapRuns(runs, 'see example', 'go see example')).toEqual([run(7, 14)]);
    // Part of its text replaced: the rest stays linked. All of it: the link goes.
    expect(remapRuns(runs, 'see example', 'see exam')).toEqual([run(4, 8)]);
    expect(remapRuns(runs, 'see example', 'see ')).toEqual([]);
  });

  it('are added over others, and a cell linked as a whole is one link', () => {
    expect(withRun([run(0, 10, 'A')], run(3, 5, 'B'))).toEqual([
      run(0, 3, 'A'),
      run(3, 5, 'B'),
      run(5, 10, 'A'),
    ]);
    expect(wholeLink('example', [run(0, 7)])).toBe('L');
    expect(wholeLink('example', [run(0, 3)])).toBeNull();
  });
});

describe('typing links', () => {
  it('links typed addresses, and keeps the text as typed', () => {
    const s = sheet();
    enter(s, 'A1', 'example.com');
    expect(s.getValue(0, 0)).toBe('example.com');
    expect(linksAt(s, 'A1')).toEqual([['example.com', 'http://example.com']]);
    enter(s, 'A2', 'Write to me@example.com today');
    expect(linksAt(s, 'A2')).toEqual([['me@example.com', 'mailto:me@example.com']]);
    enter(s, 'A3', 'javascript:alert(1)');
    expect(linksAt(s, 'A3')).toEqual([]);
  });

  it('keeps links made while editing, and drops them when the text changes another way', () => {
    const s = sheet();
    enter(s, 'A1', 'Read the docs', [{ start: 9, end: 13, link: 'https://docs.example.com' }]);
    expect(linksAt(s, 'A1')).toEqual([['docs', 'https://docs.example.com']]);
    type(s, 'A1', 'Something else');
    expect(linksAt(s, 'A1')).toEqual([]);
    enter(s, 'A1', '=1+1');
    expect(s.formatAt(0, 0)?.textLinks).toBeUndefined();
  });

  it('keeps a cell’s own link when other text is typed in it', () => {
    const s = sheet();
    s.apply({ formats: [{ row: 0, col: 0, before: undefined, after: { link: '#gid=0' } }] });
    enter(s, 'A1', '42');
    expect(linksAt(s, 'A1')).toEqual([['42', '#gid=0']]);
  });
});

describe('HYPERLINK', () => {
  it('shows its label and links the cell to its address', () => {
    const s = sheet();
    type(s, 'A1', '=HYPERLINK("https://example.com", "Example")');
    expect(s.getValue(0, 0)).toBe('Example');
    expect(linksAt(s, 'A1')).toEqual([['Example', 'https://example.com']]);
    type(s, 'A2', '=HYPERLINK("example.org")');
    expect(linksAt(s, 'A2')).toEqual([['example.org', 'http://example.org']]);
  });

  it('follows the cells it reads, and only links to addresses', () => {
    const s = sheet();
    type(s, 'B1', 'one.example.com');
    type(s, 'A1', '=HYPERLINK(B1, "Go")');
    expect(linksAt(s, 'A1')).toEqual([['Go', 'http://one.example.com']]);
    type(s, 'B1', 'two.example.com');
    expect(linksAt(s, 'A1')).toEqual([['Go', 'http://two.example.com']]);
    type(s, 'A2', '=HYPERLINK("javascript:alert(1)", "Go")');
    expect(s.getValue(1, 0)).toBe('Go');
    expect(linksAt(s, 'A2')).toEqual([]);
    // Inside another formula it's just its label.
    type(s, 'A3', '=UPPER(HYPERLINK("https://example.com", "go"))');
    expect(linksAt(s, 'A3')).toEqual([]);
  });
});

describe('places in the spreadsheet', () => {
  it('are found by gid, or by sheet name as Excel writes them', () => {
    const workbook = new Workbook();
    const other = workbook.addSheet();
    workbook.renameSheet(other, 'My data');
    expect(linkPlace(workbook, `#gid=${other.gid}&range=B2:C3`)?.label).toBe('My data!B2:C3');
    expect(linkPlace(workbook, "#'My data'!$B$2")?.label).toBe('My data!B2');
    expect(linkPlace(workbook, '#Sheet1')?.sheet).toBe(workbook.sheets[0]);
    expect(linkPlace(workbook, '#gid=12345')).toBeNull();
    expect(sheetLocation('#gid=0')).toBeNull();
    expect(gidLink("#'My data'!A1", (name) => workbook.sheetByName(name))).toBe(
      `#gid=${other.gid}&range=A1`,
    );
  });
});

describe('copy and paste', () => {
  it('puts links in the copied HTML', () => {
    expect(
      toHtml([['see a & b', 'x']], [[[{ start: 4, end: 9, link: 'https://e.com/?a=1&b' }]]]),
    ).toBe(
      '<table><tbody><tr><td>see <a href="https://e.com/?a=1&amp;b">a &amp; b</a></td><td>x</td></tr></tbody></table>',
    );
  });

  it('finds pasted links in the pasted cells, in order', () => {
    const rows = [
      ['Docs', 'none'],
      ['Docs and more Docs', ''],
    ];
    const links = [
      { text: 'Docs', link: 'https://a.example' },
      { text: 'Docs', link: 'https://b.example' },
      { text: 'Docs', link: 'https://c.example' },
      { text: 'missing', link: 'https://d.example' },
    ];
    expect(matchLinks(rows, links)).toEqual([
      [[{ start: 0, end: 4, link: 'https://a.example' }], []],
      [
        [
          { start: 0, end: 4, link: 'https://b.example' },
          { start: 14, end: 18, link: 'https://c.example' },
        ],
        [],
      ],
    ]);
  });

  it('pastes links onto the cells, keeping their formats', () => {
    const s = sheet();
    s.apply({ formats: [{ row: 0, col: 1, before: undefined, after: { bold: true } }] });
    const texts = [['example.com', 'Read the docs', '42']];
    const runs: LinkRun[][] = [
      [],
      [{ start: 9, end: 13, link: 'https://docs.example' }],
      [{ start: 0, end: 2, link: 'https://n.example' }],
    ];
    const { edit } = pasteEdit(s, range('A1'), {
      rows: 1,
      cols: 3,
      input: (_r, c) => (c === 2 ? 42 : texts[0][c]),
      format: () => undefined,
      formatsDetected: true,
      links: (_r, c) => ({ text: texts[0][c], runs: runs[c] }),
    });
    if (edit) s.apply(edit);
    expect(linksAt(s, 'A1')).toEqual([['example.com', 'http://example.com']]);
    expect(linksAt(s, 'B1')).toEqual([['docs', 'https://docs.example']]);
    expect(s.formatAt(0, 1)?.bold).toBe(true);
    expect(linksAt(s, 'C1')).toEqual([['42', 'https://n.example']]);
  });
});

describe('drawing', () => {
  it('finds the link under a point in a cell linked in parts', () => {
    const s = sheet();
    enter(s, 'A1', 'Go to example.com now');
    const display = s.getDisplay(0, 0);
    if (!display) throw new Error('Nothing shown');
    const box = { x: 0, y: 0, width: 400, height: 21 };
    // Without a canvas, text is measured as 0.55em a character.
    const charWidth = CELL_FONT_SIZE * 0.55;
    const at = (index: number) =>
      linkAtPoint(display, undefined, 'Arial', box, { x: 3 + (index + 0.5) * charWidth, y: 15 });
    expect(at(8)?.link).toBe('http://example.com');
    expect(at(2)).toBeNull();
    expect(at(19)).toBeNull();
  });
});

describe('Excel files', () => {
  it('keep links both ways: web pages, places in the file and =HYPERLINK', async () => {
    const workbook = new Workbook();
    const s = workbook.sheets[0];
    const other = workbook.addSheet();
    workbook.renameSheet(other, 'Data 2');
    enter(s, 'A1', 'example.com');
    type(s, 'A2', 'Totals');
    s.apply({
      formats: [
        { row: 1, col: 0, before: undefined, after: { link: `#gid=${other.gid}&range=B2:C3` } },
      ],
    });
    type(s, 'A3', '=HYPERLINK("https://example.org", "Org")');

    const sheets = await readXlsx(await (await writeXlsx(workbook)).arrayBuffer());
    const imported = new Workbook();
    const [first, second] = imported.addSheets(sheets);
    expect(linksAt(first, 'A1')).toEqual([['example.com', 'http://example.com']]);
    expect(linksAt(first, 'A2')).toEqual([['Totals', `#gid=${second.gid}&range=B2:C3`]]);
    expect(linksAt(first, 'A3')).toEqual([['Org', 'https://example.org']]);
    expect(first.formatAt(0, 0)?.underline).toBe(true);
  });
});
