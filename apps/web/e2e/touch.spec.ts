import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

import { activeCell, cell, cellPoint, openNewSpreadsheet } from './grid.ts';

/** A one-finger drag through Chrome DevTools touch events (Playwright has no touch-drag API). */
async function touchDrag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  const cdp = await page.context().newCDPSession(page);
  const point = (x: number, y: number) => [{ x, y, id: 1 }];
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: point(from.x, from.y),
  });
  for (let i = 1; i <= 8; i++) {
    const x = from.x + ((to.x - from.x) * i) / 8;
    const y = from.y + ((to.y - from.y) * i) / 8;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: point(x, y) });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

test.beforeEach(async ({ page }) => {
  await openNewSpreadsheet(page);
  // Close the sidebar to make room on a phone screen.
  await page.getByRole('button', { name: 'Close sidebar' }).tap();
  // Wait for the sidebar's close animation, so cell positions are final.
  await expect.poll(async () => (await page.locator('canvas').boundingBox())?.x).toBeLessThan(1);
});

test('a tap selects a cell and shows the selection handles', async ({ page }) => {
  const b2 = await cellPoint(page, 'B2');
  await page.touchscreen.tap(b2.x, b2.y);
  await expect(activeCell(page)).toHaveAttribute('aria-label', 'Cell B2');
  await expect(page.getByLabel('Selection end handle')).toBeVisible();
  await expect(page.getByLabel('Fill handle')).toBeHidden();
  // Idle focus doesn't bring up the on-screen keyboard.
  await expect(activeCell(page)).toHaveAttribute('inputmode', 'none');
});

test('dragging a handle extends the selection; dragging elsewhere scrolls', async ({ page }) => {
  const b2 = await cellPoint(page, 'B2');
  await page.touchscreen.tap(b2.x, b2.y);
  // The handles appear on the next frame after the tap.
  await expect(page.getByLabel('Selection end handle')).toBeVisible();
  const handle = await page.getByLabel('Selection end handle').boundingBox();
  if (!handle) throw new Error('No handle');
  const c5 = await cellPoint(page, 'C5');
  await touchDrag(page, { x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 }, c5);
  await expect(cell(page, 'C5')).toHaveAttribute('aria-selected', 'true');
  await expect(cell(page, 'B2')).toHaveAttribute('aria-selected', 'true');

  const scroller = page.locator('[class*=scroller]');
  await touchDrag(page, { x: b2.x, y: b2.y + 300 }, { x: b2.x, y: b2.y });
  await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBeGreaterThan(100);
  await expect(activeCell(page)).toHaveAttribute('aria-label', 'Cell B2');
});
