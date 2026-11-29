// Isolated tutorial journey: local UI and combat only, with every API request mocked.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const BASE = 'http://localhost:3001';
(async () => {
  const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
    await context.addInitScript(() => localStorage.setItem('ao-sound', JSON.stringify({ muted: true, volume: .5 })));
    const writes = [];
    await context.route('**/*', route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin !== BASE) return route.abort();
      if (url.pathname.startsWith('/api/')) {
        if (request.method() !== 'GET') writes.push(url.pathname);
        return route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"Offline test"}' });
      }
      return route.continue();
    });
    const page = await context.newPage(), errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const button = name => page.getByRole('button', { name, exact: true });
    const dialog = page.getByRole('dialog');
    fs.mkdirSync('/tmp/ao-learn', { recursive: true });
    await page.goto(BASE + '/portrait');
    const entry = page.getByRole('button', { name: /Learn the art of the order/ });
    await entry.click();
    await page.getByRole('heading', { name: 'READ. COUNTER. WIN.' }).waitFor();
    const initialWrites = writes.length;
    for (const [width, height] of [[320,568], [390,844], [430,932], [1024,768]]) {
      await page.setViewportSize({ width, height });
      assert(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth), `No dialog overflow at ${width}`);
      assert(await dialog.locator('div').evaluateAll(nodes => nodes.every(el => el.scrollWidth <= el.clientWidth + 1)), `No content overflow at ${width}`);
      const box = await button('Next challenge').boundingBox();
      assert(box && box.y >= 0 && box.y + box.height <= height, 'Footer remains visible');
      await page.waitForTimeout(400);
      await page.screenshot({ path: `/tmp/ao-learn/start-${width}.png` });
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await button('Choose Direct Impact').click();
    await page.getByRole('status').filter({ hasText: 'Same type!' }).waitFor();
    assert(await button('Next challenge').isDisabled(), 'Incorrect answers do not advance');
    await button('Choose Guard Stance').click();
    await button('Next challenge').click();
    await button('Choose Mind Game').click();
    await button('Next challenge').click();
    await button('Choose Direct Impact').click();
    await button('Discover the exceptions').click();
    await page.getByRole('heading', { name: 'SAME TYPE. NOW WHAT?' }).waitFor();
    await button('Choose Power Punch').click();
    await page.getByRole('status').filter({ hasText: 'priority is only 1' }).waitFor();
    assert(await button('Next challenge').isDisabled());
    await button('Choose Direct Impact').click();
    await button('Next challenge').click();
    await button('Choose Mind Game').click();
    await page.getByRole('status').filter({ hasText: 'no escape effect' }).waitFor();
    await button('Choose Evasion').click();
    await page.getByRole('status').filter({ hasText: 'No knock for either side' }).waitFor();
    await page.waitForTimeout(400);
    await page.screenshot({ path: '/tmp/ao-learn/evasion.png' });
    await button('Build your order').click();
    assert(await button('Lock & watch your order').isDisabled());
    for (const name of ['Power Punch, 3', 'Storm Kick, 2', 'Mind Game, 2', 'Pressure Advance, 2']) await button(`Add ${name} energy`).click();
    await button('Remove Storm Kick, 2 energy').click();
    assert.equal(await page.getByRole('meter').getAttribute('aria-valuenow'), '7');
    await button('Add Storm Kick, 2 energy').click();
    await button('Add Reversal Edge, 3 energy').click();
    await page.getByRole('status').filter({ hasText: 'Only 1 energy left' }).waitFor();
    assert.equal(await page.getByRole('meter').getAttribute('aria-valuenow'), '9');
    assert(await button('Lock & watch your order').isDisabled());
    await button('Add Direct Impact, 1 energy').click();
    assert.equal(await page.getByRole('meter').getAttribute('aria-valuenow'), '10');
    await button('Add Evasion, 1 energy').click();
    await page.getByRole('status').filter({ hasText: 'Five moves ready' }).waitFor();
    assert.equal(await page.getByRole('meter').getAttribute('aria-valuenow'), '10');
    await page.waitForTimeout(400);
    await page.screenshot({ path: '/tmp/ao-learn/order.png' });
    await button('Lock & watch your order').click();
    for (let i = 1; i <= 5; i++) {
      await page.locator('[data-clash-state="settled"]').waitFor();
      assert.equal(await dialog.locator('[aria-label="Clash progress"] > span[data-done="true"]').count(), i);
      if (i === 1) {
        await page.waitForTimeout(400);
        await page.screenshot({ path: '/tmp/ao-learn/clash.png' });
      }
      await button(i === 5 ? 'See what you learned' : 'Next clash').click();
    }
    await page.getByRole('heading', { name: 'YOU KNOW THE ORDER.' }).waitFor();
    await page.waitForTimeout(400);
    await page.screenshot({ path: '/tmp/ao-learn/complete.png' });
    assert.equal(writes.length, initialWrites, 'Tutorial causes no API writes');
    await button('Replay training').click();
    await page.getByRole('heading', { name: 'READ. COUNTER. WIN.' }).waitFor();
    assert(await button('Next challenge').isDisabled(), 'Replay resets challenges');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await button('Choose Guard Stance').click();
    await page.getByRole('status').filter({ hasText: 'You found the type advantage' }).waitFor();
    assert(await dialog.locator('*').evaluateAll(nodes => nodes.every(node => getComputedStyle(node).animationName === 'none')), 'Reduced motion removes animations');
    await button('Close training').focus();
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press('Tab');
      assert(await dialog.evaluate(el => el.contains(document.activeElement)), 'Focus stays in the dialog');
    }
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    assert(await entry.evaluate(el => el === document.activeElement), 'Closing restores the launch control');
    await entry.click();
    await button('Choose Guard Stance').click();
    await button('Next challenge').click();
    await button('Choose Mind Game').click();
    await button('Next challenge').click();
    await button('Choose Direct Impact').click();
    await button('Discover the exceptions').click();
    await button('Choose Direct Impact').click();
    await button('Next challenge').click();
    await button('Choose Evasion').click();
    await button('Build your order').click();
    for (const name of ['Direct Impact, 1', 'Guard Stance, 1', 'Mind Game, 2', 'Storm Kick, 2', 'Evasion, 1']) await button(`Add ${name} energy`).click();
    await button('Lock & watch your order').click();
    for (let i = 1; i <= 5; i++) await button(i === 5 ? 'See what you learned' : 'Next clash').click();
    await button('Enter free practice').click();
    await button('Meet your opponent').click();
    await button('Build your order').click();
    for (const name of ['Direct Impact', 'Guard Stance', 'Mind Game', 'Storm Kick', 'Anticipation']) {
      await page.getByRole('button', { name: new RegExp('^' + name + ',') }).click();
      await button('Add to sequence').click();
    }
    await button('Review & lock order').click();
    await button('Lock order & fight').click();
    await page.locator('[data-clash-state]').waitFor();
    assert.equal(await page.locator('[data-fighter-scene="true"]').count(), 0, 'Normal practice retains card clashes');
    await button('Pause auto-play').click();
    await button('PRACTICE').click();
    await page.getByRole('heading', { name: 'READ. COUNTER. WIN.' }).waitFor();
    await button('Close training').click();
    await page.locator('[data-clash-state]').waitFor();
    assert.equal(writes.length, initialWrites, 'Training and practice require no API writes');
    assert.deepEqual(errors, [], 'No browser errors');
    console.log('PASS: five challenges, mistakes/retries, deck edits, capacity, five real clashes, completion/replay, practice entry/card clashes, in-match help, focus, reduced motion, 4 viewport sizes; no writes.');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
