// Hosted preview smoke check. Synthetic wallet; transactions are rejected.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');

(async () => {
  const base = process.env.PORTRAIT_BASE_URL;
  assert(base && new URL(base).protocol === 'https:');
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true });
  try {
    const context = await browser.newContext({ userAgent: 'MiniPay portrait deployment test', viewport: { width: 360, height: 640 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
    if (process.env.PORTRAIT_SHARE_URL) {
      assert.equal(new URL(process.env.PORTRAIT_SHARE_URL).origin, base);
      assert.equal((await context.request.get(process.env.PORTRAIT_SHARE_URL)).status(), 200);
    }
    await context.addInitScript(() => {
      window.previewSends = 0;
      window.ethereum = {
        isMiniPay: true, on() {}, removeListener() {},
        async request({ method }) {
          if (method === 'eth_accounts' || method === 'eth_requestAccounts') return ['0x1111111111111111111111111111111111111111'];
          if (method === 'eth_chainId') return '0xa4ec';
          if (method === 'eth_sendTransaction') window.previewSends++;
          throw new Error('Wallet operations disabled by the deployment test');
        },
      };
    });
    await context.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(base + '/portrait');
    await page.getByRole('group', { name: 'Wallet balances' }).waitFor();
    assert(!/SIGN IN|WEB3AUTH|GOODDOLLAR|G\$|CELO/i.test(await page.locator('[data-portrait-preview]').innerText()));
    fs.mkdirSync('/tmp/knock-portrait-deployed', { recursive: true });
    await page.screenshot({ path: '/tmp/knock-portrait-deployed/minipay-home-360.png' });
    await page.getByRole('button', { name: 'Cards', exact: true }).click();
    await page.getByRole('button', { name: 'EXPLORE BLACK MARKET', exact: true }).click();
    await page.getByRole('button', { name: 'Inspect RKO', exact: true }).click();
    await page.getByText('Purchases and account changes are disabled in this preview.', { exact: true }).waitFor();
    assert(await page.getByRole('button', { name: 'BUY WITH USDT', exact: true }).isDisabled());
    assert.equal(await page.evaluate(() => window.previewSends), 0);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.deepEqual(errors, []);
    console.log('PASS: deployed MiniPay portrait loads upright, automatically connects the synthetic wallet, hides web currency/sign-in controls, and blocks purchases. No physical-device or real-wallet transaction test was performed.');
    await context.close();
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
