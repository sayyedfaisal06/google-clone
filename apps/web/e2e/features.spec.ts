import { expect, test } from '@playwright/test';

import {
  activeCell,
  cell,
  cellPoint,
  clickAt,
  clickCell,
  clipboard,
  enter,
  headerPoint,
  openSheet,
} from './grid.ts';

test.beforeEach(async ({ page }) => openSheet(page));

test('formulas calculate, update their dependents and show errors', async ({ page }) => {
  await enter(page, 'A1', '2');
  await enter(page, 'A2', '3');
  await enter(page, 'A3', '=SUM(A1:A2)*10');
  await expect(cell(page, 'A3')).toHaveText('50');
  await enter(page, 'A1', '7');
  await expect(cell(page, 'A3')).toHaveText('100');
  await enter(page, 'B1', '=A1/0');
  await expect(cell(page, 'B1')).toHaveText('#DIV/0!');
  // Editing shows the formula, not its result.
  await clickCell(page, 'A3');
  await page.keyboard.press('Enter');
  await expect(activeCell(page)).toHaveText('=SUM(A1:A2)*10');
  await page.keyboard.press('Escape');
});

test('formulas can read other sheets by name', async ({ page }) => {
  await enter(page, 'A1', '=Sheet2!B2*2');
  await expect(cell(page, 'A1')).toHaveText('#REF!');
  await page.getByRole('button', { name: 'Add sheet' }).click();
  await enter(page, 'B2', '21');
  await page.getByRole('tab', { name: 'Sheet1' }).click();
  await expect(cell(page, 'A1')).toHaveText('42');
});

test('number formats from the toolbar, shortcuts and typed input', async ({ page }) => {
  await enter(page, 'A1', '1234.5');
  await clickCell(page, 'A1');
  await page.getByRole('button', { name: 'Format as currency' }).click();
  await expect(cell(page, 'A1')).toHaveText('$1,234.50');
  await expect(page.getByRole('button', { name: 'Format as currency' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.getByRole('button', { name: 'Increase decimal places' }).click();
  await expect(cell(page, 'A1')).toHaveText('$1,234.500');
  await page.getByRole('button', { name: 'More formats' }).click();
  await page.getByRole('menuitemradio', { name: /^Percent/ }).click();
  await expect(cell(page, 'A1')).toHaveText('123,450.00%');
  // Focus returns to the grid after a toolbar action.
  await page.keyboard.press('Control+Shift+Digit1');
  await expect(cell(page, 'A1')).toHaveText('1,234.50');

  await enter(page, 'B1', '12.5%');
  await enter(page, 'C1', '2026-10-21');
  await expect(cell(page, 'B1')).toHaveText('12.5%');
  await expect(cell(page, 'C1')).toHaveText('2026-10-21');
});

test('merging keeps the top-left value; selection and navigation treat it as one cell', async ({
  page,
}) => {
  await enter(page, 'B2', 'merged');
  const from = await cellPoint(page, 'B2');
  const to = await cellPoint(page, 'C3');
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 3 });
  await page.mouse.up();
  await page.getByRole('button', { name: 'Merge cells' }).click();
  await expect(page.getByRole('button', { name: 'Unmerge cells' })).toBeVisible();
  await clickCell(page, 'C3');
  await expect(activeCell(page)).toHaveAttribute('aria-label', 'Cell B2, merged');
  await page.keyboard.press('ArrowRight');
  await expect(activeCell(page)).toHaveAttribute('aria-label', 'Cell D2');
  await page.keyboard.press('Control+z');
  await clickCell(page, 'C3');
  await expect(activeCell(page)).toHaveAttribute('aria-label', 'Cell C3');
});

test('hiding rows from the row header menu and shortcuts; arrows skip them', async ({ page }) => {
  await enter(page, 'A2', 'two');
  await enter(page, 'A5', 'five');
  const row3 = await headerPoint(page, { row: 3 });
  await clickAt(page, row3);
  await clickAt(page, { x: row3.x, y: row3.y + 21 }, ['Shift']);
  await page.mouse.click(row3.x, row3.y, { button: 'right' });
  await page.getByRole('menuitem', { name: 'Hide rows 3 – 4' }).click();
  await expect(page.getByRole('grid').locator('[aria-rowindex="5"]')).toHaveCount(0);

  await clickCell(page, 'A2');
  await page.keyboard.press('ArrowDown');
  await expect(activeCell(page)).toHaveAttribute('aria-label', 'Cell A5, five');

  // Ctrl+Shift+9 unhides the rows next to the selection.
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Control+Shift+Digit9');
  await expect(page.getByRole('grid').locator('[aria-rowindex="5"]')).toHaveCount(1);
  await page.keyboard.press('ArrowDown');
  await expect(activeCell(page)).toHaveAttribute('aria-label', 'Cell A3');
});

test('fill handle: drag to continue a series, double-click to fill down', async ({ page }) => {
  await enter(page, 'A1', '1');
  await enter(page, 'A2', '2');
  const a1 = await cellPoint(page, 'A1');
  const a2 = await cellPoint(page, 'A2');
  await page.mouse.move(a1.x, a1.y);
  await page.mouse.down();
  await page.mouse.move(a2.x, a2.y);
  await page.mouse.up();

  const handle = page.getByLabel('Fill handle');
  const box = await handle.boundingBox();
  if (!box) throw new Error('No fill handle');
  const a5 = await cellPoint(page, 'A5');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(a5.x, a5.y, { steps: 5 });
  await page.mouse.up();
  await expect(cell(page, 'A5')).toHaveText('5');

  await enter(page, 'B1', 'Q1');
  await clickCell(page, 'B1');
  await page.getByLabel('Fill handle').dblclick();
  await expect(cell(page, 'B5')).toHaveText('Q5');
  await expect(cell(page, 'B6')).toHaveText('');
});

test('pasting text keeps it as values and detects formats', async ({ page }) => {
  await clickCell(page, 'A1');
  await clipboard(page, 'paste', '$5\t10%\nTRUE\t=1+1');
  await expect(cell(page, 'A1')).toHaveText('$5.00');
  await expect(cell(page, 'B1')).toHaveText('10%');
  await expect(cell(page, 'A2')).toHaveText('TRUE');
  await expect(cell(page, 'B2')).toHaveText('2');
});
