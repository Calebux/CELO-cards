// Run against npm run dev:portrait. All wallet, RPC and API traffic is mocked.
// PLAYWRIGHT_MODULE may point to an existing Playwright installation.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { encodeFunctionResult, decodeFunctionData, multicall3Abi, toFunctionSelector } = require('viem');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const dir = '/tmp/knock-portrait-integration';
fs.mkdirSync(dir, { recursive: true });
const A = '0x1111111111111111111111111111111111111111';
const B = '0x2222222222222222222222222222222222222222';
const HASH = '0x' + 'a'.repeat(64);
const word = value => '0x' + BigInt(value).toString(16).padStart(64, '0');
const base = process.env.PORTRAIT_BASE_URL || 'http://localhost:3001';

(async () => {
  if (process.argv.includes('--gameplay')) { await require('./gameplay.cjs')(); return; }
  if (process.argv.includes('--interactions')) { await require('./interactions.cjs')(); return; }
  const miniPay = process.argv.includes('--minipay');
  if (process.env.PORTRAIT_BASE_URL && !process.argv.includes('--features')) throw new Error('Remote runs of this harness require --features so every account API is intercepted');
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block', ...(miniPay ? { userAgent: 'MiniPay portrait browser test' } : {}) });
    let owned = {}, mode = 'success', verified = false, ready = true, username = 'Caleb', posts = [], requests = [];
    let entitlement = 150n * 10n ** 18n, claimReadFailure = false, claimReceipt = 'success';
    const errors = [];
    let passState = { active: false, expiry: null, plan: null, freeGamesLeft: 2 }, passFailure = false, passMode = 'success';
    const passPosts = [];
    const features = process.argv.includes('--features') ? require('./features.cjs')({ A, B, HASH, owned, miniPay }) : null;
    if (features) verified = true;
    await context.addInitScript(({ A, HASH, miniPay }) => {
      const listeners = {};
      const state = window.testWallet = { address: A, connected: miniPay || sessionStorage.getItem("test-connected") === "1", chain: miniPay ? '0xa4ec' : sessionStorage.getItem('test-chain') || '0x1', reject: false, sent: [], calls: [], switches: 0 };
      const emit = (event, value) => (listeners[event] || []).forEach(fn => fn(value));
      window.testSwitchAccount = address => { state.address = address; emit('accountsChanged', [address]); };
      window.ethereum = {
        isMiniPay: miniPay,
        isMetaMask: true,
        on: (event, fn) => { (listeners[event] ||= []).push(fn); },
        removeListener: (event, fn) => { listeners[event] = (listeners[event] || []).filter(item => item !== fn); },
        request: async ({ method, params }) => {
          state.calls.push({ method, params });
          if (method === 'eth_requestAccounts') { state.connected = true; sessionStorage.setItem('test-connected', '1'); return [state.address]; }
          if (method === 'eth_accounts') return state.connected ? [state.address] : [];
          if (method === 'eth_chainId') return state.chain;
          if (method === 'wallet_switchEthereumChain') { state.chain = params[0].chainId; sessionStorage.setItem('test-chain', state.chain); state.switches++; emit('chainChanged', state.chain); return null; }
          if (method === 'eth_sendTransaction') {
            if (state.reject) throw Object.assign(new Error('User rejected the request'), { code: 4001 });
            state.sent.push(params[0]);
            if (state.hold) await new Promise(resolve => { window.releaseTestPayment = resolve; });
            return HASH;
          }
          if (method === 'eth_getBalance') return '0x3635c9adc5dea00000';
          if (method === 'eth_estimateGas') return '0x186a0';
          if (method === 'eth_gasPrice') return '0x3b9aca00';
          if (method === 'eth_getTransactionCount') return '0x0';
          if (method === 'wallet_getCapabilities') return {};
          if (method === 'wallet_requestPermissions') return [{ parentCapability: 'eth_accounts' }];
          if (method === 'wallet_revokePermissions') { state.connected = false; sessionStorage.removeItem('test-connected'); return null; }
          if (method === 'personal_sign') throw Object.assign(new Error('User rejected the request'), { code: 4001 });
          if (method === 'eth_signTypedData_v4') return '0x' + '1'.repeat(130);
          throw new Error('Unexpected wallet method: ' + method);
        },
      };
    }, { A, HASH, miniPay });
    const rpcCalls = [];
    const claimSelector = toFunctionSelector('checkEntitlement(address)');
    const tokenBalance = target => {
      if (!miniPay) return word(10000n * 10n ** 18n);
      return word(target.toLowerCase() === '0xceba9300f2b948710d2653dd7b07f33a8b32118c' ? 25000000n : target.toLowerCase() === '0x48065fbbe25f71c9282ddf5e1cd6d6a887483d5e' ? 10000000n : 5n * 10n ** 18n);
    };
    const rpcResult = request => {
      rpcCalls.push(request);
      const { method, params = [] } = request;
      if (method === 'eth_chainId') return '0xa4ec';
      if (method === 'eth_blockNumber') return '0x100';
      if (method === 'eth_getBalance') return word(1000n * 10n ** 18n);
      if (method === 'eth_getTransactionByHash') return { hash: HASH, blockHash: '0x' + 'b'.repeat(64), blockNumber: '0x100', transactionIndex: '0x0', from: A, to: '0x43d72Ff17701B2DA814620735C39C620Ce0ea4A1', nonce: '0x0', gas: '0x5208', gasPrice: '0x1', value: '0x0', input: toFunctionSelector('claim()'), chainId: '0xa4ec', type: '0x0', v: '0x1', r: '0x1', s: '0x1' };
      if (method === 'eth_getTransactionReceipt') {
        if (claimReceipt === 'success') entitlement = 0n;
        return { transactionHash: HASH, transactionIndex: '0x0', blockHash: '0x' + 'b'.repeat(64), blockNumber: '0x100', from: A, to: '0x43d72Ff17701B2DA814620735C39C620Ce0ea4A1', cumulativeGasUsed: '0x5208', gasUsed: '0x5208', effectiveGasPrice: '0x1', logs: [], logsBloom: '0x' + '0'.repeat(512), status: claimReceipt === 'success' ? '0x1' : '0x0', type: '0x2' };
      }
      if (method === 'eth_call') {
        const data = params[0].data;
        const read = (data, target) => data.startsWith(claimSelector) ? claimReadFailure ? '0x' : word(entitlement) : data.startsWith('0x70a08231') ? tokenBalance(target) : data.startsWith(toFunctionSelector('getEthBalance(address)')) ? word(1000n * 10n ** 18n) : word(verified ? A : 0);
        try {
          const decoded = decodeFunctionData({ abi: multicall3Abi, data });
          return encodeFunctionResult({ abi: multicall3Abi, functionName: 'aggregate3', result: decoded.args[0].map(call => ({ success: !(claimReadFailure && call.callData.startsWith(claimSelector)), returnData: read(call.callData, call.target) })) });
        } catch { return read(data, params[0].to); }
      }
      if (method === 'eth_getCode') return '0x';
      if (method === 'eth_estimateGas') return '0x186a0';
      if (method === 'eth_gasPrice') return '0x3b9aca00';
      throw new Error('Unexpected RPC: ' + method);
    };
    await context.route('**/*', async route => {
      const req = route.request(), url = new URL(req.url());
      if (url.origin !== base) {
        const data = req.postDataJSON();
        if (data && (data.method || Array.isArray(data))) {
          const response = item => ({ id: item.id, jsonrpc: '2.0', result: rpcResult(item) });
          return route.fulfill({ json: Array.isArray(data) ? data.map(response) : response(data) });
        }
        return route.abort();
      }
      if (!url.pathname.startsWith('/api/')) return route.continue();
      requests.push(req.method() + ' ' + url.pathname);
      if (features && await features.handle(route) !== false) return;
      if (url.pathname === '/api/black-market/purchase') {
        if (req.method() === 'POST') {
          const purchase = req.postDataJSON(); posts.push(purchase);
          if (mode === 'pending') return route.fulfill({ status: 402, json: { pending: true, error: 'Waiting for receipt' } });
          if (mode === 'conflict') return route.fulfill({ status: 409, json: { error: 'Transaction already used for another purchase' } });
          (owned[purchase.address.toLowerCase()] ||= []).push(purchase.cardId);
          return route.fulfill({ json: { ok: true } });
        }
        if (url.searchParams.has('checkout')) return route.fulfill({ status: ready ? 200 : 503, json: ready ? { ready: true } : { error: 'Purchases are unavailable in this local environment.' } });
        return route.fulfill({ json: { owned: owned[url.searchParams.get('address')?.toLowerCase()] || [] } });
      }
      if (url.pathname === '/api/season-pass') {
        if (passFailure) return route.fulfill({ status: 503, json: { error: 'Unavailable' } });
        if (req.method() === 'POST') {
          passPosts.push(req.postDataJSON());
          if (passMode === 'pending') return route.fulfill({ status: 404, json: { pending: true } });
          if (passMode === 'conflict') return route.fulfill({ status: 409, json: { error: 'Transaction already used for another purchase' } });
          passState = { active: true, expiry: Date.now() + 30 * 86400000, plan: 'monthly', freeGamesLeft: 0 };
          return route.fulfill({ json: { success: true, expiry: passState.expiry } });
        }
        return route.fulfill({ json: url.searchParams.get('address')?.toLowerCase() === B ? { active: false, expiry: null, plan: null, freeGamesLeft: 1 } : passState });
      }
      if (url.pathname === '/api/username') {
        if (req.method() === 'POST') {
          assert.equal(req.headers()['x-ao-request'], '1');
          username = req.postDataJSON().username;
          return route.fulfill({ json: { ok: true, username } });
        }
        return route.fulfill({ json: { username: url.searchParams.get('address')?.toLowerCase() === A ? username : 'SecondWallet' } });
      }
      if (url.pathname === '/api/nft/mint') return route.fulfill({ json: { minted: [] } });
      if (url.pathname === '/api/history') return route.fulfill({ json: [] });
      if (url.pathname === '/api/leaderboard') return route.fulfill({ json: { players: [] } });
      if (url.pathname === '/api/card-progress') return route.fulfill({ json: { attunedCardIds: [], cardPerformance: {}, updatedAt: 0 } });
      return route.fulfill({ json: {} });
    });
    const page = await context.newPage();
    page.on('pageerror', e => errors.push(e.message));
    page.setDefaultTimeout(20000);
    const screenshot = name => page.screenshot({ path: `${dir}/${name}.png` });
    const go = async hash => { await page.goto(`${base}/portrait${hash ? '#' + hash : ''}`); await page.locator('[data-portrait-preview]').waitFor(); };
    const openCard = async (name = 'RKO') => { await page.getByRole('button', { name: `Inspect ${name}`, exact: true }).click(); await page.getByRole('dialog').waitFor(); };
    await go('');
    if (features) { await features.run({ page, screenshot, errors }); await context.close(); return; }
    if (miniPay) {
      await require('./minipay.cjs')({ page, context, posts, passPosts, rpcCalls, errors, screenshot });
      await context.close();
      return;
    }
    if (process.argv.includes('--claims')) {
      await require('./claims.cjs')({ page, errors, rpcCalls, screenshot, requests, setState: state => {
        if ('verified' in state) verified = state.verified;
        if ('ready' in state) ready = state.ready;
        if ('entitlement' in state) entitlement = state.entitlement;
        if ('claimReadFailure' in state) claimReadFailure = state.claimReadFailure;
        if ('claimReceipt' in state) claimReceipt = state.claimReceipt;
      } });
      await context.close();
      return;
    }
    await page.getByRole('heading', { name: 'ENTER THE ARENA' }).waitFor();
    assert.equal(await page.getByRole('group', { name: 'Wallet balances' }).count(), 0, 'Guest has no fabricated balances');
    await screenshot('01-home-guest');
    await page.getByRole('button', { name: /SEASON PASS/ }).scrollIntoViewIfNeeded();
    await screenshot('home-season-pass-slot');
    assert.equal(posts.length, 0);
    assert.equal(await page.getByRole('button', { name: /MY AGENTS/ }).count(), 0);
    await page.getByRole('button', { name: /SEASON PASS/ }).click();
    const passDialog = page.getByRole('dialog', { name: 'Season Pass checkout' });
    await page.getByRole('heading', { name: 'SEASON PASS', exact: true }).waitFor();
    const guestSignIn = await page.getByRole('button', { name: 'SIGN IN', exact: true }).last().boundingBox();
    assert(guestSignIn && guestSignIn.y + guestSignIn.height <= 844, 'Guest sign-in is above the artwork without scrolling');
    await screenshot('pass-guest');
    assert.equal(await page.getByText('2 FREE MATCHES REMAINING', { exact: true }).count(), 0, 'Guests never see a fabricated personal allowance');
    await page.getByRole('button', { name: 'Cards', exact: true }).click();
    await page.getByRole('button', { name: 'EXPLORE BLACK MARKET', exact: true }).click();
    await openCard();
    await page.getByText('Sign in to buy this card with G$ or CELO.', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Connect a browser wallet', exact: true }).click();
    await page.getByRole('button', { name: 'Open account', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Back to cards', exact: true }).click();
    await page.getByRole('button', { name: 'Home', exact: true }).click();
    const balances = page.getByRole('group', { name: 'Wallet balances' });
    await balances.getByRole('button', { name: 'G$ Balance: 10,000.00. Open account', exact: true }).waitFor();
    await balances.getByRole('button', { name: 'CELO Balance: 1,000.000. Open account', exact: true }).click();
    await page.getByRole('heading', { name: 'PLAYER PROFILE' }).waitFor();
    await page.getByRole('button', { name: 'Home', exact: true }).click();
    await screenshot('02-connected');
    await page.getByRole('button', { name: /SEASON PASS/ }).click();
    await passDialog.waitFor();
    await passDialog.getByRole('button', { name: /^Pay .* Activate 30d Pass$/ }).waitFor();
    assert.equal(await page.evaluate(() => window.testWallet.sent.length), 0, 'Opening Season Pass shows checkout without sending a payment');
    await page.keyboard.press('Escape');
    await passDialog.waitFor({ state: 'detached' });
    await page.getByText('2 FREE MATCHES REMAINING', { exact: true }).waitFor();
    passState.freeGamesLeft = 0;
    await page.getByRole('button', { name: 'Profile', exact: true }).click();
    await page.getByRole('button', { name: 'Refresh account', exact: true }).click();
    await page.getByRole('button', { name: /PASS REQUIRED FOR LIVE PLAY/ }).click();
    await page.getByText('PASS REQUIRED FOR LIVE PLAY', { exact: true }).waitFor();
    await screenshot('pass-exhausted');
    await passDialog.waitFor();
    await page.waitForFunction(() => document.querySelector('[aria-label="Season Pass checkout"]')?.contains(document.activeElement));
    await page.keyboard.press('Escape');
    await passDialog.waitFor({ state: 'detached' });
    await page.waitForFunction(() => document.activeElement?.textContent?.includes('CHOOSE YOUR PASS'));
    await page.getByRole('button', { name: 'CHOOSE YOUR PASS', exact: true }).click();
    await passDialog.waitFor();
    await passDialog.getByRole('button', { name: 'Pay with CELO', exact: true }).click();
    for (const [width, height] of [[320,568], [390,844]]) {
      await page.setViewportSize({ width, height });
      const box = await passDialog.boundingBox();
      assert(box.x >= 0 && box.width <= width, 'Checkout stays upright and within the phone');
      const pay = await passDialog.getByRole('button', { name: /Pay 1.5 CELO/ }).boundingBox();
      assert(pay && pay.y >= 0 && pay.y + pay.height <= height, 'Payment is visible without scrolling');
      await passDialog.getByRole('button', { name: /90 DAYS/ }).click();
      const updatedPay = await passDialog.getByRole('button', { name: /Activate 90d Pass/ }).boundingBox();
      assert(updatedPay && updatedPay.y >= 0 && updatedPay.y + updatedPay.height <= height, 'Payment stays visible after changing plan');
      await passDialog.getByRole('button', { name: /30 DAYS/ }).click();
      await screenshot(`pass-checkout-${width}`);
    }
    await page.evaluate(() => { window.testWallet.reject = true; });
    await passDialog.getByRole('button', { name: /Pay 1.5 CELO/ }).click();
    await passDialog.getByText(/cancelled/i).first().waitFor();
    assert.equal(await page.evaluate(() => window.testWallet.sent.length), 0);
    await page.evaluate(() => { window.testWallet.reject = false; });
    passMode = 'pending';
    await page.evaluate(() => { window.testWallet.hold = true; });
    await passDialog.getByRole('button', { name: /Pay 1.5 CELO/ }).dblclick();
    await page.waitForFunction(() => window.testWallet.sent.length === 1);
    await passDialog.getByRole('button', { name: 'Close Season Pass checkout', exact: true }).click();
    await page.getByRole('button', { name: 'CHOOSE YOUR PASS', exact: true }).click();
    await passDialog.getByRole('button', { name: 'Pay with CELO', exact: true }).click();
    await passDialog.getByRole('button', { name: /Pay 1.5 CELO/ }).click();
    await passDialog.getByText(/A pass payment is already in progress/).waitFor();
    assert.equal(await page.evaluate(() => window.testWallet.sent.length), 1, 'Closing checkout while the wallet is open cannot send another payment');
    await page.evaluate(() => { window.testWallet.hold = false; window.releaseTestPayment(); });
    await page.waitForFunction(A => !!localStorage.getItem('ao-pending-pass:' + A), A);
    await passDialog.getByRole('button', { name: /Pay 1.5 CELO/ }).click();
    await passDialog.getByText(/Payment submitted/).waitFor();
    assert.equal(await page.evaluate(() => window.testWallet.sent.length), 1, 'Pass double tap sends one payment');
    assert.equal(BigInt((await page.evaluate(() => window.testWallet.sent[0])).value), 1500000000000000000n);
    assert(await passDialog.getByRole('button', { name: 'Pay with CELO', exact: true }).isDisabled());
    await page.reload();
    await passDialog.getByRole('button', { name: 'Retry confirmation', exact: true }).waitFor();
    passMode = 'conflict';
    await passDialog.getByRole('button', { name: 'Retry confirmation', exact: true }).click();
    await passDialog.getByText(/Transaction already used for another purchase/).waitFor();
    assert.equal(await page.evaluate(() => window.testWallet.sent.length), 0, 'Confirmation conflict never initiates payment');
    await page.evaluate(B => window.testSwitchAccount(B), B);
    // Checkout remounts on wallet change; the second wallet cannot inherit this receipt.
    await passDialog.getByRole('button', { name: /^Pay .* Activate 30d Pass$/ }).waitFor();
    assert.equal(await passDialog.getByText(/Payment submitted/).count(), 0);
    await page.evaluate(A => window.testSwitchAccount(A), A);
    await passDialog.getByRole('button', { name: 'Retry confirmation', exact: true }).waitFor();
    passMode = 'success';
    await passDialog.getByRole('button', { name: 'Retry confirmation', exact: true }).click();
    await passDialog.getByText('Pass Activated! 🎉', { exact: true }).waitFor();
    assert(passPosts.length >= 2);
    assert(passPosts.every(post => post.address.toLowerCase() === A && post.txHash === HASH && post.plan === 'monthly' && post.currency === 'celo'), 'Saved payment metadata stays bound to its owner and original choice');
    assert.equal(passPosts[0].currency, 'celo');
    assert.equal(await page.evaluate(() => window.testWallet.sent.length), 0, 'Reload recovery only confirms the original payment');
    assert.equal(await page.evaluate(A => localStorage.getItem('ao-pending-pass:' + A), A), null);
    await passDialog.getByRole('button', { name: "LET'S FIGHT →", exact: true }).click();
    await page.getByText('PASS ACTIVE', { exact: true }).waitFor();
    await screenshot('pass-active');
    await page.evaluate(() => { window.testWallet.sent = []; });
    await page.getByRole('button', { name: 'Home', exact: true }).click();
    await page.getByRole('button', { name: 'Open account', exact: true }).click();
    await page.getByRole('button', { name: 'Verify now', exact: true }).click();
    await page.waitForTimeout(1200);
    await page.waitForFunction(() => [...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Verify now' && !b.disabled));
    assert(page.url().includes('localhost:3001/portrait'), 'Declining verification stays in the app');
    await page.getByRole('button', { name: /EDIT PROFILE/ }).click();
    await page.getByLabel('PLAYER NAME', { exact: true }).fill('ArenaPlayer');
    await page.getByRole('button', { name: 'SAVE NAME', exact: true }).click();
    await page.getByText('Player name saved.', { exact: true }).waitFor();
    assert.equal(username, 'ArenaPlayer');
    await page.getByRole('button', { name: 'Cards', exact: true }).click();
    await page.getByRole('button', { name: 'EXPLORE BLACK MARKET', exact: true }).click();
    await openCard();
    await page.getByRole('button', { name: 'BUY WITH G$', exact: true }).waitFor();
    await screenshot('03-checkout-gdollar');
    await page.evaluate(() => { window.testWallet.reject = true; });
    await page.getByRole('button', { name: 'BUY WITH G$', exact: true }).click();
    await page.getByText('Payment cancelled. No purchase was submitted.', { exact: true }).waitFor();
    assert.equal(posts.length, 0);
    assert.equal(await page.evaluate(() => window.testWallet.sent.length), 0);
    await page.evaluate(() => { window.testWallet.reject = false; });
    mode = 'pending';
    await page.getByRole('button', { name: 'BUY WITH G$', exact: true }).dblclick();
    await page.getByRole('button', { name: 'RETRY CONFIRMATION', exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.testWallet.sent.length), 1, 'Double tap submits one transfer');
    const firstTx = await page.evaluate(() => window.testWallet.sent[0]);
    assert.equal(firstTx.to.toLowerCase(), '0x62b8b11039fcfe5ab0c56e502b1c372a3d2a9c7a');
    assert(firstTx.data.startsWith('0xa9059cbb'), 'G$ uses ERC20 transfer');
    assert.equal(posts[0].currency, 'gdollar');
    const amount = BigInt('0x' + firstTx.data.slice(-64));
    assert.equal(amount, BigInt(posts[0].pricePoints * 0.08) * 10n ** 18n);
    await screenshot('04-confirmation-pending');
    await page.reload();
    await page.waitForTimeout(1500);
    await openCard();
    const before = posts.length;
    mode = 'conflict';
    await page.getByRole('button', { name: 'RETRY CONFIRMATION', exact: true }).click();
    await page.getByText(/Transaction already used for another purchase/).waitFor();
    assert.equal(posts.length, before + 1, 'Conflict is not retried automatically');
    assert.equal(await page.evaluate(() => window.testWallet.sent.length), 0, 'Reload retry does not pay again');
    mode = 'success';
    await page.getByRole('button', { name: 'RETRY CONFIRMATION', exact: true }).click();
    await page.getByText('PURCHASE CONFIRMED', { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.testWallet.sent.length), 0);
    await page.getByRole('button', { name: 'Back to cards', exact: true }).click();
    await page.getByRole('button', { name: 'VIEW MY CARDS', exact: true }).click();
    await page.getByRole('button', { name: 'Inspect RKO', exact: true }).waitFor();
    await screenshot('05-owned-collection');
    await page.getByRole('button', { name: 'EXPLORE BLACK MARKET', exact: true }).click();
    const second = page.getByRole('button', { name: /^Inspect / }).nth(1);
    await second.click();
    await page.getByRole('button', { name: 'CELO', exact: true }).click();
    await page.getByRole('button', { name: 'BUY WITH CELO', exact: true }).click();
    await page.getByText('PURCHASE CONFIRMED', { exact: true }).waitFor();
    const native = await page.evaluate(() => window.testWallet.sent[0]);
    assert.equal(BigInt(native.value), BigInt(posts.at(-1).pricePoints / 1000) * 10n ** 18n);
    assert.equal(posts.at(-1).currency, 'celo');
    assert(!native.data || native.data === '0x', 'CELO uses native value');
    await page.getByRole('button', { name: 'Back to cards', exact: true }).click();
    await page.evaluate(B => window.testSwitchAccount(B), B);
    await page.getByRole('button', { name: 'VIEW MY CARDS', exact: true }).click();
    await page.waitForTimeout(500);
    assert.equal(await page.getByRole('button', { name: 'Inspect RKO', exact: true }).count(), 0, 'Owned cards do not leak into another wallet');
    verified = true;
    await page.getByRole('button', { name: 'Profile', exact: true }).click();
    await page.getByRole('button', { name: 'Refresh account', exact: true }).click();
    await page.getByText('GOODDOLLAR VERIFIED', { exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Verify now', exact: true }).count(), 0);
    await screenshot('06-verified-profile');
    await page.getByText('1 FREE MATCH REMAINING', { exact: true }).waitFor();
    passFailure = true;
    await page.getByRole('button', { name: 'Refresh account', exact: true }).click();
    await page.getByRole('button', { name: /STATUS UNAVAILABLE/ }).click();
    await page.getByRole('button', { name: 'Retry pass status', exact: true }).waitFor();
    passFailure = false;
    await page.getByRole('button', { name: 'Retry pass status', exact: true }).click();
    await page.getByText('1 FREE MATCH REMAINING', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Profile', exact: true }).click();
    ready = false;
    await page.getByRole('button', { name: 'Refresh account', exact: true }).click();
    await page.getByRole('button', { name: 'Cards', exact: true }).click();
    await page.getByRole('button', { name: 'EXPLORE BLACK MARKET', exact: true }).click();
    await openCard();
    await page.getByText('Purchases are unavailable in this local environment.', { exact: true }).waitFor();
    assert(await page.getByRole('button', { name: 'BUY WITH G$', exact: true }).isDisabled());
    await page.getByRole('button', { name: 'Close dialog', exact: true }).click();
    for (const [width, height] of [[320,568], [360,640], [430,932], [1440,1000]]) {
      await page.setViewportSize({ width, height });
      await page.getByRole('button', { name: 'Home', exact: true }).click();
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'No horizontal overflow');
      await screenshot(`home-${width}`);
      await page.getByRole('button', { name: 'Profile', exact: true }).click();
      await screenshot(`profile-${width}`);
      await page.getByRole('button', { name: /STATUS UNAVAILABLE/ }).click();
      await page.getByText('Pass status and purchases are temporarily unavailable. Please try again.', { exact: true }).waitFor();
      assert.equal(await page.getByRole('button', { name: 'CHOOSE YOUR PASS', exact: true }).count(), 0);
      await screenshot(`pass-unavailable-${width}`);
      await page.getByRole('button', { name: 'Profile', exact: true }).click();
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('button', { name: 'Sign out', exact: true }).click();
    await page.getByRole('button', { name: 'Connect a browser wallet', exact: true }).waitFor();
    assert.equal(await page.getByText('GOODDOLLAR VERIFIED', { exact: true }).count(), 0);
    for (const [path, method] of [
      ['/api/agent/play-once', 'POST'], ['/api/agent/leaderboard', 'GET'],
      ['/api/goodagent/deploys', 'GET'], ['/api/goodagent/deploy/old-agent/status', 'GET'], ['/api/goodagent/deploy/old-agent/control', 'POST'],
      ['/api/match/vshouse/start', 'POST'], ['/api/match/vshouse/resolve', 'POST'],
    ]) {
      const result = await context.request.fetch('http://localhost:3001' + path, { method, headers: { 'x-agent-key': 'retired' } });
      assert.equal(result.status(), 410, path);
    }
    const retiredPage = await context.request.get('http://localhost:3001/agents', { maxRedirects: 0 });
    assert.equal(retiredPage.status(), 308, 'Retired agent bookmarks redirect before rendering app providers');
    assert.equal(retiredPage.headers().location, '/');
    await page.goto('http://localhost:3001/agents');
    await page.waitForURL('http://localhost:3001/');
    assert.equal(await page.locator('a[href="/agents"]').count(), 0, 'Old agent bookmarks return to the homepage without an agent entry point');
    assert.deepEqual(errors, []);
    console.log('PASS: season pass discovery/status/CELO activation/cancellation/wallet separation/unavailable service, account, name, verification status, G$/CELO transfer shape, cancellation, duplicate tap, pending recovery, receipt conflict, inventory, wallet switch, unavailable service, responsive layouts, sign out. No real transactions.');
    await context.close();
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
