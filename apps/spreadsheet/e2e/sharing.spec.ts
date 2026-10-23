import { expect, test } from '@playwright/test';
import type { Browser, Locator, Page } from '@playwright/test';

import { activeCell, cell, clickCell, enter, openSheet, signUp } from './grid.ts';

/** Someone else, in a browser of their own, signed up to a new account. */
async function someoneElse(browser: Browser) {
  const context = await browser.newContext();
  const page = await context.newPage();
  const account = await signUp(page);
  return { page, email: account.email, close: () => context.close() };
}

/** Opens a spreadsheet by its link, once its grid is there. */
async function open(page: Page, url: string) {
  await page.goto(url);
  await expect(page.locator('canvas')).toBeVisible();
  await expect(activeCell(page)).toHaveAttribute('aria-label', /^Cell A1/);
}

/** Picks an option of a dropdown in the Share dialog (by the dropdown's label). */
async function choose(dialog: Locator, label: string, option: string) {
  await dialog.getByRole('button', { name: new RegExp(`^${label}:`) }).click();
  await dialog.getByRole('option', { name: option, exact: true }).click();
}

/** The owner shares the open spreadsheet with someone, by email. */
async function share(page: Page, email: string, role: 'viewer' | 'commenter' | 'editor') {
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: /^Share/ });
  await dialog.getByLabel('Add people by email').fill(email);
  await choose(dialog, 'Role for the people added', role[0].toUpperCase() + role.slice(1));
  await dialog.getByRole('button', { name: 'Share', exact: true }).click();
  await expect(dialog.getByRole('list', { name: 'People with access' })).toContainText(email);
  await dialog.getByRole('button', { name: 'Done' }).click();
}

/** Types into a cell; for a viewer or commenter nothing changes. */
async function tryTyping(page: Page, address: string, text: string) {
  await clickCell(page, address);
  await page.keyboard.type(text);
  await page.keyboard.press('Enter');
}

test('a viewer sees the spreadsheet but only looks', async ({ page, browser }) => {
  await openSheet(page);
  await enter(page, 'A1', 'hello');
  const url = page.url();
  const viewer = await someoneElse(browser);
  await share(page, viewer.email, 'viewer');

  await viewer.page.goto('/');
  await expect(viewer.page.getByText('Untitled spreadsheet')).toBeVisible();
  await open(viewer.page, url);
  await expect(cell(viewer.page, 'A1')).toHaveText('hello');
  await expect(viewer.page.getByText('View only')).toBeVisible();
  await tryTyping(viewer.page, 'B1', 'nope');
  await expect(cell(viewer.page, 'B1')).toHaveText('');
  await expect(viewer.page.getByRole('button', { name: 'Add Sheet' })).toHaveCount(0);

  // Their Share dialog can only copy the link.
  await viewer.page.getByRole('button', { name: 'Share', exact: true }).click();
  const dialog = viewer.page.getByRole('dialog', { name: /^Share/ });
  await expect(dialog).toContainText('Only its owner can change who has access.');
  await expect(dialog.getByRole('button', { name: 'Copy link' })).toBeVisible();
  await viewer.close();
});

test('a commenter comments but doesn’t edit; an editor edits', async ({ page, browser }) => {
  await openSheet(page);
  const url = page.url();
  const commenter = await someoneElse(browser);
  const editor = await someoneElse(browser);
  await share(page, commenter.email, 'commenter');
  await share(page, editor.email, 'editor');

  await open(commenter.page, url);
  await expect(commenter.page.getByText('Comment only')).toBeVisible();
  await tryTyping(commenter.page, 'A1', 'nope');
  await expect(cell(commenter.page, 'A1')).toHaveText('');
  await clickCell(commenter.page, 'A1');
  await commenter.page.getByRole('button', { name: /Insert comment/ }).click();
  const card = commenter.page.getByRole('dialog', { name: 'Comments on A1' });
  await card.getByRole('textbox', { name: 'Comment' }).fill('Looks good');
  await card.getByRole('button', { name: 'Comment' }).click();
  // It's saved (the server took it from a commenter): the owner sees it.
  await page.getByRole('button', { name: 'All comments' }).click();
  await expect(page.getByRole('button', { name: /A1: .*Looks good/ })).toBeVisible();

  await open(editor.page, url);
  await expect(editor.page.getByText('View only')).toHaveCount(0);
  // (Away from A1's comment card, which shows by A1.)
  await enter(editor.page, 'F10', 'from the editor');
  await expect(cell(page, 'F10')).toHaveText('from the editor');
  await commenter.close();
  await editor.close();
});

test('anyone with the link, and access changing while it is open', async ({ page, browser }) => {
  await openSheet(page);
  const url = page.url();
  const other = await someoneElse(browser);
  await other.page.goto(url);
  await expect(other.page.getByRole('heading', { name: 'You need access' })).toBeVisible();

  await page.getByRole('button', { name: 'Share', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: /^Share/ });
  await choose(dialog, 'General access', 'Anyone with the link');
  await expect(dialog).toContainText('Anyone signed in with the link can view');
  await open(other.page, url);
  await expect(other.page.getByText('View only')).toBeVisible();

  // Made an editor while it's open: their page opens it afresh, now editable.
  await choose(dialog, 'Role for anyone with the link', 'Editor');
  await expect(other.page.getByText('View only')).toHaveCount(0);
  await expect(activeCell(other.page)).toHaveAttribute('aria-label', /^Cell A1/);
  await enter(other.page, 'C3', 'edited');
  await expect(cell(page, 'C3')).toHaveText('edited');

  // Restricted again: they're shut out at once.
  await choose(dialog, 'General access', 'Restricted');
  await expect(other.page.getByRole('heading', { name: 'You need access' })).toBeVisible();
  await other.close();
});

test('the Share dialog’s dropdowns work from the keyboard', async ({ page, browser }) => {
  await openSheet(page);
  const other = await someoneElse(browser);
  await share(page, other.email, 'viewer');
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: /^Share/ });
  const role = dialog.getByRole('button', { name: `Access for ${other.email}: Viewer` });

  // ↓ opens the list at the choice; ↓ and Enter pick the next one.
  await role.focus();
  await page.keyboard.press('ArrowDown');
  const list = dialog.getByRole('listbox', { name: `Access for ${other.email}` });
  await expect(list.getByRole('option', { name: 'Viewer' })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(
    dialog.getByRole('button', { name: `Access for ${other.email}: Commenter` }),
  ).toBeFocused();

  // Escape closes just the list, not the dialog.
  await page.keyboard.press('ArrowDown');
  await expect(list).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(list).toBeHidden();
  await expect(dialog).toBeVisible();

  await choose(dialog, `Access for ${other.email}`, 'Remove access');
  await expect(dialog.getByRole('list', { name: 'People with access' })).not.toContainText(
    other.email,
  );
  await other.close();
});
