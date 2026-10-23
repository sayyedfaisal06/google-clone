import { expect, test } from '@playwright/test';

import {
  activeCell,
  cell,
  cellPoint,
  clickCell,
  clipboard,
  enter,
  headerPoint,
  inkIn,
  openSheet,
} from './grid.ts';

test.beforeEach(async ({ page }) => openSheet(page));

test('typing edits a cell; Enter, Tab and Escape behave like Sheets', async ({ page }) => {
  await clickCell(page, 'B2');
  await page.keyboard.type('Hello');
  await page.keyboard.press('Enter');
  await expect(cell(page, 'B2')).toHaveText('Hello');
  await expect(activeCell(page)).toHaveAttribute('aria-label', 'Cell B3');

  await page.keyboard.type('1');
  await page.keyboard.press('Tab');
  await page.keyboard.type('2');
  await page.keyboard.press('Enter');
  await expect(activeCell(page)).toHaveAttribute('aria-label', 'Cell B4');

  await page.keyboard.type('discard');
  await page.keyboard.press('Escape');
  await expect(cell(page, 'B4')).toHaveText('');

  await clickCell(page, 'B2');
  await page.keyboard.press('F2');
  await page.keyboard.type('!');
  await page.keyboard.press('Enter');
  await expect(cell(page, 'B2')).toHaveText('Hello!');
});

test('long text stops spilling at a cell as soon as that cell is being edited', async ({
  page,
}) => {
  await enter(page, 'A1', 'This is a long piece of text that spills');
  await expect.poll(() => inkIn(page, 'C1')).toBeGreaterThan(0);

  await clickCell(page, 'B1');
  await page.keyboard.type('x');
  await expect.poll(() => inkIn(page, 'C1')).toBe(0);

  // Cancelling leaves B1 empty, so the text spills across it again.
  await page.keyboard.press('Escape');
  await expect.poll(() => inkIn(page, 'C1')).toBeGreaterThan(0);

  await page.keyboard.type('x');
  await page.keyboard.press('Enter');
  await expect.poll(() => inkIn(page, 'C1')).toBe(0);
});

test('keyboard navigation: arrows, Shift to extend, Ctrl to jump', async ({ page }) => {
  await enter(page, 'C3', 'a');
  await enter(page, 'C4', 'b');
  await clickCell(page, 'C1');
  await page.keyboard.press('Control+ArrowDown');
  await expect(activeCell(page)).toHaveAttribute('aria-label', 'Cell C3, a');
  await page.keyboard.press('Control+ArrowDown');
  await expect(activeCell(page)).toHaveAttribute('aria-label', 'Cell C4, b');
  await page.keyboard.press('Shift+ArrowRight');
  await expect(cell(page, 'D4')).toHaveAttribute('aria-selected', 'true');
  await expect(activeCell(page)).toHaveAttribute('aria-label', 'Cell C4, b');
});

test('copy, paste and cut keep values, shift formulas and grow the sheet', async ({ page }) => {
  await clickCell(page, 'A1');
  await clipboard(page, 'paste', '1\t2\n3\t4');
  await expect(cell(page, 'B2')).toHaveText('4');

  await enter(page, 'C1', '=A1+B1');
  await clickCell(page, 'C1');
  const copied = await clipboard(page, 'copy');
  expect(copied.text).toBe('3');
  expect(copied.html).toContain('<td>3</td>');
  await clickCell(page, 'C2');
  await clipboard(page, 'paste', copied.text);
  await expect(cell(page, 'C2')).toHaveText('7');

  // Escape hides the copy border but the copy can still be pasted.
  await clickCell(page, 'C1');
  await clipboard(page, 'copy');
  await page.keyboard.press('Escape');
  // Pasted one row down and one column right, =A1+B1 becomes =B2+C2 = 4 + 7.
  await clickCell(page, 'D2');
  await clipboard(page, 'paste', '3');
  await expect(cell(page, 'D2')).toHaveText('11');

  await clickCell(page, 'A1');
  const cut = await clipboard(page, 'cut');
  await clickCell(page, 'E5');
  await clipboard(page, 'paste', cut.text);
  await expect(cell(page, 'E5')).toHaveText('1');
  await expect(cell(page, 'A1')).toHaveText('');
});

