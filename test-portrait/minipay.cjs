const assert = require('node:assert/strict');
const { toFunctionSelector } = require('viem');

module.exports = async ({ page, posts, passPosts, rpcCalls, errors, screenshot }) => {
  const noWebWallet = async () => {
    const text = await page.locator('[data-portrait-preview]').innerText();
    assert(!/G\$|GOODDOLLAR|CELO|WEB3AUTH|SIGN IN|SIGN OUT/i.test(text), 'MiniPay screens only show supported wallet actions and currencies');
  };
  await page.getByRole('group', { name: 'Wallet balances' }).getByRole('button', { name: 'USDC Balance: 25.00. Open account', exact: true }).waitFor();
  await noWebWallet();
  await screenshot('minipay-home');
  await page.getByRole('button', { name: 'Open account', exact: true }).click();
  await page.getByRole('heading', { name: 'PLAYER PROFILE' }).waitFor();
  await noWebWallet();
  const wallet = page.getByRole('region', { name: 'Player account' });
  for (const amount of ['10.00', '25.00', '5.00']) await wallet.getByText(amount, { exact: true }).waitFor();
  await screenshot('minipay-profile');
  await page.getByRole('button', { name: 'Refresh account', exact: true }).click();
  await page.getByRole('button', { name: 'Cards', exact: true }).click();
  await page.getByRole('button', { name: 'EXPLORE BLACK MARKET', exact: true }).click();
  await noWebWallet();
  const cards = page.getByRole('button', { name: /^Inspect / });
  for (const [index, symbol, currency, decimals, token] of [
    [0, 'USDC', 'usdc', 6, '0xceba9300f2b948710d2653dd7b07f33a8b32118c'],
    [1, 'USDm', 'cusd', 18, '0x765de816845861e75a25fca122bb6898b8b1282a'],
    [2, 'USDT', 'usdt', 6, '0x48065fbbe25f71c9282ddf5e1cd6d6a887483d5e'],
  ]) {
    await cards.nth(index).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: 'BUY WITH USDC', exact: true }).waitFor();
    await dialog.getByRole('button', { name: symbol, exact: true }).click();
    if (index === 0) {
      await page.evaluate(() => { window.testWallet.reject = true; });
      await dialog.getByRole('button', { name: `BUY WITH ${symbol}`, exact: true }).click();
      await dialog.getByText('Payment cancelled. No purchase was submitted.', { exact: true }).waitFor();
      assert.equal(posts.length, 0);
      await page.evaluate(() => { window.testWallet.reject = false; });
    }
    await dialog.getByRole('button', { name: `BUY WITH ${symbol}`, exact: true }).dblclick();
    await dialog.getByText('PURCHASE CONFIRMED', { exact: true }).waitFor();
    const tx = await page.evaluate(() => window.testWallet.sent.at(-1));
    assert.equal(tx.to.toLowerCase(), token);
    assert(!tx.value || BigInt(tx.value) === 0n, 'No native-token payment');
    assert(!tx.maxFeePerGas && !tx.maxPriorityFeePerGas, 'MiniPay uses legacy transaction fields');
    const purchase = posts.at(-1);
    assert.equal(purchase.currency, currency);
    assert.equal(BigInt('0x' + tx.data.slice(-64)), BigInt(Math.round(purchase.pricePoints / 1000 * .08 * 1e6)) * 10n ** BigInt(decimals - 6));
    assert.equal(await page.evaluate(() => window.testWallet.sent.length), index + 1, 'Double tap sends one payment');
    await dialog.getByRole('button', { name: 'Back to cards', exact: true }).click();
  }
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  await page.getByRole('button', { name: /SEASON PASS/ }).click();
  await noWebWallet();
  const pass = page.getByRole('dialog', { name: 'Season Pass checkout' });
  await pass.getByRole('button', { name: /Pay \$1.50 USDC/ }).waitFor();
  for (const [width, height] of [[320,568], [360,640], [390,844]]) {
    await page.setViewportSize({ width, height });
    const pay = await pass.getByRole('button', { name: /Pay \$1.50 USDC/ }).boundingBox();
    assert(pay && pay.y >= 0 && pay.y + pay.height <= height, 'MiniPay payment is visible without scrolling');
    await screenshot(`minipay-pass-${width}`);
  }
  assert(!/G\$|CELO|GOODDOLLAR/i.test(await pass.innerText()));
  await pass.getByRole('button', { name: /Pay \$1.50 USDC/ }).click();
  await pass.getByText('Pass Activated! 🎉', { exact: true }).waitFor();
  assert.equal(passPosts[0].currency, 'usdc');
  assert.equal(BigInt('0x' + (await page.evaluate(() => window.testWallet.sent.at(-1))).data.slice(-64)), 1500000n);
  await pass.getByRole('button', { name: "LET'S FIGHT →", exact: true }).click();
  for (const [width, height] of [[320, 568], [360, 640], [390, 844]]) {
    await page.setViewportSize({ width, height });
    await page.getByRole('button', { name: 'Home', exact: true }).click();
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await screenshot(`minipay-home-${width}`);
  }
  const calls = [...rpcCalls, ...await page.evaluate(() => window.testWallet.calls)];
  assert(!calls.some(call => call.method === 'eth_getBalance' || /personal_sign|eth_signTypedData|wallet_switchEthereumChain/.test(call.method)), 'MiniPay does not request native balances, message signatures or network switches');
  const serialized = JSON.stringify(calls).toLowerCase();
  assert(!serialized.includes('62b8b11039fcfe5ab0c56e502b1c372a3d2a9c7a'), 'No GoodDollar contract calls');
  assert(!serialized.includes(toFunctionSelector('getWhitelistedRoot(address)').slice(2)), 'No verification reads');
  assert.deepEqual(errors, []);
  console.log('PASS: MiniPay auto-connect, preferred stablecoin HUD, three balance decimals, profile/market/pass currency isolation, USDC/USDm/USDT payments, cancellation, double tap, pass activation, responsive layouts. Mocked wallet/RPC/API; no funds moved.');
};
