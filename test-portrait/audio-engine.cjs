// Real Chrome/Web Audio, served entirely from local files through Playwright.
// Does not need a Next dev server, a wallet, or network access.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const ts = require('typescript');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
    await context.addInitScript(() => {
      window.starts = []; window.tones = []; window.masters = [];
      const bytes = new WeakMap(), buffers = new WeakMap();
      const read = Response.prototype.arrayBuffer;
      Response.prototype.arrayBuffer = async function () { const data = await read.call(this); bytes.set(data, this.url.split('/').pop()); return data; };
      const decode = AudioContext.prototype.decodeAudioData;
      AudioContext.prototype.decodeAudioData = async function (data) { const name = bytes.get(data), buffer = await decode.call(this, data); buffers.set(buffer, name); return buffer; };
      const start = AudioBufferSourceNode.prototype.start;
      AudioBufferSourceNode.prototype.start = function (at = 0) { window.starts.push({ name: buffers.get(this.buffer), loop: this.loop }); return start.call(this, at); };
      const tone = OscillatorNode.prototype.start;
      OscillatorNode.prototype.start = function (at = 0) { window.tones.push(at); return tone.call(this, at); };
      const connect = AudioNode.prototype.connect;
      AudioNode.prototype.connect = function (destination, ...args) {
        if (this instanceof GainNode && destination instanceof AudioDestinationNode) window.masters.push(this);
        return connect.call(this, destination, ...args);
      };
    });
    let delayBattle = false;
    await context.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== 'http://audio.test') return route.abort();
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: `
        <button id="tap">Touch</button><button id="silent" data-silent>Silent</button>
        <button id="disabled" disabled>Disabled</button>
        <script type="module">
          window.manager = await import('/app/lib/soundManager');
          window.arena = (await import('/app/portrait/arenaAudio')).arenaAudio;
          window.ready = true;
        </script>` });
      if (delayBattle && /battle.mp3|arena-pulse.mp3/.test(url.pathname)) await new Promise(resolve => setTimeout(resolve, 400));
      if (url.pathname.startsWith('/app/')) {
        const source = fs.readFileSync(path.join(root, url.pathname + '.ts'), 'utf8');
        return route.fulfill({ contentType: 'text/javascript', body: ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext } }).outputText });
      }
      const file = path.join(root, 'public', decodeURIComponent(url.pathname));
      return route.fulfill({ path: file });
    });
    const page = await context.newPage(), errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto('http://audio.test');
    await page.waitForFunction(() => window.ready);
    await page.evaluate(() => { window.removeTaps = window.manager.installTapSounds(); window.manager.setMusic('theme'); });
    assert.equal(await page.evaluate(() => window.starts.length), 0, 'No music source before interaction');
    await page.locator('#tap').tap();
    await page.waitForFunction(() => window.starts.some(e => e.name === 'welcome-anime-v1.mp3' && e.loop));
    await page.waitForFunction(() => window.masters[0].context.state === 'running');
    assert.equal(await page.evaluate(() => window.tones.length), 2, 'Exactly one two-note touch cue');
    await page.locator('#tap').focus(); await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(() => window.tones.length), 4, 'Keyboard also gets exactly one cue');
    await page.locator('#silent').tap();
    assert.equal(await page.evaluate(() => window.tones.length), 4, 'Silent controls stay silent');
    const box = await page.locator('#disabled').boundingBox();
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    assert.equal(await page.evaluate(() => window.tones.length), 4, 'Disabled controls stay silent');
    delayBattle = true;
    await page.evaluate(() => { window.manager.setMusic('battle'); window.manager.setMusic('theme'); });
    await page.waitForTimeout(600);
    assert(!(await page.evaluate(() => window.starts)).some(e => e.name === 'battle.mp3'), 'Quick navigation cancels stale battle decode');
    await page.evaluate(() => window.manager.setMuted(true));
    await page.locator('#tap').tap();
    assert.equal(await page.evaluate(() => window.tones.length), 4, 'Muted touches are silent');
    await page.waitForFunction(() => window.masters[0].gain.value < .002);
    await page.evaluate(() => { window.removeTaps(); window.manager.setMusic(null); });
    await page.locator('#tap').tap();
    assert.equal(await page.evaluate(() => window.tones.length), 4, 'Listener cleanup works');

    await page.reload(); await page.waitForFunction(() => window.ready);
    assert(await page.evaluate(() => window.manager.isMuted()), 'Mute persists on reload');
    await page.evaluate(() => {
      window.arena.setMusic('welcome');
      document.querySelector('#tap').onclick = () => { window.arena.unlock(); window.arena.tap(); };
    });
    assert.equal(await page.evaluate(() => window.starts.length), 0, 'Portrait also waits for a gesture');
    await page.locator('#tap').tap();
    await page.waitForFunction(() => window.starts.some(e => e.name === 'welcome-anime-v1.mp3'));
    await page.evaluate(() => { window.arena.setMusic('arena'); window.arena.setMusic('welcome'); });
    await page.waitForTimeout(600);
    assert(!(await page.evaluate(() => window.starts)).some(e => e.name === 'arena-pulse.mp3'), 'Portrait cancels stale selection music');
    delayBattle = false;
    await page.evaluate(() => window.arena.setMusic('arena'));
    await page.waitForFunction(() => window.starts.some(e => e.name === 'arena-pulse.mp3'));
    await page.evaluate(() => window.arena.announce(['kaira', 'versus', 'riven']));
    await page.waitForFunction(() => window.starts.some(e => e.name === 'voice-riven.mp3'));
    await page.evaluate(() => window.arena.clash());
    await page.waitForFunction(() => window.starts.some(e => e.name === 'clash.mp3'));
    await page.evaluate(() => window.arena.setVolume(.25));
    await page.waitForTimeout(150);
    assert(await page.evaluate(() => window.masters.length === 1 && Math.abs(window.masters[0].gain.value - .25) < .001), 'Portrait music, narration, taps and clashes share master volume');
    await page.evaluate(() => window.arena.setHidden(true));
    await page.waitForFunction(() => window.masters[0].context.state === 'suspended');
    await page.evaluate(() => window.arena.setHidden(false));
    await page.waitForFunction(() => window.masters[0].context.state === 'running');
    await page.evaluate(() => { window.arena.setVolume(0); window.arena.stop(true); });
    const count = await page.evaluate(() => window.tones.length);
    await page.locator('#tap').tap();
    assert.equal(await page.evaluate(() => window.tones.length), count, 'Portrait mute silences touches');
    assert.deepEqual(errors, []);
    console.log('PASS: real audio decode, first-touch theme, pointer/keyboard feedback, disabled/silent controls, persisted mute, listener cleanup, stale-track cancellation, narration/clash playback, shared volume, background pause/resume.');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
