import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

import {
  activeCell,
  cell,
  cellPoint,
  clickAt,
  clickCell,
  clipboard,
  enter,
  openSheet,
} from './grid.ts';

test.beforeEach(async ({ page }) => openSheet(page));

/** A link's card, by its cell. */
const card = (page: Page) => page.getByRole('dialog', { name: 'Link' });
const linkBox = (page: Page) => page.getByRole('dialog', { name: 'Edit or insert link' });

/** A point `x` px into a cell's text (its left padding is 3px). */
async function textPoint(page: Page, address: string, x: number) {
  const point = await cellPoint(page, address);
  return { x: point.x - 50 + 3 + x, y: point.y };
}

test('typed addresses become links, whose card opens, copies, edits or removes them', async ({
  page,
}) => {
  await enter(page, 'A1', 'example.com');
  await expect(cell(page, 'A1')).toHaveText('example.com');
  await clickCell(page, 'A1');
  await expect(card(page).getByRole('link', { name: 'http://example.com' })).toBeVisible();
  await card(page).getByRole('button', { name: 'Remove link' }).click();
  await expect(card(page)).toBeHidden();
  await clickCell(page, 'B1');
  await clickCell(page, 'A1');
  await expect(card(page)).toBeHidden();
  await expect(cell(page, 'A1')).toHaveText('example.com');

  // Plain words aren't links.
  await enter(page, 'A2', 'notes.txt');
  await clickCell(page, 'A2');
  await expect(card(page)).toBeHidden();
});

test('the cell menu inserts, edits and removes links, across a selection too', async ({ page }) => {
  await enter(page, 'A1', 'Docs');
  const a1 = await cellPoint(page, 'A1');
  await page.mouse.click(a1.x, a1.y, { button: 'right' });
  await page.getByRole('menuitem', { name: 'Insert link' }).click();
  await linkBox(page).getByLabel('Link').fill('docs.example.com');
  await page.keyboard.press('Enter');
  await clickCell(page, 'B1');
  await clickCell(page, 'A1');
  await expect(card(page).getByRole('link', { name: 'http://docs.example.com' })).toBeVisible();

  await page.mouse.click(a1.x, a1.y, { button: 'right' });
  await page.getByRole('menuitem', { name: 'Edit link' }).click();
  await expect(linkBox(page).getByLabel('Link')).toHaveValue('http://docs.example.com');
  await page.keyboard.press('Escape');

  await enter(page, 'A2', 'other.example.com');
  await clickCell(page, 'A1');
  // A1's card is over A2.
  await page.keyboard.press('Escape');
  await page.keyboard.press('Shift+ArrowDown');
  await page.mouse.click(a1.x, a1.y, { button: 'right' });
  await page.getByRole('menuitem', { name: 'Remove link' }).click();
  for (const address of ['A1', 'A2']) {
    await clickCell(page, 'C1');
    await clickCell(page, address);
    await expect(card(page)).toBeHidden();
  }
});

test('Ctrl+K while editing links just the selected text', async ({ page }) => {
  await enter(page, 'A1', 'Read the docs');
  await clickCell(page, 'A1');
  await page.keyboard.press('Enter');
  for (let i = 0; i < 4; i++) await page.keyboard.press('Shift+ArrowLeft');
  await page.keyboard.press('Control+K');
  await expect(linkBox(page).getByLabel('Anchor text')).toHaveValue('docs');
  await linkBox(page).getByLabel('Link').fill('https://docs.example.com');
  await page.keyboard.press('Enter');
  await expect(linkBox(page)).toBeHidden();
  // Still editing, with the text as it was.
  await expect(activeCell(page)).toHaveText('Read the docs');
  await page.keyboard.press('Enter');
  await expect(cell(page, 'A1')).toHaveText('Read the docs');

  // The linked word has a card; the rest of the text doesn't.
  await clickAt(page, await textPoint(page, 'A1', 72));
  await expect(card(page).getByRole('link', { name: 'https://docs.example.com' })).toBeVisible();
  await clickCell(page, 'B1');
  await clickAt(page, await textPoint(page, 'A1', 10));
  await expect(card(page)).toBeHidden();
});

test('=HYPERLINK shows its label and links to its address', async ({ page }) => {
  await enter(page, 'A1', '=HYPERLINK("https://example.org", "Org")');
  await expect(cell(page, 'A1')).toHaveText('Org');
  await clickCell(page, 'A1');
  await expect(card(page).getByRole('link', { name: 'https://example.org' })).toBeVisible();
  // A formula's link is changed in the formula.
  await expect(card(page).getByRole('button', { name: 'Edit link' })).toHaveCount(0);
  await expect(card(page).getByRole('button', { name: 'Copy link' })).toBeVisible();
});

test('links go along when copying, and come in when pasting from a web page', async ({ page }) => {
  await enter(page, 'A1', 'example.com');
  await clickCell(page, 'A1');
  const copied = await clipboard(page, 'copy');
  expect(copied.text).toBe('example.com');
  expect(copied.html).toContain('<a href="http://example.com/">example.com</a>');
  // The card is over the cells under A1.
  await page.keyboard.press('Escape');

  await clickCell(page, 'B2');
  await clipboard(
    page,
    'paste',
    'Our docs',
    '<p>Our <a href="https://docs.example.com/">docs</a></p>',
  );
  await expect(cell(page, 'B2')).toHaveText('Our docs');
  await clickCell(page, 'C3');
  await clickAt(page, await textPoint(page, 'B2', 40));
  await expect(card(page).getByRole('link', { name: 'https://docs.example.com/' })).toBeVisible();
});
