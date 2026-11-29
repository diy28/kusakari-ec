import { test, expect } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { ec, login, password, prepareMember } from './business-helpers.js';
import { MANAGER_EMAIL } from './test-accounts.js';

// Issue #209: like the cart (#10), pages that need an account send signed-out visitors to the login card
// instead of showing a full-width login form inside the page, and return to the page after login.
test.use({ trace: 'off' });
const evidence = 'artifacts/login-required-workspace';
const loginUrl = (returnTo) => `${ec}/account/login?returnTo=${encodeURIComponent(returnTo)}`;
// The pages listed in the issue. /operator forwards to /operator/members before the login check.
const routes = [
  '/seller/products',
  '/seller/products/new',
  '/seller/orders',
  '/seller/sales',
  '/seller/stores',
  '/seller/profile',
  '/seller/notifications',
  '/seller/accounts',
  '/seller/invitations',
  '/seller/member-events',
  '/seller/application',
  '/seller/application/status',
  '/operator/members',
  '/operator/products',
  '/operator/orders',
  '/operator/stores/1/sales',
  '/account',
  '/account/pickup-contact',
  '/account/password',
  '/account/delete',
  '/purchases',
  '/notifications',
  '/no-such-page',
];

test('signed-out visitors are sent to the login card from pages that need an account', async ({ page, browser }) => {
  await mkdir(evidence, { recursive: true });
  // The returning login below uses a seller account of sample store 1.
  const fixtureContext = await browser.newContext();
  try {
    prepareMember(await login(await fixtureContext.newPage(), MANAGER_EMAIL), 'SELLER');
  } finally {
    await fixtureContext.close();
  }

  for (const route of routes) {
    await page.goto(`${ec}${route}`);
    await expect(page, route).toHaveURL(loginUrl(`${ec}${route}`));
    await expect(page.getByRole('heading', { name: 'ログイン', exact: true })).toBeVisible();
    await expect(page.locator('.workspace-main')).toHaveCount(0);
  }
  await page.goto(`${ec}/operator`);
  await expect(page).toHaveURL(loginUrl(`${ec}/operator/members`));
  // The query string of the page is kept for the return.
  await page.goto(`${ec}/seller/orders?status=READY`);
  await expect(page).toHaveURL(loginUrl(`${ec}/seller/orders?status=READY`));
  // The card keeps its own width instead of spreading over the page (about 1260px at a 1280px window in the issue).
  const card = await page.locator('.login-card').boundingBox();
  expect(card.width).toBeLessThan(600);
  await page.screenshot({ path: `${evidence}/signed-out-seller-orders.png`, fullPage: true });

  // These pages stay open signed out.
  for (const route of ['/store/1', '/account/register', '/account/reset']) {
    await page.goto(`${ec}${route}`);
    await expect(page.locator('.workspace-main h1')).toBeVisible();
    await expect(page, route).toHaveURL(`${ec}${route}`);
  }

  // The footer links lead to the login card, and Back returns to the shop rather than bouncing to login again.
  await page.goto(ec);
  await page.locator('.footer-links').getByRole('link', { name: '出店者ポータル', exact: true }).click();
  await expect(page).toHaveURL(loginUrl(`${ec}/seller/products`));
  await page.goBack();
  await expect(page).toHaveURL(`${ec}/`);
  await page.locator('.footer-links').getByRole('link', { name: '注文履歴', exact: true }).click();
  await expect(page).toHaveURL(loginUrl(`${ec}/purchases`));

  // Logging in on the card returns to the page that was opened.
  await page.goto(`${ec}/seller/products`);
  await expect(page).toHaveURL(loginUrl(`${ec}/seller/products`));
  await page.getByLabel('メールアドレス', { exact: true }).fill(MANAGER_EMAIL);
  await page.getByLabel('パスワード', { exact: true }).fill(password);
  await page.getByRole('main').getByRole('button', { name: 'ログイン', exact: true }).click();
  await expect(page).toHaveURL(`${ec}/seller/products`);
  await expect(page.locator('.workspace-sidebar')).toBeVisible();
  await page.reload();
  await expect(page).toHaveURL(`${ec}/seller/products`);
  await expect(page.locator('.workspace-sidebar').getByRole('link', { name: '商品管理', exact: true })).toBeVisible();
  await page.screenshot({ path: `${evidence}/seller-products-after-login.png`, fullPage: true });
  const session = await page.request.get(`${ec}/api/auth/me`).then((r) => r.json());
  expect(session.authenticated).toBe(true);
  await writeFile(
    `${evidence}/api.json`,
    JSON.stringify(
      { session: { authenticated: session.authenticated, accountType: session.accountType }, routes },
      null,
      2,
    ),
  );
});
