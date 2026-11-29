// Real Chromium Web Audio decode/scheduling; all account APIs remain offline.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const base = process.env.PORTRAIT_BASE_URL || 'http://localhost:3001';
(async () => {
  const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true });
  let page;
  const errors = [], failedAssets = [];
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
    // Test one compiled page; unrelated dev-server refresh messages must not
    // reload the document in the middle of an audio sequence.
    await context.routeWebSocket('**/_next/**', socket => socket.close());
    await context.addInitScript(() => {
      window.arenaEvents = [];
      window.touchEvents = [];
      window.audioMasters = [];
      const oscillatorStart = OscillatorNode.prototype.start;
      OscillatorNode.prototype.start = function (at = 0) { window.touchEvents.push({ at }); return oscillatorStart.call(this, at); };
      const connect = AudioNode.prototype.connect;
      AudioNode.prototype.connect = function (destination, ...args) {
        if (this instanceof GainNode && destination instanceof AudioDestinationNode) window.audioMasters.push(this);
        return connect.call(this, destination, ...args);
      };
      const bytes = new WeakMap(), buffers = new WeakMap();
      const read = Response.prototype.arrayBuffer;
      Response.prototype.arrayBuffer = async function () { const data = await read.call(this); bytes.set(data, this.url.split('/').pop()); return data; };
      const decode = AudioContext.prototype.decodeAudioData;
      AudioContext.prototype.decodeAudioData = async function (data) { const name = bytes.get(data), buffer = await decode.call(this, data); buffers.set(buffer, name); return buffer; };
      const start = AudioBufferSourceNode.prototype.start, stop = AudioBufferSourceNode.prototype.stop;
      AudioBufferSourceNode.prototype.start = function (at = 0) { window.arenaEvents.push({ type: 'start', name: buffers.get(this.buffer), loop: this.loop, at }); return start.call(this, at); };
      AudioBufferSourceNode.prototype.stop = function (at = 0) { window.arenaEvents.push({ type: 'stop', name: buffers.get(this.buffer), at }); return stop.call(this, at); };
    });
    let delayVoice = false;
    await context.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== base) return route.abort();
      if (url.pathname.startsWith('/api/')) return route.fulfill({ status: 503, json: { error: 'Offline practice' } });
      if (delayVoice && url.pathname.endsWith('voice-elara.mp3')) await new Promise(resolve => setTimeout(resolve, 800));
      return route.continue();
    });
    page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    page.on('requestfailed', request => { if (request.url().startsWith(base + '/_next/') || request.url().includes('/portrait/sounds/')) failedAssets.push({ url: request.url(), error: request.failure()?.errorText }); });
    const button = name => page.getByRole('button', { name, exact: true });
    const events = () => page.evaluate(() => window.arenaEvents);
    const reset = () => page.evaluate(() => { window.arenaEvents = []; });
    const waitVoice = name => page.waitForFunction(name => window.arenaEvents.some(e => e.type === 'start' && e.name === `voice-${name}.mp3`), name);
    const enter = async () => {
      await button('Play').click();
      await page.getByRole('button', { name: /VS HOUSE.*Take on/ }).click();
      await page.getByRole('button', { name: /FREE PRACTICE/ }).click();
      await page.locator('[data-screen="fighter"]').waitFor();
    };
    await page.goto(base + '/portrait', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.getByRole('heading', { name: 'ENTER THE ARENA' }).waitFor();
    assert.deepEqual(await events(), [], 'No arena autoplay');
    await page.getByRole('heading', { name: 'ENTER THE ARENA' }).tap();
    await page.waitForFunction(() => window.arenaEvents.some(e => e.type === 'start' && e.name === 'welcome-anime-v1.mp3' && e.loop));
    assert.equal(await page.evaluate(() => window.touchEvents.length), 0, 'Background touches unlock welcome music without a button cue');
    // Pointer feedback happens on contact, before release / click, exactly once.
    const box = await button('Play').boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    assert.equal(await page.evaluate(() => window.touchEvents.length), 2, 'Touch immediately schedules the two-tone cue');
    await page.mouse.up();
    assert.equal(await page.evaluate(() => window.touchEvents.length), 2, 'Click does not duplicate pointer feedback');
    await button('Go back').click();
    const beforeKey = await page.evaluate(() => window.touchEvents.length);
    await button('Play').focus(); await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(() => window.touchEvents.length), beforeKey + 2, 'Keyboard activation gets one cue');
    await button('Go back').click();
    await page.evaluate(() => { localStorage.setItem('ao-sound', JSON.stringify({muted:false,volume:.25})); window.dispatchEvent(new Event('ao-sound-change')); });
    await page.waitForTimeout(120);
    assert(await page.evaluate(() => window.audioMasters.length === 1 && Math.abs(window.audioMasters[0].gain.value - .25) < .001), 'All portrait audio uses one volume-controlled master');
    await page.evaluate(() => { localStorage.setItem('ao-sound', JSON.stringify({muted:false,volume:1})); window.dispatchEvent(new Event('ao-sound-change')); });
    await enter(); await waitVoice('choose');
    // CDN requests finish independently; the longer music file may decode
    // after the short announcement on a cold production connection.
    await page.waitForFunction(() => window.arenaEvents.some(e => e.type === 'start' && e.name === 'arena-pulse.mp3' && e.loop));
    assert((await events()).some(e => e.name === 'arena-pulse.mp3' && e.loop), 'Electronic music loops');
    for (const name of ['KENJI', 'RIVEN', 'ZANE']) {
      await reset(); await button(`Choose ${name}`).click(); await waitVoice(name.toLowerCase());
    }
    await reset(); delayVoice = true;
    await button('Choose ELARA').click(); await page.waitForTimeout(220);
    await button('Choose KAIRA').click(); await waitVoice('kaira'); await page.waitForTimeout(900);
    assert(!(await events()).some(e => e.type === 'start' && e.name === 'voice-elara.mp3'), 'Late decode never speaks a stale choice');
    delayVoice = false;
    await reset(); await button('Choose ELARA').click(); await waitVoice('elara');
    await button('Choose KAIRA').click(); await waitVoice('kaira');
    await reset(); await button('Meet your opponent').click(); await waitVoice('versus');
    const voices = (await events()).filter(e => e.type === 'start' && e.name.startsWith('voice-'));
    assert.deepEqual(voices.map(e => e.name), ['voice-kaira.mp3','voice-versus.mp3','voice-riven.mp3']);
    assert(voices[0].at < voices[1].at && voices[1].at < voices[2].at, 'Names play in sequence');
    await button('Build your order').click();
    assert((await events()).some(e => e.type === 'stop' && e.name === 'arena-pulse.mp3'), 'Music ends before card selection');
    assert((await events()).some(e => e.type === 'stop' && e.name === 'voice-riven.mp3'), 'Leaving cancels queued speech');
    await button('Go back').click(); await waitVoice('versus');
    await reset();
    await page.evaluate(() => { localStorage.setItem('ao-sound', JSON.stringify({muted:true,volume:1})); window.dispatchEvent(new Event('ao-sound-change')); });
    await page.waitForTimeout(100);
    assert(await page.evaluate(() => window.audioMasters[0].gain.value < .002), 'Mute silences taps, voices and effects at the master');
    assert((await events()).some(e => e.type === 'stop' && e.name === 'arena-pulse.mp3'), 'Mute stops background music');
    await reset(); await button('Build your order').click(); await button('Go back').click(); await page.waitForTimeout(500);
    assert(!(await events()).some(e => e.type === 'start'), 'Muted reveal stays silent');
    assert.deepEqual(errors, []);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.getByRole('heading', { name: 'ENTER THE ARENA' }).waitFor();
    await button('Play').click(); await page.waitForTimeout(300);
    assert.deepEqual(await events(), [], 'Saved mute survives reload');
    assert.equal(await page.evaluate(() => window.touchEvents.length), 0, 'Saved mute also silences touch cues');
    console.log('PASS: welcome theme, immediate touch and keyboard feedback, no duplicate cue, shared volume, fighter names, ordered versus, loop, late-load cancellation, advance cancellation, saved mute and no autoplay. Headless audio scheduling only; physical listening remains a user review.');
  } catch (error) {
    console.error({ errors, failedAssets, screen: await page?.locator('body').innerText().catch(() => 'Unavailable') });
    await page?.screenshot({ path: '/tmp/portrait-audio-failure.png' }).catch(() => {});
    throw error;
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
