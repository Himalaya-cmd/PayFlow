// A read-only operator created just for this local browser check.
import { chromium, expect } from '../frontend/node_modules/@playwright/test/index.mjs';
import { randomUUID, createHash, X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

export async function inspectLab({ api, sql, invoke }) {
  assert.equal(invoke(['exec', '-T', 'api', 'printenv', 'PAYFLOW_DISPOSABLE']), 'payflow-m6-drill');
  const report = JSON.parse(readFileSync('results/latest.json', 'utf8'));
  assert.ok(report.finishedAt && report.scenarios.length === 9 && report.benchmarks.length === 2);
  const cert = new X509Certificate(readFileSync('secrets/cert'));
  const fingerprint = createHash('sha256')
    .update(cert.publicKey.export({ format: 'der', type: 'spki' }))
    .digest('base64');
  const browser = await chromium.launch({
    args: ['--ignore-certificate-errors-spki-list=' + fingerprint],
    channel: process.env.PAYFLOW_BROWSER || 'chrome',
    headless: true,
  });
  const email = randomUUID() + '@example.test';
  const password = randomUUID();
  let granted = false;
  try {
    const account = await api('auth/register', { email, password, fullName: 'Drill' });
    assert.equal(account.status, 201);
    assert.equal((await api('operator', undefined, account.body.accessToken)).status, 403);
    sql(`INSERT INTO operators(user_id) SELECT id FROM users WHERE email='${email}'`);
    granted = true;
    const { body } = await api('operator', undefined, account.body.accessToken);
    assert.equal(body.canReplay, false);
    assert.deepEqual(body.lab, report);
    const page = await browser.newPage({ viewport: { width: 1480, height: 1050 } });
    page.setDefaultTimeout(30000);
    await page.goto('https://localhost:8443');
    await page.getByLabel('Email address', { exact: true }).fill(email);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.getByRole('link', { name: 'Operations', exact: true }).click();
    await expect(page.getByText('Payment Reliability Lab', { exact: true })).toBeVisible();
    await expect(page.getByText('Terminated relay', { exact: true })).toBeVisible();
    await page.screenshot({ path: 'results/reliability.png' });
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      true
    );
    console.log('Verified local report against the restricted API, desktop and mobile browser');
  } finally {
    if (granted)
      sql(`DELETE FROM operators WHERE user_id=(SELECT id FROM users WHERE email='${email}')`);
    await browser.close();
  }
}
