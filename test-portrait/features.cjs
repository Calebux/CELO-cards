// Browser integration with deterministic service fixtures. No production APIs.
const assert = require('node:assert/strict');
const ts = require('typescript');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../app/lib/gameData.ts'), 'utf8');
const exportsData = {};
vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, { exports: exportsData });
const { CARDS, CHARACTERS } = exportsData;

module.exports = ({ A, B, HASH, owned, miniPay }) => {
  const premium = CARDS.filter(c => c.isPremium);
  owned[A] = [premium[0].id];
  const cheap = CARDS.filter(c => !c.isPremium && !c.isWild).sort((a,b) => a.energyCost-b.energyCost).slice(0,5);
  let house = null, lost = true, entryPending = true, bountyClaimed = false, houseClaimed = false, checkedIn = false;
  let progress = { attunedCardIds: [], cardPerformance: { [cheap[0].id]: { timesPlayed: 100, clashWins: 100, totalKnock: 1000, matchWins: 100, bestKnock: 100 } }, updatedAt: Date.now() };
  const minted = [], trades = [], mutations = [], rooms = {};
  let deferredRound = null;
  let gameAddress = null, gameConnections = 0, proofRequests = 0;
  const resultFor = (body, n) => ({ ok: true, slots: body.playerOrderCardIds.map(id => ({ playerCard: CARDS.find(c => c.id === id), opponentCard: cheap[0], winner: 'player', playerKnock: 17, opponentKnock: 1, typeAdvantage: 'win', priorityWinner: 'player', description: 'Server fixture clash' })), totalPlayerKnock: 85, totalOpponentKnock: 5, roundWinner: 'player', roundNumber: n, playerRoundsWon: n, opponentRoundsWon: 0, isMatchOver: n >= 3, pointsEarned: n >= 3 ? 225 : 0, ultimateUsed: !!body.playerUltimateActivated });
  const handle = async route => {
    const req = route.request(), url = new URL(req.url()), method = req.method(), body = method === 'GET' ? null : req.postDataJSON();
    const respond = (json, status = 200) => route.fulfill({ json, status });
    if (url.pathname === '/api/player-auth') { proofRequests++; return respond({ error: 'Unexpected gameplay wallet proof' }, 500); }
    if (url.pathname === '/api/gameplay-session') { gameAddress = body.address.toLowerCase(); gameConnections++; return respond({ ready: true }); }
    if ((url.pathname.startsWith('/api/match/') || url.pathname === '/api/season-pass/enter') && method !== 'GET' && (body.address || body.playerAddress)?.toLowerCase() !== gameAddress) return respond({ code: 'GAMEPLAY_SESSION_REQUIRED' }, 401);
    if (method !== 'GET') mutations.push({ path: url.pathname, body, method });
    switch (url.pathname) {
      case '/api/card-progress':
        if (method === 'POST') { progress = { ...progress, attunedCardIds: body.attunedCardIds }; return respond({ snapshot: progress }); }
        return respond(progress);
      case '/api/card-progress/auth': return respond({ nonce: 'test-nonce', issuedAt: String(Date.now()) });
      case '/api/nft/mint':
        if (method === 'POST') minted.push({ cardId: body.cardId, tokenId: 12, txHash: null, mintedAt: Date.now(), address: A });
        return respond(method === 'POST' ? { ok: true, record: minted[0] } : { minted });
      case '/api/bounty': return respond({ day: '2026-11-18', paused: true, resumesOn: null, minPointsToWin: 5000, standings: [{ address: A, name: 'Caleb', rank: 1, points: 6000 }], you: { points: 6000, rank: 1 }, careerPoints: 15000 });
      case '/api/bounty/claim':
        if (method === 'POST') { bountyClaimed = true; return respond({ ok: true, txHash: HASH }); }
        return respond({ day: url.searchParams.get('day') || '2026-09-03', closed: true, usd: 5, alreadyClaimed: bountyClaimed, txHash: bountyClaimed ? HASH : null });
      case '/api/house-winner/claim':
        if (method === 'POST') { houseClaimed = true; return respond({ ok: true, txHash: HASH }); }
        return respond({ claimable: !houseClaimed, reason: houseClaimed ? 'already-claimed' : undefined, rewardUsd: 5, txHash: houseClaimed ? HASH : null });
      case '/api/streak':
        if (method === 'POST') { checkedIn = true; return respond({ bonusPoints: 10, wasAlreadyCheckedIn: false }); }
        return respond({ count: checkedIn ? 1 : 0, longestStreak: checkedIn ? 1 : 0, lastCheckIn: checkedIn ? new Date().toISOString().slice(0,10) : '' });
      case '/api/achievements': return respond({ unlockedIds: ['first_blood'], newlyUnlocked: [] });
      case '/api/referral': return respond({ code: 'caleb123', link: 'https://example.invalid/?ref=caleb123', referrals: ['friend'], totalBonusEarned: 100, referredBy: method === 'POST' ? B : null });
      case '/api/welcome-bonus': return respond({ alreadySent: true });
      case '/api/daily-reward': return respond({ txHash: HASH });
      case '/api/trade': {
        if (method === 'POST') { trades.push({ id: 'offer-' + trades.length, fromAddress: A, toAddress: B, offeredCardId: body.offeredCardId, requestedCardId: body.requestedCardId, status: 'pending', createdAt: Date.now() }); return respond({ ok: true }); }
        if (method === 'PATCH') {
          const offer = trades.find(o => o.id === body.tradeId); offer.status = ({ accept: 'accepted', decline: 'declined', cancel: 'cancelled' })[body.action];
          if (body.action === 'accept') owned[A].push(offer.offeredCardId);
          return respond({ ok: true });
        }
        if (url.searchParams.get('view') === 'grants') return respond({ owned: owned[A] });
        const outbox = url.searchParams.get('view') === 'outbox';
        return respond({ offers: trades.filter(t => outbox ? t.fromAddress === A : t.toAddress === A), names: { [B]: 'Rival' } });
      }
      case '/api/match/vshouse/start':
        if (method === 'GET') return respond({ state: house });
        house = { matchId: body.matchId, playerCharacterId: body.playerCharacterId, opponentCharacterId: body.opponentCharacterId, difficulty: body.difficulty, roundNumber: 1 };
        return respond({ ok: true });
      case '/api/match/vshouse/resolve': {
        const result = house.lastResponse?.data.roundNumber === body.expectedRound ? house.lastResponse.data : resultFor(body, body.expectedRound);
        house.lastResponse = { data: result }; house.roundNumber = result.roundNumber + 1;
        if (lost) { lost = false; return route.abort(); }
        return respond(result);
      }
      case '/api/house-winner': return respond({ pointsAwarded: 5000, message: 'Chamber result recorded · 5000 points. Cash prizes are paused.' });
      case '/api/season-pass/enter': {
        if (entryPending) { entryPending = false; return respond({ error: 'Entry confirmation pending', txHash: HASH }, 409); }
        const room = rooms[body.matchId]; room.selfWagered = true; room.opponentWagered = true; room.opponentCharId = CHARACTERS[1].id; room.opponentName = 'Rival';
        return respond({ txHash: HASH });
      }
      case '/api/leaderboard': return respond({ players: [{ address: B, rank: 1, name: null, points: 123, wins: 2 }] });
      case '/api/matches/live': return respond({ matches: [] });
      default:
        if (url.pathname.startsWith('/api/match/')) {
          const id = url.pathname.split('/').at(-1);
          if (id === 'FOREIGN-ROOM' && method === 'POST') return respond({ error: 'This slot belongs to another wallet' }, 403);
          if (id === 'FOREIGN-ROOM' && body?.action === 'quit') return respond({ error: 'This slot belongs to another wallet' }, 403);
          rooms[id] ||= { round: 1, selfWagered: false, opponentWagered: false, hostWins: 0, opponentWins: 0, mode: 'ranked', phase: 'lobby', slots: null };
          const room = rooms[id];
          if (method === 'POST') room.selfCharId = body.characterId;
          if (body?.action === 'submit') {
            const result = resultFor({ playerOrderCardIds: body.cardIds }, body.round);
            const resolved = { round: body.round, slots: result.slots, hostWins: body.round, opponentWins: 0, completed: body.round >= 3, phase: 'resolved' };
            if (body.round === 2) { Object.assign(room, { round: 2, slots: null, selfCardIds: body.cardIds }); deferredRound = () => Object.assign(room, resolved); } else Object.assign(room, resolved);
          }
          if (body?.action === 'quit') room.abortedBy = body.role;
          return respond(room);
        }
        return false;
    }
  };
  const run = async ({ page, screenshot, errors }) => {
    const button = name => page.getByRole('button', { name, exact: true });
    const go = async hash => { await page.goto((process.env.PORTRAIT_BASE_URL || 'http://localhost:3001') + '/portrait#' + hash); await page.locator('[data-screen="' + hash + '"]').waitFor(); };
    if (!miniPay) { await button('Profile').click(); await button('Connect a browser wallet').click(); }
    await button('Open account').waitFor();
    if (miniPay) { await go('leaderboard'); await page.getByText('123', { exact: true }).waitFor(); assert(!/0x[0-9a-f]/i.test(await page.locator('main').innerText()), 'MiniPay leaderboard hides raw addresses'); }
    await go('rewards');
    await page.getByText('Cash bounty paused.', { exact: false }).waitFor();
    await button('CLAIM BOUNTY').evaluate(el => { el.click(); el.click(); });
    await page.getByText(/Already claimed/).waitFor();
    assert.equal(mutations.filter(m => m.path === '/api/bounty/claim').length, 1);
    const payout = mutations.find(m => m.path === '/api/bounty/claim'); assert.equal(payout.body.minipay, miniPay);
    await button('CLAIM HOUSE PRIZE').click(); await page.getByText('Your House prize has already been claimed.', { exact: true }).waitFor();
    if (!miniPay) { await button('CHECK WELCOME BONUS').click(); await page.getByText('You have already received this reward.', { exact: true }).waitFor(); }
    else assert.equal(await button('CHECK WELCOME BONUS').count(), 0);
    await screenshot('features-rewards' + (miniPay ? '-minipay' : ''));
    await go('progress'); await button('CHECK IN & EARN POINTS').click(); await button('CHECKED IN TODAY').waitFor(); await page.getByText('FIRST BLOOD', { exact: true }).waitFor();
    await go('collection'); await button('Inspect ' + cheap[0].name).click(); await button('ATTUNE CARD').click(); await button('REMOVE ATTUNEMENT').waitFor(); await button('FORGE CARD').click(); await button('FORGED · #12').waitFor();
    await screenshot('features-mastery' + (miniPay ? '-minipay' : '')); await button('Back to cards').click();
    await go('trade'); await page.getByLabel('RIVAL’S PLAYER NAME').fill('Rival'); await page.getByLabel('YOU GIVE', { exact: true }).selectOption(premium[0].id); await page.getByLabel('YOU RECEIVE', { exact: true }).selectOption(premium[1].id); await button('REVIEW OFFER').click(); await button('SEND OFFER').click(); await button('SENT').click(); await button('CANCEL OFFER').click(); await page.getByText(/CANCELLED/).waitFor();
    trades.push({ id: 'incoming', fromAddress: B, toAddress: A, offeredCardId: premium[1].id, requestedCardId: null, status: 'pending', createdAt: Date.now() });
    await go('trade'); await button('RECEIVED').click(); await button('REFRESH OFFERS').click(); await button('ACCEPT GIFT').click(); await page.getByText(/ACCEPTED/).waitFor();
    assert(owned[A].includes(premium[1].id));
    for (const width of [320, 390, 430]) {
      await page.setViewportSize({ width, height: 844 });
      for (const hash of ['rewards', 'progress', 'trade', ...(miniPay ? [] : ['referrals'])]) {
        await go(hash); await page.waitForTimeout(100);
        assert(await page.evaluate(() => { const main = document.querySelector('main'); return main.scrollWidth <= main.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth; }), `${hash} fits ${width}`);
        await screenshot(`features-${hash}-${width}${miniPay ? '-minipay' : ''}`);
      }
    }
    await page.setViewportSize({ width: 390, height: 844 });
    const callsBeforeGame = await page.evaluate(() => window.testWallet.calls.length);
    await go('create');
    for (const [width, height] of [[320,568], [390,844]]) {
      await page.setViewportSize({ width, height });
      for (const name of [/VS HOUSE.*Take on the House/, /RANKED.*Compete for/, /PRIVATE MATCH.*Bring a friend/]) {
        const mode = page.getByRole('button', { name });
        const tile = await mode.boundingBox();
        assert(tile && tile.y >= 0 && tile.y + tile.height <= height - 60, 'Mode fits above mobile navigation');
        await mode.click();
        const setup = page.getByRole('dialog');
        await setup.getByRole('button', { name: 'SELECT FIGHTER', exact: true }).waitFor();
        const action = await setup.getByRole('button', { name: 'SELECT FIGHTER', exact: true }).boundingBox();
        assert(action && action.y >= 0 && action.y + action.height <= height, 'Live fighter selection needs no scrolling');
        await setup.getByRole('button', { name: 'Close match setup', exact: true }).click();
      }
    }
    await page.getByRole('button', { name: /VS HOUSE.*Take on the House/ }).click();
    await button('SELECT FIGHTER').click(); await button('Meet your opponent').click(); await page.getByRole('heading', { name: 'KNOW YOUR RIVAL' }).waitFor(); await page.getByText('HOUSE · FIRST TO THREE', { exact: true }).waitFor(); await button('Build your order').click();
    const choose = async () => { await page.getByText('Your sequence').waitFor(); for (const card of cheap) { await page.getByRole('button', { name: new RegExp('^' + card.name + ',') }).click(); await button('Add to sequence').click(); } await button('Review & lock order').click(); await button('Lock order & fight').click(); };
    const finish = async () => { await page.locator('[data-screen="combat"]').waitFor(); for (let i = 0; i < 24; i++) { if (await button('See round result').count()) { await button('See round result').click(); break; } if (await button('Skip animation').count()) await button('Skip animation').click(); else if (await button('Next clash').count()) await button('Next clash').click(); await page.waitForTimeout(50); } await page.locator('[data-screen="result"]').waitFor(); };
    await choose(); await page.locator('[data-screen="waiting"]').waitFor();
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 }); await button('RESUME SAVED MATCH').click(); await finish();
    assert.equal(mutations.filter(m => m.path === '/api/match/vshouse/resolve').length, 1, 'Resume reads cached server result after lost response');
    await button('Prepare next round').click(); assert.equal(await page.getByRole('button', { name: /^Move \d:/ }).count(), 0);
    await choose(); await finish(); await button('Prepare next round').click(); await choose(); await finish(); await page.getByRole('heading', { name: '225 POINTS EARNED' }).waitFor();
    assert.deepEqual(mutations.filter(m => m.path === '/api/match/vshouse/resolve').map(m => m.body.expectedRound), [1,2,3]);
    if (!miniPay) {
      await button('RETURN TO HOMEPAGE').click(); await go('tournament'); await button('HARD').click(); await button('ENTER THE UPPER CHAMBER').click(); await button('Meet your opponent').click();
      for (let fight = 0; fight < 5; fight++) {
        await button('Build your order').click();
        for (let round = 0; round < 3; round++) { await choose(); await finish(); if (round < 2) await button('Prepare next round').click(); }
        if (fight < 4) await button('MEET THE NEXT OPPONENT').click();
      }
      await button('SAVE CHAMBER COMPLETION').click(); await page.getByText('Chamber result recorded · 5000 points. Cash prizes are paused.', { exact: true }).waitFor(); await screenshot('features-chamber-complete');
      const starts = mutations.filter(m => m.path === '/api/match/vshouse/start' && m.method === 'POST').slice(-5);
      assert.deepEqual(starts.map(m => m.body.opponentCharacterId), ['kenji', 'riven', 'zane', 'elara', 'kaira']);
      assert(mutations.filter(m => m.path === '/api/match/vshouse/resolve').slice(-6).every(m => m.body.difficulty === 3));
    }
    await button('RETURN TO HOMEPAGE').click(); await button('Play').click(); await page.getByRole('button', { name: /PRIVATE MATCH.*Bring a friend/ }).click(); await button('SELECT FIGHTER').click(); await button('Meet your opponent').click(); await page.getByRole('heading', { name: 'MATCH LOBBY' }).waitFor();
    const create = mutations.findLast(m => m.body?.action === 'keepalive' && m.body.privateRoom); assert(create, 'Private room explicitly hides discovery');
    await button('CONFIRM SPONSORED ENTRY').click(); await button('RETRY ENTRY CONFIRMATION').click(); await button('Build your order').click();
    const entries = mutations.filter(m => m.path === '/api/season-pass/enter'); assert.equal(entries[1].body.txHash, HASH, 'Entry retries reuse the submitted receipt'); await choose(); await finish();
    assert(mutations.some(m => m.body?.action === 'submit' && m.body.round === 1));
    await button('Prepare next round').click(); await choose(); await page.locator('[data-screen="waiting"]').waitFor();
    await button('Go back').click(); await button('Save & return home').click(); deferredRound();
    await page.waitForTimeout(4000); assert.equal(await page.locator('[data-screen="home"]').count(), 1, 'Background round completion does not pull the player out of Home');
    await button('RESUME SAVED MATCH').click(); await finish();
    await page.evaluate(B => window.testSwitchAccount(B), B); await page.locator('[data-screen="home"]').waitFor(); assert.equal(await button('RESUME SAVED MATCH').count(), 0, 'A different wallet cannot inherit the match');
    await go('join'); await page.getByLabel('ROOM CODE').fill('FOREIGN-ROOM'); await button('JOIN ARENA').click(); await button('Meet your opponent').click(); await page.getByRole('alert').filter({ hasText: 'This slot belongs to another wallet' }).waitFor();
    await button('Go back').click(); await button('End match').click(); await page.locator('[data-screen="home"]').waitFor(); assert.equal(await button('RESUME SAVED MATCH').count(), 0, 'A rejected join can be discarded without taking over another player’s slot');
    assert.equal(proofRequests, 0, 'Gameplay never requests wallet ownership proof');
    assert.equal(gameConnections, 2, 'One silent connection per account; reload reuses it');
    const gameplayWalletCalls = await page.evaluate(start => window.testWallet.calls.slice(start).map(c => c.method), callsBeforeGame);
    assert(!gameplayWalletCalls.some(method => /sign/i.test(method) || method === 'eth_sendTransaction'), 'No signing or zero-token transfers during House, private or sponsored entry');
    assert.deepEqual(errors, []);
    console.log('PASS: rewards and payout currency, duplicate claim tap, check-in, achievements, attunement, server forge, trade send/cancel/accept, responsive feature pages, live House lost-response recovery/three rounds/empty hands, private lobby/entry/multiplayer round, account isolation. All services mocked.');
  };
  return { handle, run };
};
