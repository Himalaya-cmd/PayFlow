import { expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { URL } from 'node:url';
import { clip } from './clip.mjs';

const button = (page, name) => page.getByRole('button', { name, exact: true });
const open = (page, name) => page.getByRole('link', { name, exact: true }).first().click();
const fill = (page, name, value) => page.getByLabel(name, { exact: true }).fill(value);
const visible = (page, text) =>
  expect(page.getByText(text, { exact: true }).first()).toBeVisible({ timeout: 20000 });
async function login(page, base, email, password) {
  await page.goto(base);
  await fill(page, 'Email address', email);
  await fill(page, 'Password', password);
  await button(page, 'Sign in').click();
  await visible(page, 'Available balance');
}
async function fits(page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}
export async function exercise({ browser, base, password, db }) {
  const errors = [];
  async function tab(ctx) {
    const page = await ctx.newPage();
    page.setDefaultTimeout(25000);
    page.setDefaultNavigationTimeout(60000);
    page.on('pageerror', e => errors.push(e.name));
    return page;
  }
  const receiver = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const mobile = await tab(receiver);
  await mobile.goto(base);
  await visible(mobile, 'Welcome back');
  await fits(mobile);
  await mobile.screenshot({ path: 'test-results/mobile.png', fullPage: true });
  await open(mobile, 'Create account');
  const email = randomUUID() + '@example.test';
  await fill(mobile, 'Full name', 'Priya');
  await fill(mobile, 'Email address', email);
  await fill(mobile, 'Password', password);
  await button(mobile, 'Create account').click();
  await visible(mobile, '₹0.00');
  const recipient = await button(mobile, 'Copy wallet ID').locator('span').innerText();
  await fits(mobile);
  await mobile.screenshot({ path: 'test-results/mobile-wallet.png', fullPage: true });
  expect(
    (await receiver.cookies()).some(
      c => c.name === 'refreshToken' && c.httpOnly && c.sameSite === 'Strict'
    )
  ).toBe(true);
  expect(await mobile.evaluate(() => document.cookie)).toBe('');
  console.log('PASS mobile registration, cookie and wallet');

  const sender = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await tab(sender);
  await page.goto(base);
  await visible(page, 'Welcome back');
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: 'test-results/sign-in.png' });
  await login(page, base, 'sender@example.test', password);
  await visible(page, '₹500.00');
  await page.screenshot({ path: 'test-results/wallet.png', fullPage: true });
  const second = await tab(sender);
  await Promise.all([page.reload(), second.goto(base)]);
  for (const p of [page, second]) {
    await visible(p, '₹500.00');
    expect(
      await p.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }).includes('eyJ'))
    ).toBe(false);
  }
  await open(second, 'My profile');
  await visible(second, 'This browser');
  console.log('PASS desktop login and two concurrent tab restores');

  const review = async amount => {
    await fill(page, 'Recipient wallet ID', recipient);
    await fill(page, 'Amount', amount);
    await button(page, 'Review payment').click();
    await visible(page, 'Confirm payment');
  };
  for (const [amount, message] of [
    ['501', 'Insufficient funds. Choose a smaller amount.'],
    ['1001', 'This payment was declined by the safety policy.'],
  ]) {
    await review(amount);
    await button(page, 'Confirm and send').click();
    await visible(page, message);
    await button(page, 'Start a new payment').click();
  }
  console.log('PASS insufficient funds and fraud decline');

  await review('10.25');
  await open(second, 'Send money');
  await fill(second, 'Recipient wallet ID', recipient);
  await fill(second, 'Amount', '10.25');
  await button(second, 'Review payment').click();
  await visible(second, 'Confirm payment');
  await db.query(
    "UPDATE request_limits SET hits=120,resets_at=now()+interval '1 minute' WHERE scope='payment'"
  );
  await button(page, 'Confirm and send').click();
  await visible(page, 'Payment pending');
  await expect(page.getByRole('status').filter({ hasText: 'Too many requests' })).toBeVisible();
  await db.query("UPDATE request_limits SET resets_at=now() WHERE scope='payment'");
  let committed = false;
  // Forward to real Express, lose only the response AFTER it commits.
  await page.route(
    '**/api/v1/transfers',
    async route => {
      const res = await route.fetch({ maxRetries: 0 });
      committed = res.status() === 201;
      await route.abort('failed');
    },
    { times: 1 }
  );
  await button(page, 'Retry same payment').click();
  await expect(page.getByText(/No confirmation received/)).toBeVisible({ timeout: 15000 });
  expect(committed).toBe(true);
  await page.reload();
  await visible(page, 'Payment pending');
  await button(page, 'Retry same payment').dblclick();
  await visible(page, 'Payment successful');
  await button(second, 'Confirm and send').click();
  await visible(second, 'Activity changed in another tab. Check your history before sending.');
  await open(page, 'View transaction');
  await visible(page, 'Transaction details');
  await visible(page, '₹10.25');
  await open(page, 'Activity');
  await visible(page, '−₹10.25');
  await open(mobile, 'Notifications');
  await visible(mobile, 'Received ₹10.25');
  await mobile.getByText('Received ₹10.25').click();
  await visible(mobile, 'Transaction details');
  await fits(mobile);
  console.log(
    'PASS 429, lost commit response, reload, double click, history, recipient notification and detail'
  );

  const device = await browser.newContext();
  const other = await tab(device);
  await login(other, base, 'sender@example.test', password);
  await open(page, 'My profile');
  await button(page, 'Revoke').click();
  await expect(button(page, 'Revoke')).toHaveCount(0);
  await button(other, 'Refresh balance').click();
  await visible(other, 'Welcome back');
  await other.reload();
  await visible(other, 'Welcome back');
  await button(page, 'Sign out').click();
  await visible(page, 'Welcome back');
  await visible(second, 'Welcome back');
  await open(mobile, 'Profile');
  const changed = randomUUID();
  await fill(mobile, 'Current password', password);
  await fill(mobile, 'New password', changed);
  await fill(mobile, 'Confirm new password', changed);
  await button(mobile, 'Update password').click();
  await visible(mobile, 'Welcome back');
  await login(mobile, base, email, changed);
  await visible(mobile, '₹10.25');
  expect(errors).toEqual([]);
  console.log('PASS session revocation, cross-tab logout and password replacement');
  await login(page, base, 'sender@example.test', password);
  await open(page, 'Merchant workspace');
  await fill(page, 'Business name', 'Mango Press');
  await button(page, 'Open merchant account').click();
  await fill(page, 'Order reference', 'MANGO-07');
  await fill(page, 'Order amount', '4.25');
  await button(page, 'Create payment link').click();
  const link = page.locator('a[href*="/checkout/"]').first();
  await expect(link).toBeVisible();
  await expect(page.locator('svg title').filter({ hasText: 'Checkout QR code' })).toHaveCount(1);
  await button(mobile, 'Sign out').click();
  await visible(mobile, 'Welcome back');
  const checkoutUrl = await link.getAttribute('href');
  await mobile.goto(checkoutUrl);
  await visible(mobile, 'Welcome back');
  await open(mobile, 'Create account');
  await visible(mobile, 'Create your wallet');
  await open(mobile, 'Sign in');
  // Registration has the same email and password labels. Wait for the new
  // form before filling either field, even on a very fast browser.
  await visible(mobile, 'Welcome back');
  await expect(mobile).toHaveURL(checkoutUrl);
  await fill(mobile, 'Email address', email);
  await fill(mobile, 'Password', changed);
  const authenticated = mobile.waitForResponse(
    r => r.url().endsWith('/api/v1/auth/login') && r.request().method() === 'POST'
  );
  const preview = mobile.waitForResponse(
    r =>
      r.url().endsWith('/api/v1/gateway' + new URL(checkoutUrl).pathname) &&
      r.request().method() === 'GET'
  );
  await button(mobile, 'Sign in').click();
  expect((await authenticated).status()).toBe(200);
  expect((await preview).status()).toBe(200);
  await visible(mobile, 'Mango Press');
  await fits(mobile);
  await mobile.screenshot({ path: 'test-results/checkout.png', fullPage: true });
  await button(mobile, 'Pay ₹4.25 from wallet').click();
  await visible(mobile, 'Order paid');
  await open(mobile, 'Payment receipt');
  await visible(mobile, 'Transaction details');
  await button(page, 'Refresh orders').click();
  await page.getByText('Return funds', { exact: true }).click();
  await fill(page, 'Refund amount', '1.25');
  await button(page, 'Confirm refund').click();
  await visible(page, 'Returned ₹1.25');
  await expect(link).toHaveCount(0);
  await fill(page, 'Order reference', 'MANGO-08');
  await fill(page, 'Order amount', '125');
  await button(page, 'Create payment link').click();
  await expect(link).toBeVisible();
  await expect(page.locator('svg title').filter({ hasText: 'Checkout QR code' })).toHaveCount(1);
  await page.evaluate(() => globalThis.scrollTo(0, 0));
  await page.screenshot({ path: 'test-results/merchant.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await fits(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await mobile.reload();
  await visible(mobile, 'Payment timeline');
  await visible(mobile, 'Partially returned · ₹1.25');
  await mobile.screenshot({ path: 'test-results/timeline.png', fullPage: true });
  const pause = await clip(mobile);
  await pause();
  await open(mobile, 'Overview');
  await pause();
  await open(mobile, 'Add money');
  await fill(mobile, 'Top-up amount', '150');
  await mobile.getByText('Deliver twice', { exact: true }).click();
  await pause();
  await fits(mobile);
  await mobile.route('**/api/v1/operations/topups', async route => {
    if (route.request().method() !== 'POST') {
      await route.continue();
      return;
    }
    const response = await route.fetch({ maxRetries: 0 });
    expect(response.status()).toBe(201);
    await route.abort('failed');
  });
  await button(mobile, 'Simulate ₹150.00 top-up').click();
  await visible(mobile, 'Retry original request');
  await pause();
  await mobile.unroute('**/api/v1/operations/topups');
  await mobile.reload();
  await pause();
  await button(mobile, 'Retry original request').click();
  await visible(mobile, 'Available now ₹157.25');
  await visible(mobile, 'Done');
  await mobile.evaluate(() => globalThis.scrollTo(0, 0));
  await fits(mobile);
  await mobile.screenshot({ path: 'test-results/funding.png', fullPage: true });
  await pause();
  await open(mobile, 'Overview');
  await visible(mobile, '₹157.25');
  await pause(true);
  await mobile.setViewportSize({ width: 1440, height: 900 });
  await mobile.screenshot({ path: 'test-results/customer.png', fullPage: true });
  console.log('PASS timeline and duplicate signed funding across lost confirmation and reload');
  await db.query(
    "INSERT INTO operators(user_id) SELECT id FROM users WHERE email='sender@example.test'"
  );
  await db.query('SELECT reconcile_now()');
  await page.goto(base + '/operator');
  await visible(page, 'Payment investigation');
  await visible(page, 'No outstanding dead letters.');
  await fits(page);
  await page.screenshot({ path: 'test-results/operator.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await fits(page);
  await fill(page, 'Transaction ID', 'bad-id');
  await button(page, 'Search').click();
  await visible(page, 'Enter a valid transaction ID or leave it blank for recent payments.');
  await fill(page, 'Transaction ID', randomUUID());
  await button(page, 'Search').click();
  await visible(page, 'No matching attempts.');
  await button(page, 'Show recent payments').click();
  await expect(page.getByLabel('Transaction ID')).toHaveValue('');
  await fits(page);
  console.log('PASS restricted operator report and reconciliation');
  expect(errors).toEqual([]);
  console.log('PASS merchant onboarding, QR link, checkout, receipt, partial refund and net sales');
}