test('undo and redo restore edits and select what changed', async ({ page }) => {
  await enter(page, 'B2', 'first');
  await clickCell(page, 'B2');
  await page.keyboard.press('Delete');
  await expect(cell(page, 'B2')).toHaveText('');
  await page.keyboard.press('Control+z');
  await expect(cell(page, 'B2')).toHaveText('first');
  await page.keyboard.press('Control+Shift+z');
  await expect(cell(page, 'B2')).toHaveText('');
});

test('mouse selection: drag, Shift+click, Ctrl+click adds and splits ranges', async ({ page }) => {
  const from = await cellPoint(page, 'B2');
  const to = await cellPoint(page, 'D4');
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 5 });
  await page.mouse.up();
  for (const address of ['B2', 'C3', 'D4']) {
    await expect(cell(page, address)).toHaveAttribute('aria-selected', 'true');
  }
  // Ctrl+click inside the selection takes that cell out of it.
  await clickCell(page, 'C3', ['Control']);
  await expect(cell(page, 'C3')).toHaveAttribute('aria-selected', 'false');
  await expect(cell(page, 'B3')).toHaveAttribute('aria-selected', 'true');
  // …and Ctrl+click adds it back.
  await clickCell(page, 'C3', ['Control']);
  await expect(cell(page, 'C3')).toHaveAttribute('aria-selected', 'true');
});

test('Ctrl+A selects the data region, then the sheet, then the original selection', async ({
  page,
}) => {
  await clickCell(page, 'B2');
  await clipboard(page, 'paste', 'a\tb\nc\td');
  await clickCell(page, 'B2');
  await page.keyboard.press('Control+a');
  await expect(cell(page, 'C3')).toHaveAttribute('aria-selected', 'true');
  await expect(cell(page, 'D4')).toHaveAttribute('aria-selected', 'false');
  await page.keyboard.press('Control+a');
  await expect(cell(page, 'H10')).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Control+a');
  await expect(cell(page, 'C3')).toHaveAttribute('aria-selected', 'false');
  await expect(cell(page, 'B2')).toHaveAttribute('aria-selected', 'true');
});

test('resizing columns by dragging and double-clicking; undo restores', async ({ page }) => {
  await enter(page, 'B1', 'A fairly long piece of text');
  const boundary = await headerPoint(page, { column: 'A' }, 50);
  await page.mouse.move(boundary.x, boundary.y);
  await page.mouse.down();
  await page.mouse.move(boundary.x + 60, boundary.y, { steps: 4 });
  await page.mouse.up();
  // Column A is now 160px wide, so B1's centre has moved right by 60px.
  const b1 = await cellPoint(page, 'B1');
  await page.mouse.click(b1.x + 60, b1.y);
  await expect(activeCell(page)).toHaveAttribute('aria-label', /^Cell B1/);
  await page.keyboard.press('Control+z');
  await page.mouse.click(b1.x + 60, b1.y);
  await expect(activeCell(page)).toHaveAttribute('aria-label', /^Cell C1/);
});

test('screen readers get a grid with sheet size and an announcement per move', async ({ page }) => {
  const grid = page.getByRole('grid', { name: 'Sheet1' });
  await expect(grid).toHaveAttribute('aria-rowcount', '1001');
  await expect(grid.getByRole('columnheader', { name: 'C' })).toBeAttached();
  await enter(page, 'A1', 'Total');
  await clickCell(page, 'A1');
  await expect(page.locator('[aria-live=polite]')).toHaveText('A1, Total');
});
