const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');

module.exports = async () => {
  const base = process.env.PORTRAIT_BASE_URL || 'http://localhost:3001';
  const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 320, height: 568 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
    await context.addInitScript(() => {
      window.audioCalls = []; window.orientationLocks = [];
      HTMLMediaElement.prototype.play = function () { window.audioCalls.push(this.src); return Promise.resolve(); };
      if (screen.orientation) Object.defineProperty(screen.orientation, 'lock', { configurable: true, value: async mode => window.orientationLocks.push(mode) });
    });
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== base) return route.abort();
      if (url.pathname.startsWith('/api/')) return route.fulfill({ status: 503, json: { error: 'Offline UI check' } });
      return route.continue();
    });
    const page = await context.newPage(), errors = [];
    page.on('pageerror', e => errors.push(e.message));
    const button = name => page.getByRole('button', { name, exact: true });
    const taps = () => page.evaluate(() => window.audioCalls.filter(src => decodeURI(src).endsWith('/portrait/sounds/arcade-tap.wav')).length);
    await page.goto(base + '/portrait');
    await page.getByRole('heading', { name: 'ENTER THE ARENA' }).waitFor();
    assert.equal(await taps(), 0, 'No sound before user interaction');
    await button('Play').click(); assert.equal(await taps(), 1, 'A button tap plays exactly one sound');
    fs.mkdirSync('/tmp/knock-portrait-interactions', { recursive: true });
    for (const [width, height] of [[320,568], [390,844]]) {
      await page.setViewportSize({ width, height });
      await page.screenshot({ path: `/tmp/knock-portrait-interactions/modes-${width}.png` });
      for (const [name, label] of [[/VS HOUSE.*Take on/, 'house'], [/RANKED.*Compete/, 'ranked'], [/PRIVATE MATCH.*Bring/, 'private']]) {
        const tile = page.getByRole('button', { name });
        const box = await tile.boundingBox();
        assert(box && box.y >= 0 && box.y + box.height <= height - 60, 'All mode tiles fit above navigation');
        const before = await taps(); await tile.click();
        assert.equal(await taps(), before + 1, 'Mode opens with one tap sound');
        const dialog = page.getByRole('dialog'); await dialog.waitFor();
        assert.notEqual(await dialog.evaluate(el => getComputedStyle(el).animationName), 'none');
        await page.waitForTimeout(350);
        const action = await dialog.getByRole('button', { name: 'SIGN IN TO PLAY', exact: true }).boundingBox();
        assert(action && action.y >= 0 && action.y + action.height <= height, 'Next action is visible without scrolling');
        await page.screenshot({ path: `/tmp/knock-portrait-interactions/${label}-${width}.png` });
        if (label === 'house') {
          const beforeDisabled = await taps();
          await dialog.getByRole('button', { name: 'HARD', exact: true }).evaluate(el => el.click());
          assert.equal(await taps(), beforeDisabled, 'Disabled choices are silent');
        }
        const beforeScroll = await taps();
        await dialog.locator('div').first().evaluate(el => el.scrollTop = 100);
        assert.equal(await taps(), beforeScroll, 'Scrolling is silent');
        await page.keyboard.press('Escape'); await dialog.waitFor({ state: 'detached' });
        assert(await tile.evaluate(el => el === document.activeElement), 'Closing restores mode focus');
      }
    }
    await page.goto(base + '/portrait#settings');
    const sound = page.getByLabel('GAME SOUND', { exact: false });
    await sound.uncheck(); const muted = await taps();
    await button('Home').click(); await button('Play').click();
    assert.equal(await taps(), muted, 'Muted navigation is silent');
    await page.reload(); await page.getByRole('heading', { name: 'CREATE MATCH' }).waitFor();
    await page.getByRole('button', { name: /VS HOUSE.*Take on/ }).click();
    assert.equal(await taps(), 0, 'Mute survives reload');
    await page.keyboard.press('Escape');
    await page.goto(base + '/portrait#settings'); await sound.check();
    await page.getByLabel('REDUCED EFFECTS', { exact: false }).check();
    await button('Play').click(); await page.getByRole('button', { name: /VS HOUSE.*Take on/ }).click();
    assert.equal(await page.getByRole('dialog').evaluate(el => getComputedStyle(el).animationName), 'none');
    assert(await taps() > 0, 'Unmuting restores tap audio');
    assert.deepEqual(await page.evaluate(() => window.orientationLocks), [], 'Audio never forces landscape');
    assert.deepEqual(errors, []);
    console.log('PASS: mode dialogs and fixed actions at 320/390; tap audio, mute/reload, silent disabled controls, focus return, reduced motion and no landscape lock. Audio playback instrumented; no live writes.');
  } finally { await browser.close(); }
};
