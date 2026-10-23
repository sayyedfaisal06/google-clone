import { expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';

/*
 * Helpers for driving the grid like a user. Cells are addressed in A1 notation; their contents are
 * read from the grid's accessible mirror (what a screen reader gets), which lists visible cells.
 */

/** The API server the tests use (started by playwright.config.ts, keeping data in memory). */
export const API_PORT = 4175;

const HEADER_WIDTH = 46;
const HEADER_HEIGHT = 24;
const ROW_HEIGHT = 21;
const COLUMN_WIDTH = 100;

export function parse(address: string): { row: number; col: number } {
  const match = /^([A-Z]+)(\d+)$/.exec(address);
  if (!match) throw new Error(`Bad address ${address}`);
  let col = 0;
  for (const char of match[1]) col = col * 26 + (char.charCodeAt(0) - 64);
  return { row: Number(match[2]) - 1, col: col - 1 };
}

/**
 * Signs up a new account (one per test, so tests running at once don't meet); the browser is then
 * signed in to it.
 */
export async function signUp(page: Page) {
  const email = `test-${crypto.randomUUID()}@example.com`;
  const response = await page.request.post(`http://localhost:${API_PORT}/api/auth/signup`, {
    data: { name: 'Test User', email, password: 'correct horse' },
  });
  expect(response.ok()).toBe(true);
  return { email, password: 'correct horse' };
}

/** Opens a new, empty spreadsheet, as a new account (whose email and password it returns). */
export async function openNewSpreadsheet(page: Page) {
  const account = await signUp(page);
  const response = await page.request.post(`http://localhost:${API_PORT}/api/spreadsheets`, {
    data: {},
  });
  const { id } = (await response.json()) as { id: string };
  await page.goto(`/spreadsheets/d/${id}/edit`);
  return account;
}

export async function openSheet(page: Page) {
  const account = await openNewSpreadsheet(page);
  await expect(page.locator('canvas')).toBeVisible();
  await expect(activeCell(page)).toHaveAttribute('aria-label', /^Cell A1/);
  return account;
}

/** Screen position of a cell's centre, assuming default sizes and no scrolling. */
export async function cellPoint(page: Page, address: string) {
  const box = await page.locator('canvas').boundingBox();
  if (!box) throw new Error('Grid not visible');
  const { row, col } = parse(address);
  return {
    x: box.x + HEADER_WIDTH + col * COLUMN_WIDTH + COLUMN_WIDTH / 2,
    y: box.y + HEADER_HEIGHT + row * ROW_HEIGHT + ROW_HEIGHT / 2,
  };
}

/** Screen position inside a header: `{ column: 'B' }` or `{ row: 3 }`, optionally offset. */
export async function headerPoint(
  page: Page,
  header: { column?: string; row?: number },
  dx = 0,
  dy = 0,
) {
  const box = await page.locator('canvas').boundingBox();
  if (!box) throw new Error('Grid not visible');
  if (header.column) {
    const { col } = parse(`${header.column}1`);
    return {
      x: box.x + HEADER_WIDTH + col * COLUMN_WIDTH + COLUMN_WIDTH / 2 + dx,
      y: box.y + 12 + dy,
    };
  }
  const row = (header.row ?? 1) - 1;
  return { x: box.x + 23 + dx, y: box.y + HEADER_HEIGHT + row * ROW_HEIGHT + ROW_HEIGHT / 2 + dy };
}

/** Clicks at a point while holding modifier keys (page.mouse.click() has no modifiers option). */
export async function clickAt(
  page: Page,
  point: { x: number; y: number },
  modifiers: ('Shift' | 'Control')[] = [],
) {
  for (const key of modifiers) await page.keyboard.down(key);
  await page.mouse.click(point.x, point.y);
  for (const key of modifiers) await page.keyboard.up(key);
}

export async function clickCell(page: Page, address: string, modifiers?: ('Shift' | 'Control')[]) {
  await clickAt(page, await cellPoint(page, address), modifiers);
}

/** Selects a cell and types into it, then presses Enter. */
export async function enter(page: Page, address: string, text: string) {
  await clickCell(page, address);
  await page.keyboard.type(text);
  await page.keyboard.press('Enter');
}

/** The focused grid editor, whose label names the active cell (e.g. "Cell B2, 42"). */
export function activeCell(page: Page): Locator {
  return page.locator('[role=textbox][contenteditable]');
}

/** A visible cell in the accessible grid mirror. */
export function cell(page: Page, address: string): Locator {
  const { row, col } = parse(address);
  return page.locator(
    `[role=grid] [role=row][aria-rowindex="${row + 2}"] [role=gridcell][aria-colindex="${col + 2}"]`,
  );
}

/**
 * Dispatches a clipboard event on the grid's focus target, as Cmd/Ctrl+C/X/V would; a paste can
 * carry HTML too (as copied from a web page).
 */
export async function clipboard(
  page: Page,
  type: 'copy' | 'cut' | 'paste',
  text?: string,
  html?: string,
) {
  return activeCell(page).evaluate(
    (editor, [type, text, html]) => {
      const data = new DataTransfer();
      if (text !== undefined) data.setData('text/plain', text);
      if (html !== undefined) data.setData('text/html', html);
      const event = new ClipboardEvent(type as string, {
        clipboardData: data,
        bubbles: true,
        cancelable: true,
      });
      editor.dispatchEvent(event);
      return { text: data.getData('text/plain'), html: data.getData('text/html') };
    },
    [type, text, html] as const,
  );
}

/** How many dark (text) pixels the canvas has inside a cell, ignoring its gridlines. */
export async function inkIn(page: Page, address: string): Promise<number> {
  const { row, col } = parse(address);
  return page.locator('canvas').evaluate(
    (canvas, [left, top, width, height]) => {
      const c = canvas as HTMLCanvasElement;
      const scale = c.width / c.getBoundingClientRect().width;
      const ctx = c.getContext('2d');
      if (!ctx) return 0;
      const { data } = ctx.getImageData(
        Math.round((left + 2) * scale),
        Math.round((top + 2) * scale),
        Math.round((width - 4) * scale),
        Math.round((height - 4) * scale),
      );
      let dark = 0;
      for (let i = 0; i < data.length; i += 4)
        if (data[i] + data[i + 1] + data[i + 2] < 400) dark++;
      return dark;
    },
    [
      HEADER_WIDTH + col * COLUMN_WIDTH,
      HEADER_HEIGHT + row * ROW_HEIGHT,
      COLUMN_WIDTH,
      ROW_HEIGHT,
    ] as const,
  );
}
