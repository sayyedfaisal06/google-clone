import { expect, test } from '@playwright/test';

import type { Page } from '@playwright/test';

import { API_PORT, cell, enter, openSheet, signUp } from './grid.ts';

const email = () => `user-${crypto.randomUUID()}@example.com`;

async function signIn(page: Page, account: { email: string; password: string }) {
  await page.getByLabel('Email').fill(account.email);
  await page.getByLabel('Password', { exact: true }).fill(account.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

/** As if the browser's session had expired: its cookie is one the server no longer has. */
async function expireSession(page: Page) {
  // Replaced in one go: a request sent with no cookie at all would be someone signed out.
  await page
    .context()
    .addCookies([{ name: 'sid', value: 'expired-session', domain: 'localhost', path: '/' }]);
}

test('every page needs someone signed in, and signing in goes home', async ({ page }) => {
  const account = await openSheet(page);
  await page.context().clearCookies();
  await page.reload();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();

  await signIn(page, { ...account, password: 'wrong password' });
  await expect(page.getByRole('alert')).toHaveText('Wrong email or password');

  await signIn(page, account);
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole('heading', { name: 'Start a new spreadsheet' })).toBeVisible();
});

test('after a session expires, signing in again goes back to the spreadsheet', async ({ page }) => {
  const account = await openSheet(page);
  const sheet = page.url();
  await expireSession(page);
  // Opened again later (the open page goes to sign in by itself as soon as it next asks).
  const later = await page.context().newPage();
  await page.close();
  await later.goto(sheet);
  await expect(later).toHaveURL(/\/login\?redirect=/);

  await signIn(later, account);
  await expect(later).toHaveURL(sheet);
  await expect(later.locator('canvas')).toBeVisible();
});

test('a session expiring while editing goes to sign in, and back after', async ({ page }) => {
  const account = await openSheet(page);
  const sheet = page.url();
  await enter(page, 'A1', 'saved');
  await expect(page.getByRole('status', { name: 'All changes saved' })).toBeVisible();
  await expireSession(page);
  // The next save (into A2, selected after Enter) is turned away. Typed rather than clicked: any
  // request the page makes now may already have sent it to sign in.
  await page.keyboard.type('not saved');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/login\?redirect=/);

  await signIn(page, account);
  await expect(page).toHaveURL(sheet);
  await expect(cell(page, 'A1')).toHaveText('saved');
});

test('signing up opens the home page, and signing out ends the session', async ({ page }) => {
  await page.goto('/signup');
  await page.getByLabel('Name').fill('Grace Hopper');
  await page.getByLabel('Email').fill(email());
  await page.getByLabel('Password', { exact: true }).fill('short');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('alert')).toHaveText('Use 8 characters or more for your password');

  await page.getByLabel('Password', { exact: true }).fill('a long password');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole('button', { name: 'Account: Grace Hopper' })).toBeVisible();

  await page.getByRole('button', { name: 'Account: Grace Hopper' }).click();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login$/);
  await page.goto('/');
  await expect(page).toHaveURL(/\/login/);
});

test('people only see their own spreadsheets', async ({ page, browser }) => {
  await openSheet(page);
  const url = page.url();

  const other = await browser.newPage();
  await signUp(other);
  await other.goto('/');
  await expect(other.getByRole('heading', { name: 'Start a new spreadsheet' })).toBeVisible();
  await expect(other.getByText('Untitled spreadsheet')).toHaveCount(0);
  const response = await other.request.get(
    `http://localhost:${API_PORT}/api/spreadsheets/${url.split('/d/')[1]?.split('/')[0]}`,
  );
  expect(response.status()).toBe(404);
  await other.close();
});

test('the account menu shows the email and changes the name others see', async ({ page }) => {
  await openSheet(page);
  await page.getByRole('button', { name: 'Account: Test User' }).click();
  const menu = page.getByRole('form', { name: 'Account' });
  await expect(menu).toContainText('@example.com');
  await menu.getByLabel('Your name, as others see it').fill('Ada');
  await menu.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('button', { name: 'Account: Ada' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Account: Ada' })).toBeVisible();
});
