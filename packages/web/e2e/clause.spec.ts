/**
 * Clause in a real browser, against the real stack. Every test uses a fresh browser context, so every sandbox run
 * gets a fresh throwaway agent key (no shared state between tests). Money is the local test token only.
 */
import { expect, test, type Page } from '@playwright/test';

async function freshSandbox(page: Page) {
  await page.goto('/#/sandbox');
  await expect(page.getByRole('heading', { name: 'Kill the seller. Watch the refund land.' })).toBeVisible();
  await page.getByRole('button', { name: /into escrow/ }).click();
  await expect(page.getByRole('button', { name: 'Run 10 paid calls' })).toBeEnabled();
}

test.describe('home & navigation', () => {
  test('the home page sells the product and every link works', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Pay for answers.');
    await expect(page.getByText('Crypto wallet needed')).toBeVisible();
    await expect(page.locator('.mode-chip')).toHaveText(/Local chain/);
    const nav = page.getByRole('navigation', { name: 'Primary' });
    await nav.getByRole('link', { name: 'APIs' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Protected APIs');
    await nav.getByRole('link', { name: 'How it works' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toContainText("An agent's money is gone");
    await nav.getByRole('link', { name: 'Developers' }).click();
    for (const [label, heading] of [
      ['Live demo →', 'Kill the seller. Watch the refund land.'],
      ['Rule tester →', 'Edit any of the 41 bytes. Watch the verdict flip.'],
      ['Verify on-chain →', 'Check a call against the chain yourself.'],
      ['Seller console →', 'Offer refunds your buyers can verify.'],
    ]) {
      await page.goto('/#/developers');
      await page.getByRole('link', { name: label }).click();
      await expect(page.getByRole('heading', { level: 1 })).toContainText(heading);
    }
    await expect(page.getByText('Gateway online')).toBeVisible();
  });

  test('illustrative loss calculator updates and is labelled as illustrative', async ({ page }) => {
    await page.goto('/#/how-it-works');
    await expect(page.getByText('An illustrative scenario, not customer data.')).toBeVisible();
    await expect(page.getByText('$100/mo')).toBeVisible(); // 1,000,000 × 1% × $0.01
    await page.getByLabel('Failure rate (%)').fill('2');
    await expect(page.getByText('$200/mo')).toBeVisible();
  });

  test('unknown routes show a not-found page with a way back', async ({ page }) => {
    await page.goto('/#/does-not-exist');
    await expect(page.getByRole('heading', { name: 'Not found' })).toBeVisible();
    await page.getByRole('link', { name: 'Back to home' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Pay for answers.');
  });
});

test.describe('product: sign up → API key → protected calls → refund in the dashboard', () => {
  test('a new customer with no wallet gets a key, a paid call, and an automatic refund', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('link', { name: /Get started/ }).first().click();
    await page.getByLabel('Your name or project').fill('E2E Bot');
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByTestId('api-key')).toHaveText(/^ck_test_[0-9a-f]{48}$/);
    const apiKey = (await page.getByTestId('api-key').textContent())!;
    await page.getByRole('button', { name: /saved it/ }).click();

    await page.getByRole('button', { name: '1. Call the exchange-rate API' }).click();
    await expect(page.locator('.result[data-outcome="paid"]')).toBeVisible({ timeout: 30_000 });
    await page.getByRole('button', { name: '2. Call it while the API is down' }).click();
    await expect(page.locator('.result[data-outcome="refunded"]')).toBeVisible({ timeout: 30_000 });

    await page.getByRole('button', { name: 'Go to my dashboard' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Hi, E2E Bot');
    await expect(page.getByTestId('call-list').locator('li[data-outcome="paid"]')).toHaveCount(1);
    await expect(page.getByTestId('call-list').locator('li[data-outcome="refunded"]')).toHaveCount(1);

    // The same key works from any tool, outside the browser session.
    const r = await page.request.get(`/v1/protected/${await page.evaluate(async () => (await (await fetch('/v1/config')).json()).demo.services.fxLive)}?pair=USDNGN`, {
      headers: { authorization: `Bearer ${apiKey}` },
    });
    expect(r.status()).toBe(200);
    expect(r.headers()['x-pennyhound-outcome']).toBe('paid');

    // Sign out, sign back in with the key.
    await page.getByRole('link', { name: 'Settings' }).click();
    await page.getByRole('button', { name: 'Sign out' }).last().click();
    await page.goto('/#/signin');
    await page.getByLabel('API key').fill(apiKey);
    await page.getByRole('button', { name: 'Sign in with key' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Hi, E2E Bot');
  });

  test('the app is gated: signed-out visitors are sent to sign in', async ({ page }) => {
    await page.goto('/#/app/calls');
    await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
  });
});

test.describe('sandbox → receipt → verify (flagship)', () => {
  test('10 paid calls, seller killed at 6: 5 paid, 5 refunded, and the refund verifies on-chain', async ({ page }) => {
    await freshSandbox(page);
    await page.getByRole('button', { name: 'Run 10 paid calls' }).click();
    await expect(page.locator('.card-head .pill.pay')).toHaveText('5 paid', { timeout: 90_000 });
    await expect(page.locator('.card-head .pill.refund')).toHaveText('5 refunded');
    await expect(page.getByText('seller API killed here', { exact: false })).toBeVisible();
    await expect(page.getByText('Refund landed with zero human action.')).toBeVisible();

    await page.getByRole('link', { name: 'Open refund receipt →' }).click();
    await expect(page.locator('.verdict h2').first()).toContainText('Refunded');
    await expect(page.getByLabel('Call lifecycle')).toContainText('Refund confirmed');

    await page.getByRole('link', { name: 'Verify on-chain →' }).click();
    await expect(page.getByRole('heading', { name: /On-chain state: refunded/ })).toBeVisible({ timeout: 60_000 });
    await expect(page.locator('.check.fail')).toHaveCount(0);
    await expect(page.getByText('Seller was not paid')).toBeVisible();
    await expect(page.getByText('Evaluated by a TapeOut processor')).toBeVisible();
  });

  test('a drifting seller is disputed and the on-chain circuit refunds; verification replays the verdict', async ({ page }) => {
    await freshSandbox(page);
    await page.getByLabel('Kill the seller automatically at call 6').uncheck();
    await page.getByLabel('Or make it misbehave').selectOption('drift');
    await page.getByRole('button', { name: 'Run 10 paid calls' }).click();
    await expect(page.locator('.card-head .pill.refund')).toHaveText('10 refunded', { timeout: 90_000 });
    await page.getByRole('link', { name: 'Receipt for call 1', exact: true }).click();
    await expect(page.locator('.verdict h2').first()).toHaveText('Refunded: the circuit returned 0');
    await page.getByRole('link', { name: 'Verify on-chain →' }).click();
    await expect(page.getByText('Circuit ran on-chain')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText('TAP-02 netlist agrees (in your browser)')).toBeVisible();
    await expect(page.locator('.check.fail')).toHaveCount(0);
  });

  test('an unfunded agent is refused before anything is charged', async ({ page }) => {
    await page.goto('/#/sandbox');
    await expect(page.getByRole('button', { name: 'Run 10 paid calls' })).toBeDisabled();
    await expect(page.getByText('Deposit first')).toBeVisible();
  });
});

test.describe('rule tester', () => {
  test('flipping statusOK flips the verdict; all evaluators agree; on-chain preview agrees', async ({ page }) => {
    await page.goto('/#/rules');
    await expect(page.locator('section.verdict .big')).toHaveText('1');
    await page.getByLabel('Bits of byte 28, most significant first').getByTitle(/^bit 0 /).click();
    await expect(page.locator('section.verdict .big')).toHaveText('0');
    await expect(page.getByText('DISAGREES')).toHaveCount(0);
    await page.getByRole('button', { name: 'previewVerdict()' }).click();
    await expect(page.getByText(/agrees/).nth(4)).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText('DISAGREES')).toHaveCount(0);
    await page.getByRole('button', { name: 'Reset to a paying example' }).click();
    await expect(page.locator('section.verdict .big')).toHaveText('1');
  });

  test('invalid hex is rejected with a message and the last valid input stays in use', async ({ page }) => {
    await page.goto('/#/rules');
    const box = page.getByLabel('Raw hex');
    await box.fill('0x1234');
    await box.blur();
    await expect(page.getByRole('alert')).toContainText('exactly 41 bytes');
    await box.fill('zz');
    await box.blur();
    await expect(page.getByRole('alert')).toContainText('Not valid hex');
    await expect(page.locator('section.verdict .big')).toHaveText('1');
  });
});

test.describe('verify page', () => {
  test('rejects malformed input and an unknown call', async ({ page }) => {
    await page.goto('/#/verify');
    await page.getByLabel('Call ID or transaction hash').fill('0x123');
    await page.getByRole('button', { name: 'Verify on-chain' }).click();
    await expect(page.getByRole('alert')).toContainText('64 hex characters');
    await page.getByLabel('Call ID or transaction hash').fill('0x' + 'ab'.repeat(32));
    await page.getByRole('button', { name: 'Verify on-chain' }).click();
    await expect(page.getByText('No escrow transaction mentions this call ID on this chain.')).toBeVisible({ timeout: 60_000 });
  });
});

test.describe('seller console & badge', () => {
  test('register a service without a wallet, then check its badge against the chain', async ({ page }) => {
    await page.goto('/#/sellers');
    await page.getByRole('button', { name: /Fill with a working example/ }).click();
    const name = `E2E feed ${Date.now()}`;
    await page.getByLabel('Service name').fill(name);
    await page.getByRole('button', { name: 'Register on-chain (no wallet)' }).click();
    await expect(page.getByText('Registered! Show the badge')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText('Recent calls')).toBeVisible();
    await page.getByRole('link', { name: /Public badge page/ }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(name);
    await page.getByRole('button', { name: 'Check the badge against the chain' }).click();
    await expect(page.locator('.check.pass').first()).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('.check.fail')).toHaveCount(0);
    await expect(page.getByText('It is not an audit, a certification')).toBeVisible();
  });

  test('registration form explains what is missing', async ({ page }) => {
    await page.goto('/#/sellers');
    await expect(page.getByText(/Still needed: name/)).toBeVisible();
    await expect(page.getByRole('button', { name: /Register on-chain/ })).toBeDisabled();
  });
});

test.describe('responsive', () => {
  test.use({ viewport: { width: 375, height: 812 } });
  for (const route of ['/', '/#/how-it-works', '/#/get-started', '/#/apis', '/#/sandbox', '/#/rules', '/#/verify', '/#/sellers', '/#/badge/2']) {
    test(`no horizontal overflow at 375 px: ${route}`, async ({ page }) => {
      await page.goto(route);
      await page.waitForTimeout(800);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBeLessThanOrEqual(1);
    });
  }
});
