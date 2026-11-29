const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');

module.exports = async () => {
  const base = process.env.PORTRAIT_BASE_URL || 'http://localhost:3001';
  const remote = !!process.env.PORTRAIT_BASE_URL;
  const dir = remote ? '/tmp/knock-portrait-deployed' : '/tmp/knock-portrait-gameplay';
  fs.mkdirSync(dir, { recursive: true });
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
    if (remote) {
      if (process.env.PORTRAIT_SHARE_URL) {
        assert.equal(new URL(process.env.PORTRAIT_SHARE_URL).origin, base);
        const shared = await context.request.get(process.env.PORTRAIT_SHARE_URL);
        assert.equal(shared.status(), 200, 'The share link opens without a Vercel login');
      }
      const root = await context.request.get(base, { maxRedirects: 0 });
      assert.equal(root.status(), 307, 'Preview homepage redirects into portrait');
      assert.equal(new URL(root.headers().location, base).pathname, '/portrait');
      for (const pathname of ['/api/black-market/purchase?checkout=1', '/api/season-pass', '/api/cron/welcome-sweep']) {
        const response = await context.request.get(base + pathname);
        assert.equal(response.status(), 503);
        assert.equal((await response.json()).code, 'PORTRAIT_REVIEW_ONLY', 'Hosted preview blocks production APIs');
      }
    }
    const writes = [], errors = [];
    await context.route('**/*', route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin !== base) return route.abort();
      if (url.pathname.startsWith('/api/')) {
        if (request.method() !== 'GET') writes.push(url.pathname);
        if (remote) return route.continue();
        return route.fulfill({ status: 503, json: { error: 'Offline practice' } });
      }
      return route.continue();
    });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(15000);
    const button = name => page.getByRole('button', { name, exact: true });
    const screen = name => page.locator(`[data-screen="${name}"]`);
    const sequence = page.getByRole('region', { name: 'Your five-card order' });
    const shot = name => page.screenshot({ path: `${dir}/${name}.png` });
    const select = async name => {
      await page.getByRole('button', { name: new RegExp(`^${name}, .*View details\\.$`) }).click();
      await page.getByRole('dialog').waitFor();
      await page.getByRole('button', { name: 'Add to sequence', exact: true }).click();
      await page.getByRole('dialog').waitFor({ state: 'detached' });
    };
    const create = async () => {
      await button('Play').click();
      await page.getByRole('button', { name: /VS HOUSE.*Take on the House/ }).click();
      const setup = page.getByRole('dialog', { name: /VS HOUSE/ });
      await setup.waitFor();
      await setup.getByRole('button', { name: /YOUR TICKET TO THE ARENA/ }).waitFor();
      const practice = await setup.getByRole('button', { name: /FREE PRACTICE/ }).boundingBox();
      assert(practice && practice.y >= 0 && practice.y + practice.height <= page.viewportSize().height, 'Practice is reachable without scrolling');
      await shot('play-setup');
      await setup.getByRole('button', { name: /FREE PRACTICE/ }).click();
      await button('Meet your opponent').click();
      await screen('opponent').waitFor();
    };
    await page.goto(base + '/portrait');
    const dailyClaim = page.getByRole('region', { name: 'Daily GoodDollar claim' });
    await dailyClaim.getByRole('button', { name: /SIGN IN TO CLAIM/ }).click();
    await page.getByRole('heading', { name: 'PLAYER PROFILE' }).waitFor();
    await dailyClaim.getByText('Sign in to check and claim your daily GoodDollar.', { exact: true }).waitFor();
    await create();
    await page.getByRole('heading', { name: 'KNOW YOUR RIVAL' }).waitFor();
    await page.getByLabel('KAIRA versus RIVEN').waitFor();
    await page.getByText('Phantom Dodge', { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'KNOW YOUR RIVAL');
    await page.waitForTimeout(850);
    for (const [width, height] of [[390,844], [320,568], [430,932], [1440,1000]]) {
      await page.setViewportSize({ width, height });
      const bounds = await button('Build your order').boundingBox();
      assert(bounds && bounds.y >= 0 && bounds.y + bounds.height <= height, 'Continue is reachable');
      assert(await page.evaluate(() => {
        const main = document.querySelector('main');
        return main.scrollWidth <= main.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth;
      }), `No overflow at ${width}`);
      await shot(`rival-${width}`);
    }
    await page.setViewportSize({ width: 320, height: 568 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    assert.equal(await page.getByLabel('KAIRA versus RIVEN').locator(':scope > div').first().evaluate(el => getComputedStyle(el).animationName), 'none');
    await button('Build your order').click();
    assert.equal(await sequence.getByRole('button').count(), 0, 'New matches start without selected cards');
    assert.equal(await sequence.getByText('Open', { exact: true }).count(), 5);
    assert(await button('Choose 5 more cards').isDisabled());
    await page.getByText('VS RIVEN', { exact: true }).waitFor();
    await shot('empty-hand-320');
    await select('Direct Impact');
    assert.equal(await sequence.getByRole('button').count(), 1);
    assert(await button('Choose 4 more cards').isDisabled());
    await button('Go back').click();
    await screen('opponent').waitFor();
    await button('Build your order').click();
    assert.equal(await sequence.getByRole('button').count(), 1, 'Reviewing the rival preserves your own choice');
    await button('Go back').click();
    await button('Go back').click();
    await button('Choose RIVEN').click();
    await button('Meet your opponent').click();
    await page.getByLabel('RIVEN versus KENJI').waitFor();
    await button('Build your order').click();
    assert.equal(await sequence.getByRole('button').count(), 0, 'Changing fighter clears the old loadout');
    await page.setViewportSize({ width: 390, height: 844 });
    for (const name of ['Direct Impact', 'Guard Stance', 'Mind Game', 'Storm Kick', 'Anticipation']) await select(name);
    assert.equal(await sequence.getByRole('button').count(), 5);
    assert.equal(await page.getByRole('meter', { name: 'Energy used' }).getAttribute('aria-valuenow'), '7');
    await button('Review & lock order').click();
    await page.getByRole('dialog').getByText('Direct Impact', { exact: true }).waitFor();
    await button('Lock order & fight').click();
    await screen('combat').waitFor();
    await button('Pause auto-play').click();
    for (let i = 1; i < 5; i++) {
      await page.getByText(`${i} of 5 clashes resolved`, { exact: true }).waitFor();
      await button('Next clash').click();
    }
    await button('See round result').click();
    await screen('result').waitFor();
    await button('Prepare next round').click();
    assert.equal(await sequence.getByRole('button').count(), 0, 'Next round starts with an empty hand');
    assert.equal(await sequence.getByText('Open', { exact: true }).count(), 5);
    assert(await button('Choose 5 more cards').isDisabled());
    await page.getByText('New round. Choose a fresh five-card sequence.', { exact: true }).waitFor();
    await shot('next-round-empty');
    await button('Go back').click();
    await button('Leave practice').click();
    await button('Profile').click();
    await page.getByRole('button', { name: /EDIT PROFILE/ }).click();
    await page.getByLabel('REDUCED EFFECTS', { exact: false }).check();
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await create();
    assert.equal(await page.getByLabel('RIVEN versus KENJI').locator(':scope > div').first().evaluate(el => getComputedStyle(el).animationName), 'none', 'In-game reduced effects suppresses the reveal animation');
    await button('Build your order').click();
    assert.equal(await sequence.getByRole('button').count(), 0, 'Starting another match resets to an empty hand');
    assert.deepEqual(writes, [], 'Practice never writes live results');
    assert.deepEqual(errors, []);
    console.log('PASS: rival reveal, passive briefing, 320/390/430/1440 layouts, both reduced-motion settings, empty new hands, manual five-card selection, fighter changes, Back preservation, round resolution, next-round hand and match reset.');
    await context.close();
  } finally { await browser.close(); }
};
