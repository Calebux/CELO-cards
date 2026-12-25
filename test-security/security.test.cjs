// Offline integration tests. Real isolated Redis/Lua; mocked chain and telemetry.
// Never loads .env.local or connects to a configured Redis or blockchain.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const crypto = require('node:crypto');
const ts = require('typescript');
const viem = require('viem');
const { privateKeyToAccount } = require('viem/accounts');
const { NextRequest, NextResponse } = require('next/server');
const exec = promisify(execFile);
const root = path.resolve(__dirname, '..');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'knock-security-'));
const socket = path.join(temp, 'redis.sock');
let server, chainTx = null, chainReceipt = null, sends = 0, registeredAgent = false, cardPerformance = {}, openRooms = new Set(), houseMatches = [], identityReads = 0;
const env = { NEXT_PUBLIC_ARENA_ADDRESS: '0x' + '8'.repeat(40), ENABLE_RANKED_SPONSORSHIP: 'true', TREASURY_PRIVATE_KEY: '0x' + '4'.repeat(64) };
const A = privateKeyToAccount('0x' + '1'.repeat(64));
const B = privateKeyToAccount('0x' + '2'.repeat(64));
const C = privateKeyToAccount('0x' + '3'.repeat(64));
const a = A.address.toLowerCase(), b = B.address.toLowerCase(), c = C.address.toLowerCase();
const encode = v => typeof v === 'string' ? v : JSON.stringify(v);
const decode = v => { try { return JSON.parse(v); } catch { return v; } };
async function command(...args) {
  const { stdout } = await exec('redis-cli', ['-s', socket, '--json', ...args.map(String)]);
  if (stdout.startsWith('error:')) throw Error(stdout);
  return JSON.parse(stdout);
}
const redis = {
  get: async k => decode(await command('GET', k)),
  set: (k, v, o = {}) => command('SET', k, encode(v), ...(o.nx ? ['NX'] : []), ...(o.ex ? ['EX', o.ex] : [])),
  keys: pattern => command('KEYS', pattern),
  del: (...keys) => command('DEL', ...keys),
  incr: k => command('INCR', k), incrby: (k, by) => command('INCRBY', k, by),
  expire: (k, seconds) => command('EXPIRE', k, seconds),
  smembers: k => command('SMEMBERS', k), sadd: (k, ...v) => command('SADD', k, ...v),
  srem: (k, ...v) => command('SREM', k, ...v),
  lpush: (k, ...v) => command('LPUSH', k, ...v), lrange: (k, start, end) => command('LRANGE', k, start, end),
  mget: async (...keys) => (await command('MGET', ...keys)).map(decode),
  eval: (script, keys, args) => command('EVAL', script, keys.length, ...keys, ...args),
  hset: (k, kv) => command('HSET', k, ...Object.entries(kv).flatMap(([f, v]) => [f, encode(v)])),
  hsetnx: (k, f, v) => command('HSETNX', k, f, encode(v)),
  hgetall: async k => Object.fromEntries(Object.entries(await command('HGETALL', k)).map(([f, v]) => [f, decode(v)])),
};
const noop = async () => {};
const storage = { isRedisConfigured: true, redis, getMatch: id => redis.get('match:' + id), setMatch: (id, m) => redis.set('match:' + id, m),
  deleteMatch: id => redis.del('match:' + id), getActiveMatchIdForAddress: async () => null,
  addToOpenMatches: async id => { openRooms.add(id); }, removeFromOpenMatches: async id => { openRooms.delete(id); }, removeOpenMatchSummary: noop, setActiveMatchForAddress: noop, clearActiveMatchForAddress: noop, setOpenMatchSummary: noop };
const mocks = {
  'app/lib/redis.ts': storage,
  'app/lib/agentKey.ts': { isAgentKeyRequest: () => false },
  'app/lib/agentTrack.ts': { registerAgentWallet: noop, recordAgentPoints: noop },
  'app/lib/goodagent-server.ts': { resolveAgentStatus: async () => registeredAgent },
  'app/lib/leaderboard.ts': { recordMatchResult: noop, recordPlayerMatchOutcome: noop, recordMatchHistory: noop },
  'app/lib/bounty.ts': { recordBountyPoints: async () => true, BOUNTY_PARTICIPATION_POOL_USD: 10, BOUNTY_POOL_USD: 15, usdToGdollar: x => x * 1000, bountyDayUTC: () => '2026-01-02', bountyPausedOn: () => false, isBountyDayClosed: () => true, getBountyDayResult: async () => [] },
  'app/lib/opsActivity.ts': { recordHouseMatchActivity: noop, recordBlackMarketPurchaseActivity: noop, getHouseWinnerRewardActivity: async () => [], getPlayerHouseMatchActivity: async () => houseMatches, recordHouseWinnerRewardActivity: noop },
  'app/lib/cardProgressServer.ts': { getCardProgress: async () => ({ attunedCardIds: [], cardPerformance }), claimCardProgressRound: async () => false, recordResolvedCardPerformance: noop },
  'app/lib/signupMetrics.ts': { recordSignupSurface: noop, recordUsernameClaim: noop, resolveSignupSurface: () => 'web' },
  'app/lib/referralRewards.ts': { evaluateReferralQualification: noop },
  'app/lib/rankedTelemetry.ts': { recordRankedMatchTelemetry: noop, recordRankedRoundTelemetry: noop },
  'app/lib/telegram.ts': { sendTelegramNewMatchAlert: noop },
  'app/lib/arenaV2Server.ts': { attributeStakeOnChain: noop },
};
const client = { readContract: async () => { identityReads++; throw new Error("Unexpected identity read"); }, getTransaction: async () => chainTx, getTransactionReceipt: async () => chainReceipt,
  waitForTransactionReceipt: async () => chainReceipt, getBalance: async () => 10n ** 22n };
const external = {
  'next/server': { NextRequest, NextResponse },
  'viem': { ...viem, createPublicClient: () => client, createWalletClient: () => ({ writeContract: async () => { sends++; return '0x' + '9'.repeat(64); } }) },
  'viem/chains': require('viem/chains'), 'viem/accounts': require('viem/accounts'), 'node:crypto': crypto,
};
const cache = new Map();
function load(file) {
  file = path.resolve(root, file);
  if (!path.extname(file)) file += '.ts';
  const relative = path.relative(root, file);
  if (mocks[relative]) return mocks[relative];
  if (cache.has(file)) return cache.get(file).exports;
  if (!file.startsWith(root + '/app/')) throw Error('Blocked file: ' + file);
  const module = { exports: {} }; cache.set(file, module);
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  const requireSafe = id => { if (external[id]) return external[id]; if (id.startsWith('.')) return load(path.resolve(path.dirname(file), id)); throw Error('Blocked dependency: ' + id); };
  vm.runInNewContext('(function(exports, require, module){' + code + '\n})', { console, process: { env }, crypto, Date, Math, Map, Set, Buffer, BigInt, structuredClone, setTimeout, URL })(module.exports, requireSafe, module);
  return module.exports;
}
function request(body, cookie = '', url = 'https://offline.invalid/api', method = 'POST', origin = 'https://offline.invalid') {
  return new NextRequest(url, { method, headers: { 'Content-Type': 'application/json', 'x-ao-request': '1', origin, cookie }, ...(method !== 'GET' ? { body: JSON.stringify(body) } : {}) });
}
async function session(address) {
  const token = crypto.randomBytes(32).toString('hex');
  await redis.set('player-auth:session:' + token, { address, expiresAt: Date.now() + 60000 });
  return 'ao_player_session=' + token;
}
async function gameSession(address, cookie = '') {
  const response = await load('app/api/gameplay-session/route.ts').POST(request({ address }, cookie));
  assert.equal(response.status, 200);
  assert.equal(response.cookies.get('ao_player_session'), undefined, 'A game session never grants wallet authority');
  return 'ao_gameplay=' + response.cookies.get('ao_gameplay').value;
}
before(async () => {
  server = spawn('redis-server', ['--port', '0', '--unixsocket', socket, '--save', '', '--appendonly', 'no', '--dir', temp], { stdio: 'ignore' });
  server.on('error', () => {});
  for (let i = 0; i < 40; i++) { try { if (await command('PING') === 'PONG') return; } catch {} await new Promise(r => setTimeout(r, 50)); }
  throw Error('Local redis-server and redis-cli are required for security tests');
});
after(async () => { if (server && server.exitCode === null) { const exited = new Promise(r => server.once('exit', r)); server.kill('SIGTERM'); await exited; } fs.rmSync(temp, { recursive: true, force: true }); });
beforeEach(async () => { await command('FLUSHDB'); chainTx = null; chainReceipt = null; sends = 0; storage.isRedisConfigured = true; registeredAgent = false; cardPerformance = {}; openRooms.clear(); houseMatches = []; identityReads = 0; });

test('real wallet signature establishes a browser-bound session, wrong signer and replays fail', async () => {
  const route = load('app/api/player-auth/route.ts');
  const message = load('app/lib/playerAuthMessage.ts');
  const challengeResponse = await route.GET(request(null, '', 'https://offline.invalid/api/player-auth?address=' + a, 'GET'));
  const { challenge } = await challengeResponse.json();
  const cookie = 'ao_player_challenge=' + challengeResponse.cookies.get('ao_player_challenge').value;
  const payload = { domain: message.PLAYER_AUTH_DOMAIN, types: message.PLAYER_AUTH_TYPES, primaryType: 'AccountSession', message: message.playerAuthMessage(challenge) };
  const wrong = await B.signTypedData(payload);
  assert.equal((await route.POST(request({ signature: wrong }, cookie))).status, 401);
  const signature = await A.signTypedData(payload);
  assert.equal((await route.POST(request({ signature }))).status, 401);
  const response = await route.POST(request({ signature }, cookie));
  assert.equal(response.status, 200);
  const sessionCookie = 'ao_player_session=' + response.cookies.get('ao_player_session').value;
  const auth = load('app/lib/playerAuth.ts');
  assert.equal(await auth.requirePlayerSession(request({}, sessionCookie), a), a);
  assert.equal((await auth.requirePlayerSession(request({}, sessionCookie), b)).status, 401);
  assert.equal((await auth.requirePlayerSession(request({}, sessionCookie, undefined, undefined, 'https://attacker.invalid'), a)).status, 403);
  assert.equal((await route.POST(request({ signature }, cookie))).status, 401);
});

test('MiniPay transaction proof must match the exact wallet, challenge and successful receipt', async () => {
  const route = load('app/api/player-auth/route.ts');
  const msg = load('app/lib/playerAuthMessage.ts');
  const response = await route.GET(request(null, '', 'https://offline.invalid/api/player-auth?address=' + a, 'GET'));
  const { challenge } = await response.json();
  const cookie = 'ao_player_challenge=' + response.cookies.get('ao_player_challenge').value;
  const txHash = '0x' + '8'.repeat(64);
  chainReceipt = { status: 'success' };
  chainTx = { from: b, to: load('app/lib/cusd.ts').CUSD_CONTRACT, value: 0n, input: msg.playerAuthTransactionData(challenge) };
  assert.equal((await route.POST(request({ txHash }, cookie))).status, 401);
  chainTx.from = a; chainReceipt.status = 'reverted';
  assert.equal((await route.POST(request({ txHash }, cookie))).status, 401);
  chainReceipt.status = 'success';
  assert.equal((await route.POST(request({ txHash }, cookie))).status, 200);
});

test('unsigned and wrong-wallet mutations cannot change trades, usernames, house matches or sponsorship', async () => {
  const cookie = await session(b);
  const { CARDS, CHARACTERS } = load('app/lib/gameData.ts');
  const card = CARDS.find(c => c.isPremium).id;
  await redis.sadd('owned-premium:' + a, card);
  await redis.set('user:addr:' + a, 'victim');
  const cases = [
    ['app/api/trade/route.ts', { fromAddress: a, toAddress: b, offeredCardId: card }],
    ['app/api/username/route.ts', { address: a, username: 'stolen' }],
    ['app/api/match/vshouse/start/route.ts', { matchId: 'victim', playerAddress: a, playerCharacterId: CHARACTERS[0].id, opponentCharacterId: CHARACTERS[1].id }],
    ['app/api/season-pass/enter/route.ts', { matchId: 'victim', address: a, role: 'host' }],
  ];
  for (const [file, body] of cases) {
    for (const token of ['', cookie]) assert.equal((await load(file).POST(request(body, token))).status, 401, file);
  }
  assert.deepEqual(await redis.smembers('owned-premium:' + a), [card]);
  assert.equal(await redis.get('user:addr:' + a), 'victim');
  assert.equal(sends, 0);
});

test('concurrent trade acceptance moves a paid card exactly once and retries do not duplicate it', async () => {
  const { createTradeOffer, applyTradeAction } = load('app/lib/cardTrade.ts');
  const card = load('app/lib/gameData.ts').CARDS.find(c => c.isPremium).id;
  await redis.sadd('owned-premium:' + a, card);
  const offers = await Promise.all([b, c].map(toAddress => createTradeOffer(a, toAddress, card, null)));
  const results = await Promise.all(offers.map(o => applyTradeAction(o.id, o.toAddress, 'accept')));
  assert.equal(results.filter(v => v === 'ok').length, 1);
  assert.equal((await redis.smembers('owned-premium:' + b)).length + (await redis.smembers('owned-premium:' + c)).length, 1);
  assert.equal((await redis.smembers('owned-premium:' + a)).length, 0);
  assert.ok((await Promise.all(offers.map(o => applyTradeAction(o.id, o.toAddress, 'accept')))).every(v => v !== 'ok'));
});

test('username uniqueness and both ownership mappings survive competing claims', async () => {
  const { claimUsername } = load('app/lib/usernameClaim.ts');
  const results = await Promise.all([claimUsername(a, 'Name'), claimUsername(b, 'name')]);
  assert.equal(results.filter(Boolean).length, 1);
  const owner = await redis.get('user:name:name');
  assert.equal((await redis.get('user:addr:' + owner)).toLowerCase(), 'name');
  assert.equal(await claimUsername(owner, 'NewName'), true);
  assert.equal(await redis.get('user:name:name'), null);
  assert.equal(await redis.get('user:name:newname'), owner);
});

test('a receipt grants exactly one product across simultaneous card/pass requests, with safe retries and legacy blocking', async () => {
  const { fulfillPayment } = load('app/lib/paymentLedger.ts');
  const card = { kind: 'card', address: a, item: 'premium', txHash: '0x' + 'a'.repeat(64) };
  const pass = { ...card, kind: 'pass', item: 'day', durationMs: 86400000 };
  const results = await Promise.all([fulfillPayment(card), fulfillPayment(pass)]);
  assert.equal(results.filter(v => v === 'granted').length, 1);
  assert.equal(results.filter(v => v === 'used').length, 1);
  assert.equal(await fulfillPayment(results[0] === 'granted' ? card : pass), 'already');
  const legacyHash = '0x' + 'b'.repeat(64);
  await redis.set('black-market-tx:' + legacyHash, '1');
  assert.equal(await fulfillPayment({ ...pass, txHash: legacyHash }), 'used');
});

test('atomic admissions allow only two free matches across house and ranked, retries cost once, paid access works', async () => {
  const { admitGame } = load('app/lib/gameAdmission.ts');
  const results = await Promise.all(Array.from({ length: 8 }, (_, i) => admitGame(a, 'm' + i, i % 2 ? 'house' : 'ranked')));
  assert.equal(results.filter(Boolean).length, 2);
  assert.equal(await redis.get('free-games:' + a), 2);
  const winner = results.findIndex(Boolean);
  assert.equal(await admitGame(a, 'm' + winner, winner % 2 ? 'house' : 'ranked'), true);
  assert.equal(await redis.get('free-games:' + a), 2);
  await redis.set('season-pass:' + a, { expiry: Date.now() + 100000 });
  assert.equal(await admitGame(a, 'paid', 'house'), true);
  assert.equal(await redis.get('free-games:' + a), 2);
});

test('house start cannot bypass exhausted free games; duplicate/over-budget decks fail and legal play works', async () => {
  const { CARDS, CHARACTERS } = load('app/lib/gameData.ts');
  const start = load('app/api/match/vshouse/start/route.ts');
  const resolve = load('app/api/match/vshouse/resolve/route.ts');
  const cookie = await session(a);
  const cheap = CARDS.filter(c => !c.isPremium && !c.isWild).sort((a,b) => a.energyCost - b.energyCost).slice(0,5).map(c => c.id);
  const body = { matchId: 'house-test', playerAddress: a, playerCharacterId: CHARACTERS[0].id, opponentCharacterId: CHARACTERS[1].id, difficulty: 1, playerOrderCardIds: cheap };
  await redis.set('free-games:' + a, 2);
  assert.equal((await start.POST(request(body, cookie))).status, 402);
  assert.equal((await resolve.POST(request(body, cookie))).status, 402);
  await redis.set('free-games:' + a, 0);
  assert.equal((await start.POST(request(body, cookie))).status, 200);
  assert.equal((await resolve.POST(request({ ...body, playerOrderCardIds: Array(5).fill('finisher') }, cookie))).status, 400);
  const expensive = CARDS.filter(c => !c.isPremium && !c.isWild).sort((a,b) => b.energyCost - a.energyCost).slice(0,5).map(c => c.id);
  assert.equal((await resolve.POST(request({ ...body, playerOrderCardIds: expensive }, cookie))).status, 400);
  const valid = await resolve.POST(request(body, cookie));
  assert.equal(valid.status, 200, JSON.stringify(await valid.json()));
  assert.equal(await redis.get('free-games:' + a), 1);
});

test('ranked mutations bind slots and modes; unrelated wallets cannot remove or change a match', async () => {
  const route = load('app/api/match/[matchId]/route.ts');
  const ca = await session(a), cb = await session(b);
  const ctx = { params: Promise.resolve({ matchId: 'ranked-test' }) };
  const keepalive = { role: 'host', address: a, mode: 'ranked', action: 'keepalive' };
  assert.equal((await route.PATCH(request(keepalive), ctx)).status, 401);
  assert.equal((await route.PATCH(request(keepalive, ca), ctx)).status, 200);
  assert.equal((await route.PATCH(request({ ...keepalive, address: b }, cb), ctx)).status, 403);
  assert.equal((await route.PATCH(request({ ...keepalive, mode: 'tournament' }, ca), ctx)).status, 409);
  assert.equal((await route.DELETE(request({}, cb, undefined, 'DELETE'), ctx)).status, 403);
  const character = load('app/lib/gameData.ts').CHARACTERS[0].id;
  assert.equal((await route.POST(request({ role: 'host', address: b, characterId: character }, cb), ctx)).status, 403);
  assert.equal((await route.POST(request({ role: 'host', address: a, characterId: character }, ca), ctx)).status, 200);
  assert.equal((await route.DELETE(request({}, ca, undefined, 'DELETE'), ctx)).status, 200);
  assert.equal((await route.PATCH(request(keepalive, ca), ctx)).status, 409);
  assert.equal((await route.POST(request({ role: 'host', address: a, characterId: character }, ca), ctx)).status, 409);
});

test('sponsorship intents are durable, concurrent requests reserve once, daily budgets apply', async () => {
  const { reserveSponsorship } = load('app/lib/sponsorship.ts');
  const results = await Promise.all(Array.from({ length: 5 }, () => reserveSponsorship('one', 'host', a)));
  assert.equal(results.filter(v => v === 'ok').length, 1);
  for (let i = 0; i < 9; i++) assert.equal(await reserveSponsorship('m' + i, 'host', a), 'ok');
  assert.equal(await reserveSponsorship('limit', 'host', a), 'limit');
  assert.equal(await command('TTL', 'sponsor-intent:one:host'), -1);
  await redis.set('sponsor-day:' + new Date().toISOString().slice(0,10), 100);
  assert.equal(await reserveSponsorship('global-limit', 'host', b), 'limit');
});

test('missing authentication storage fails closed', async () => {
  storage.isRedisConfigured = false;
  assert.equal((await load('app/lib/playerAuth.ts').requirePlayerSession(request({}), a)).status, 503);
  assert.equal(await load('app/lib/matchLock.ts').withMatchLock('no-db', () => assert.fail('must not execute'), () => 'busy'), 'busy');
});

test('ranked entry attempts consume admission before treasury sends, and retries never send twice', async () => {
  const route = load('app/api/season-pass/enter/route.ts');
  const cookie = await session(a);
  for (let i = 0; i < 3; i++) {
    const matchId = 'entry-' + i;
    await redis.set('match:' + matchId, { mode: 'ranked', host: { address: a }, joiner: { address: b } });
    const response = await route.POST(request({ address: a, matchId, role: 'host' }, cookie));
    // Mock receipts remain pending: never mark an unconfirmed entry as paid.
    assert.equal(response.status, i < 2 ? 409 : 402);
  }
  assert.equal(sends, 2);
  assert.equal(await redis.get('free-games:' + a), 2);
  assert.equal((await route.POST(request({ address: a, matchId: 'entry-0', role: 'host' }, cookie))).status, 409);
  assert.equal(sends, 2);
  assert.equal((await redis.get('match:entry-0')).hostWagerTx, undefined);
});

test('both purchase routes share receipt protection after actual mocked on-chain verification', async () => {
  const constants = load('app/lib/cusd.ts');
  chainTx = { from: a, to: constants.TREASURY_ADDRESS, value: 37500000000000000000n };
  chainReceipt = { status: 'success', blockNumber: 1n };
  const txHash = '0x' + '7'.repeat(64);
  const cardRoute = load('app/api/black-market/purchase/route.ts');
  const passRoute = load('app/api/season-pass/route.ts');
  const card = await cardRoute.POST(request({ address: a, cardId: 'rko', currency: 'celo', txHash }));
  assert.equal(card.status, 200, JSON.stringify(await card.json()));
  const pass = await passRoute.POST(request({ address: a, plan: 'weekly', currency: 'celo', txHash }));
  assert.equal(pass.status, 409, JSON.stringify(await pass.json()));
  assert.equal(await redis.get('season-pass:' + a), null);
  assert.equal((await cardRoute.POST(request({ address: a, cardId: 'rko', currency: 'celo', txHash }))).status, 200);
});

test('card checkout and fulfillment fail closed without storage; readiness recovers', async () => {
  const route = load('app/api/black-market/purchase/route.ts');
  const url = 'https://offline.invalid/api/black-market/purchase?checkout=1';
  storage.isRedisConfigured = false;
  try {
    assert.equal((await route.GET(request(undefined, '', url, 'GET'))).status, 503);
    assert.equal((await route.POST(request({ address: a, cardId: 'rko', currency: 'celo', txHash: '0x' + '8'.repeat(64) }))).status, 503);
    assert.deepEqual(await redis.smembers('owned-premium:' + a), []);
  } finally { storage.isRedisConfigured = true; }
  const ready = await route.GET(request(undefined, '', url, 'GET'));
  assert.equal(ready.status, 200);
  assert.deepEqual(await ready.json(), { ready: true });
  assert.equal(ready.headers.get('cache-control'), 'no-store');
});

test('real Redis match locks serialize one match while allowing independent matches', async () => {
  const { withMatchLock } = load('app/lib/matchLock.ts');
  let active = 0, maxActive = 0;
  const work = async () => {
    active++; maxActive = Math.max(maxActive, active);
    await new Promise(r => setTimeout(r, 150));
    active--; return 'ok';
  };
  const results = await Promise.all(Array.from({ length: 3 }, () => withMatchLock('same', work, () => 'busy')));
  assert.ok(results.every(v => v === 'ok'));
  assert.equal(maxActive, 1);
  maxActive = 0;
  await Promise.all(['first', 'second'].map(id => withMatchLock(id, work, () => 'busy')));
  assert.equal(maxActive, 2);
});


test('retired agent endpoints reject calls before contacting partners or mutating game state', async () => {
  for (const [file, method] of [
    ['app/api/agent/play-once/route.ts', 'POST'],
    ['app/api/agent/leaderboard/route.ts', 'GET'],
    ['app/api/goodagent/deploys/route.ts', 'GET'],
    ['app/api/goodagent/deploy/[deployId]/status/route.ts', 'GET'],
    ['app/api/goodagent/deploy/[deployId]/control/route.ts', 'POST'],
  ]) {
    const result = await load(file)[method]();
    assert.equal(result.status, 410, file);
    assert.equal((await result.json()).code, 'AGENTS_RETIRED');
  }
  assert.equal(sends, 0);
});

test('legacy agent keys and registered agent wallets cannot start or resolve House matches', async () => {
  const { CHARACTERS } = load('app/lib/gameData.ts');
  const cookie = await session(a);
  const body = { matchId: 'retired-agent', playerAddress: a, playerCharacterId: CHARACTERS[0].id, opponentCharacterId: CHARACTERS[1].id };
  for (const file of ['app/api/match/vshouse/start/route.ts', 'app/api/match/vshouse/resolve/route.ts']) {
    const route = load(file);
    const keyed = request(body);
    keyed.headers.set('x-agent-key', 'any-old-key');
    assert.equal((await route.POST(keyed)).status, 410);
    registeredAgent = true;
    assert.equal((await route.POST(request(body, cookie))).status, 410);
    registeredAgent = false;
    assert.equal((await route.POST(request(body))).status, 401, 'Human requests still need a session');
  }
  assert.equal(await redis.get('free-games:' + a), null, 'Retired calls do not consume free matches');
  assert.equal(await redis.get('match:vshouse:' + a), null, 'Retired calls do not create match state');
});


test('House HTTP retries replay exactly one saved round; changed orders and skipped rounds are rejected', async () => {
  const { CARDS, CHARACTERS } = load('app/lib/gameData.ts');
  const start = load('app/api/match/vshouse/start/route.ts');
  const resolve = load('app/api/match/vshouse/resolve/route.ts');
  const cookie = await session(a);
  const ids = CARDS.filter(c => !c.isPremium && !c.isWild).sort((a,b) => a.energyCost - b.energyCost).slice(0,5).map(c => c.id);
  const body = { matchId: 'retry-house', playerAddress: a, playerCharacterId: CHARACTERS[0].id, opponentCharacterId: CHARACTERS[1].id, difficulty: 1, playerOrderCardIds: ids, expectedRound: 1 };
  assert.equal((await start.POST(request(body, cookie))).status, 200);
  const first = await resolve.POST(request(body, cookie)); assert.equal(first.status, 200);
  const result = await first.json();
  const retried = await resolve.POST(request(body, cookie)); assert.equal(retried.status, 200);
  assert.deepEqual(await retried.json(), result);
  assert.equal((await redis.get('match:vshouse:' + a)).roundNumber, 2);
  assert.equal((await resolve.POST(request({ ...body, playerOrderCardIds: [...ids].reverse() }, cookie))).status, 409);
  assert.equal((await resolve.POST(request({ ...body, expectedRound: 3 }, cookie))).status, 409);
  assert.equal((await start.GET(request(null, '', 'https://offline.invalid/api?address=' + a, 'GET'))).status, 401);
  const recovered = await start.GET(request(null, cookie, 'https://offline.invalid/api?address=' + a, 'GET'));
  assert.deepEqual((await recovered.json()).state.lastResponse.data, result);
  assert.equal(await redis.get('free-games:' + a), 1);
});

test('private rooms stay out of discovery; ranked entry and round locks cannot be bypassed', async () => {
  const route = load('app/api/match/[matchId]/route.ts');
  const { CARDS, CHARACTERS } = load('app/lib/gameData.ts');
  const ca = await session(a), cb = await session(b), id = 'private-integration';
  const ctx = { params: Promise.resolve({ matchId: id }) };
  await route.PATCH(request({ role: 'host', address: a, action: 'keepalive', mode: 'ranked', privateRoom: true }, ca), ctx);
  await route.POST(request({ role: 'host', address: a, characterId: CHARACTERS[0].id }, ca), ctx);
  assert(!openRooms.has(id));
  await route.POST(request({ role: 'joiner', address: b, characterId: CHARACTERS[1].id }, cb), ctx);
  const cardIds = CARDS.filter(c => !c.isPremium && !c.isWild).sort((a,b) => a.energyCost-b.energyCost).slice(0,5).map(c => c.id);
  const payload = { action: 'submit', role: 'host', address: a, round: 1, cardIds };
  assert.equal((await route.PATCH(request(payload, ca), ctx)).status, 409, 'Both entries required');
  const match = await storage.getMatch(id); match.hostWagerTx = '0x' + '9'.repeat(64); match.joinerWagerTx = match.hostWagerTx; await storage.setMatch(id, match);
  assert.equal((await route.PATCH(request({ ...payload, round: 3 }, ca), ctx)).status, 409);
  assert.equal((await route.PATCH(request(payload, ca), ctx)).status, 200);
  assert.equal((await route.PATCH(request({ ...payload, cardIds: [...cardIds].reverse() }, ca), ctx)).status, 409);
  assert.equal((await route.PATCH(request({ ...payload, role: 'joiner', address: b }, cb), ctx)).status, 200);
  const resolved = await (await route.GET(request(null, ca, 'https://offline.invalid/api?role=host&round=1', 'GET'), ctx)).json();
  assert.equal(resolved.slots.length, 5);
  assert.equal((await route.PATCH(request({ ...payload, round: 2 }, ca), ctx)).status, 200);
  const recovered = await (await route.GET(request(null, cb, 'https://offline.invalid/api?role=joiner&round=1', 'GET'), ctx)).json();
  assert.equal(recovered.round, 1);
  assert.equal(recovered.slots[0].playerCard.id, resolved.slots[0].opponentCard.id);
  assert.equal(recovered.hostWins, resolved.opponentWins);
});

test('forge rejects forged client stats and foreign wallets; earned mastery is recorded once', async () => {
  const route = load('app/api/nft/mint/route.ts');
  const { CARDS } = load('app/lib/gameData.ts');
  const cardId = CARDS.find(c => !c.isPremium && !c.isWild).id;
  const stats = { timesPlayed: 100, clashWins: 100, totalKnock: 1000, matchWins: 100, bestKnock: 100 };
  const body = { address: a, cardId, stats, txHash: '0x' + '5'.repeat(64) };
  assert.equal((await route.POST(request(body))).status, 401);
  assert.equal((await route.POST(request(body, await session(b)))).status, 401);
  const cookie = await session(a);
  assert.equal((await route.POST(request(body, cookie))).status, 400, 'Browser stats do not unlock mastery');
  cardPerformance = { [cardId]: stats };
  const responses = await Promise.all([route.POST(request(body, cookie)), route.POST(request(body, cookie))]);
  assert(responses.every(r => [200,409].includes(r.status)));
  const minted = await redis.get('nft:' + a + ':' + cardId);
  assert(minted); assert.equal(minted.txHash, null);
  assert.equal((await command('KEYS', 'nft:' + a + ':*')).length, 1);
});

test('daily check-in is authenticated and concurrent requests award one check-in', async () => {
  const route = load('app/api/streak/route.ts');
  assert.equal((await route.POST(request({ address: a }))).status, 401);
  const cookie = await session(a);
  const results = await Promise.all([route.POST(request({ address: a }, cookie)), route.POST(request({ address: a }, cookie))]);
  const bodies = await Promise.all(results.map(r => r.json()));
  assert.equal(bodies.filter(r => r.bonusPoints > 0).length, 1);
  assert.equal((await redis.get('streak:' + a)).count, 1);
});

test('reward claims support wallet-bound sessions without personal_sign and still enforce eligibility', async () => {
  for (const path of ['app/api/bounty/claim/route.ts', 'app/api/house-winner/claim/route.ts']) {
    const route = load(path), body = { address: a, day: '2026-01-01', minipay: true, isMiniPay: true };
    assert.equal((await route.POST(request(body))).status, 401);
    assert.equal((await route.POST(request(body, await session(b)))).status, 401);
    const valid = await route.POST(request(body, await session(a)));
    assert([403,409].includes(valid.status), 'A session is not prize eligibility');
  }
  assert.equal(sends, 0);
});

test('self-paid entry checks admission and pending sponsorship before opening a wallet', async () => {
  const route = load('app/api/season-pass/enter/route.ts');
  const cookie = await session(a), body = { address: a, matchId: 'preflight-entry', role: 'host', prepare: true };
  await redis.set('match:' + body.matchId, { mode: 'ranked', host: { address: a }, joiner: { address: b } });
  await redis.set('free-games:' + a, 2);
  assert.equal((await route.POST(request(body, cookie))).status, 402);
  await redis.set('free-games:' + a, 0);
  const first = await route.POST(request(body, cookie)); assert.equal(first.status, 200);
  assert.equal((await first.json()).ready, true);
  assert.equal((await route.POST(request(body, cookie))).status, 200);
  assert.equal(await redis.get('free-games:' + a), 1);
  await redis.set('sponsor-intent:' + body.matchId + ':host', 'reserved');
  assert.equal((await route.POST(request(body, cookie))).status, 409);
  await redis.set('season-pass-entry:' + body.matchId + ':host', '0x' + '9'.repeat(64));
  const recovered = await (await route.POST(request(body, cookie))).json();
  assert.equal(recovered.txHash, '0x' + '9'.repeat(64));
  assert.equal(sends, 0);
});


test('MiniPay House completion awards server-verified points without GoodDollar identity reads', async () => {
  const route = load('app/api/house-winner/route.ts');
  houseMatches = Array.from({ length: 5 }, (_, i) => ({ matchId: 'chamber-' + i, playerAddress: a, playerCharacterId: 'kaira', opponentCharacterId: i === 4 ? 'kaira' : ['kenji', 'riven', 'zane', 'elara'][i], chosenDifficulty: 2, difficulty: i >= 3 ? 3 : 2, outcome: 'win', playerRoundsWon: 3, opponentRoundsWon: 0, completedAt: Date.now() - 5000 + i * 1000 }));
  const body = { matchId: 'chamber-4', playerAddress: a, playerCharacterId: 'kaira', opponentCharacterId: 'kaira', isMiniPay: true };
  const response = await route.POST(request(body, await session(a)));
  assert.equal(response.status, 200);
  const data = await response.json(); assert.equal(data.pointsAwarded, 5000);
  assert.equal(identityReads, 0, 'No GoodDollar identity lookup in MiniPay');
  const replay = await (await route.POST(request(body, await session(a)))).json();
  assert.equal(replay.pointsAwarded, 0); assert.match(replay.message, /cash prize is paused/i);
});

test('silent gameplay sessions start and resume House; another browser cannot control that match or use account APIs', async () => {
  const cookie = await gameSession(a), stranger = await gameSession(a);
  const start = load('app/api/match/vshouse/start/route.ts');
  const { CHARACTERS } = load('app/lib/gameData.ts');
  const body = { matchId: 'silent-house', playerAddress: a, playerCharacterId: CHARACTERS[0].id, opponentCharacterId: CHARACTERS[1].id };
  assert.equal((await start.POST(request(body, cookie))).status, 200);
  assert.equal((await start.POST(request(body, cookie))).status, 200);
  assert.equal(await redis.get('free-games:' + a), 1, 'Retry does not spend another free entry');
  assert.equal((await start.POST(request(body, stranger))).status, 403);
  assert.equal((await start.POST(request({ ...body, matchId: 'overwrite-active-house' }, stranger))).status, 403);
  assert.equal((await start.GET(request(null, cookie, 'https://offline.invalid/api/match/vshouse/start?address=' + a, 'GET'))).status, 200);
  const peek = await start.GET(request(null, stranger, 'https://offline.invalid/api/match/vshouse/start?address=' + a, 'GET'));
  assert.equal(peek.status, 200);
  assert.equal((await peek.json()).state, null, 'Another browser sees no match to resume, and is not asked to sign');
  const resolve = load('app/api/match/vshouse/resolve/route.ts');
  assert.equal((await resolve.POST(request(body, stranger))).status, 403);
  const saved = await redis.get('match:vshouse:' + a);
  await redis.set('match:vshouse:' + a, { ...saved, lastUpdated: Date.now() - 11 * 60 * 1000 });
  assert.equal((await start.POST(request({ ...body, matchId: 'replace-abandoned-house' }, stranger))).status, 200, 'An abandoned run never blocks a new one');
  assert.equal((await resolve.POST(request(body, cookie))).status, 403, 'The replaced run is gone');
  await redis.set('match:vshouse:' + a, saved);
  for (const file of ['app/api/trade/route.ts', 'app/api/bounty/claim/route.ts']) {
    const body = { address: a, fromAddress: a, toAddress: b, offeredCardId: load('app/lib/gameData.ts').CARDS.find(c => c.isPremium).id };
    assert.equal((await load(file).POST(request(body, cookie))).status, 401, file);
  }
  // A first username is open (a new MiniPay wallet cannot pay for the
  // confirmation); once a name exists, changing it needs the full proof.
  const username = load('app/api/username/route.ts');
  assert.equal((await username.POST(request({ address: a, username: 'firstname' }, cookie))).status, 200, 'First username needs no proof');
  assert.equal((await username.POST(request({ address: a, username: 'hijacked' }, stranger))).status, 401, 'Renaming needs proof');
  assert.equal(await redis.get('user:addr:' + a), 'firstname');
  assert.equal(await gameSession(b, cookie), cookie, 'Account switches retain this browser binding');
  assert.equal((await start.POST(request(body, cookie))).status, 401, 'Changed accounts cannot act as the old wallet');
  assert.equal(await gameSession(a, cookie), cookie);
  assert.equal((await start.POST(request(body, cookie))).status, 200);
  const cheap = load('app/lib/gameData.ts').CARDS.filter(c => !c.isPremium && !c.isWild).sort((a,b) => a.energyCost - b.energyCost).slice(0,5).map(c => c.id);
  const round = { ...body, expectedRound: 1, playerOrderCardIds: cheap };
  assert.equal((await resolve.POST(request(round, cookie))).status, 200, 'Silent session can resolve a legal round');
  assert.equal((await resolve.POST(request(round, cookie))).status, 200, 'Lost-response retry works without proof');
  assert.equal(sends, 0, 'No zero-token transaction or sponsorship for House');
});

test('silent multiplayer sessions bind each role and protect entry, hidden cards, quit and deletion', async () => {
  const route = load('app/api/match/[matchId]/route.ts');
  const host = await gameSession(a), rival = await gameSession(b), stranger = await gameSession(a);
  const ctx = { params: Promise.resolve({ matchId: 'silent-room' }) };
  const hostBody = { action: 'keepalive', role: 'host', address: a, mode: 'ranked' };
  assert.equal((await route.PATCH(request(hostBody, host), ctx)).status, 200);
  assert.equal((await route.POST(request({ role: 'host', address: a, characterId: 'kaira' }, host), ctx)).status, 200);
  assert.equal((await route.POST(request({ role: 'joiner', address: b, characterId: 'kenji' }, rival), ctx)).status, 200);
  assert.equal((await route.PATCH(request(hostBody, stranger), ctx)).status, 403);
  assert.equal((await route.PATCH(request({ ...hostBody, action: 'quit' }, stranger), ctx)).status, 403);
  assert.equal((await route.DELETE(request({}, stranger), ctx)).status, 403);
  const match = await redis.get('match:silent-room');
  match.host.cardIds = ['secret']; match.host.orderRound = match.round;
  await redis.set('match:silent-room', match);
  const poll = cookie => route.GET(request(null, cookie, 'https://offline.invalid/api/match/silent-room?role=host', 'GET'), ctx);
  assert.deepEqual((await (await poll(host)).json()).selfCardIds, ['secret']);
  assert.equal((await (await poll(stranger)).json()).selfCardIds, null);
  const entry = load('app/api/season-pass/enter/route.ts'), body = { address: a, matchId: 'silent-room', role: 'host', prepare: true };
  assert.equal((await entry.POST(request(body, stranger))).status, 403);
  assert.equal((await entry.POST(request(body, host))).status, 200);
  assert.equal(sends, 0);
  assert.equal((await route.PATCH(request({ ...hostBody, action: 'quit' }, host), ctx)).status, 200);
});

test('silent session issuance rejects cross-site requests and cannot capture a verified player slot', async () => {
  const route = load('app/api/gameplay-session/route.ts');
  assert.equal((await route.POST(request({ address: a }, '', undefined, undefined, 'https://attacker.invalid'))).status, 403);
  assert.equal((await route.POST(request({ address: 'bad' }))).status, 400);
  const game = await gameSession(a), verified = await session(a);
  const match = load('app/api/match/[matchId]/route.ts'), ctx = { params: Promise.resolve({ matchId: 'verified-room' }) };
  const body = { action: 'keepalive', role: 'host', address: a, mode: 'ranked' };
  assert.equal((await match.PATCH(request(body, verified), ctx)).status, 200);
  assert.equal((await match.PATCH(request(body, game), ctx)).status, 403);
});

test('House resolution failure returns JSON and the same saved round can be retried', async () => {
  const cookie = await gameSession(a);
  const { CARDS } = load('app/lib/gameData.ts');
  const start = load('app/api/match/vshouse/start/route.ts');
  const route = load('app/api/match/vshouse/resolve/route.ts');
  const body = { matchId: 'recover-house-error', playerAddress:a, playerCharacterId:'kaira', opponentCharacterId:'riven', difficulty:0 };
  assert.equal((await start.POST(request(body,cookie))).status,200);
  const payload = { ...body, expectedRound:1, playerOrderCardIds:CARDS.filter(c => !c.isWild && !c.isPremium).sort((a,b) => a.energyCost-b.energyCost).slice(0,5).map(c=>c.id) };
  const engine = load('app/lib/combatEngine.ts'), generate = engine.generateAIOrder;
  engine.generateAIOrder = () => { throw new Error('Simulated House generation failure'); };
  try {
    const failed = await route.POST(request(payload,cookie));
    assert.equal(failed.status,503);
    assert.equal((await failed.json()).code,'ROUND_RESOLUTION_FAILED');
    assert.equal((await redis.get('match:vshouse:'+a)).roundNumber,1);
  } finally { engine.generateAIOrder = generate; }
  const recovered = await route.POST(request(payload,cookie));
  assert.equal(recovered.status,200);
  const result = await recovered.json();
  assert.equal(result.slots.length,5);
  assert.equal(result.roundNumber,1);
  assert.deepEqual(await (await route.POST(request(payload,cookie))).json(),result,'Retry replays the same result');
  assert.equal(await redis.get('free-games:'+a),1,'Retry does not use another free match');
});

test('airtime streak: one day per Lagos day, milestones only while the programme is on', async () => {
  const lib = load('app/lib/airtimeStreak.ts');
  const day = n => Date.parse('2026-12-0' + n + 'T12:00:00Z');
  env.AIRTIME_REWARDS_ENABLED = 'false';
  assert.equal((await lib.recordPlayDay(a, day(1))).count, 1);
  env.AIRTIME_REWARDS_ENABLED = 'true'; env.AIRTIME_STREAK_ENABLED = 'true';
  try {
    assert.equal((await lib.recordPlayDay(a, day(1) + 3600e3)).count, 1, 'A second match the same day adds nothing');
    assert.equal((await lib.recordPlayDay(a, day(2))).count, 2);
    assert.equal((await lib.recordPlayDay(a, day(3))).count, 3);
    assert.deepEqual(Object.keys(await redis.hgetall('airtime:reached:' + a)).sort(), ['2', '3']);
    assert.equal((await lib.recordPlayDay(a, day(5))).count, 1, 'A missed day restarts the streak');
    assert.equal((await lib.getPlayStreak(a)).longest, 3);
    // 23:30 UTC is already the next day in Lagos.
    assert.equal(lib.lagosDay(Date.parse('2026-12-05T23:30:00Z')), '2026-12-06');
  } finally { env.AIRTIME_REWARDS_ENABLED = 'false'; env.AIRTIME_STREAK_ENABLED = 'false'; }
});

test('airtime claim: needs a confirmed session, a Nigerian number, a reached milestone and a verified identity, once per identity', async () => {
  const route = load('app/api/airtime/route.ts');
  const body = (over = {}) => ({ address: a, milestone: 2, phone: '0803 123 4567', network: 'mtn', ...over });
  const original = client.readContract;
  let rootFor = () => '0x0000000000000000000000000000000000000000';
  client.readContract = async ({ args }) => rootFor(args[0]);
  env.AIRTIME_REWARDS_ENABLED = 'true'; env.AIRTIME_STREAK_ENABLED = 'true';
  try {
    const cookie = await session(a);
    assert.equal((await route.POST(request(body(), await gameSession(a)))).status, 401, 'A gameplay session cannot claim money');
    assert.equal((await route.POST(request(body({ phone: '+44 7700 900123' }), cookie))).status, 400, 'Nigeria only');
    assert.equal((await route.POST(request(body(), cookie))).status, 403, 'Milestone not reached');
    await redis.hset('airtime:reached:' + a, { '2': Date.now() });
    assert.equal((await route.POST(request(body(), cookie))).status, 403, 'Unverified identity');
    rootFor = () => a;
    const ok = await route.POST(request(body({ phone: '+2348031234567' }), cookie));
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).amountNgn, 100);
    // A second wallet linked to the same GoodDollar identity cannot collect it again.
    rootFor = () => a;
    await redis.hset('airtime:reached:' + b, { '2': Date.now() });
    assert.equal((await route.POST(request(body({ address: b }), await session(b)))).status, 409);
    const [row] = await load('app/lib/airtimeStreak.ts').listAirtimeRewards();
    assert.equal(row.phone, '08031234567'); assert.equal(row.status, 'queued'); assert.equal(row.root, a);
    const view = await (await route.GET(request(null, '', 'https://offline.invalid/api/airtime?address=' + a, 'GET'))).json();
    assert.equal(view.milestones[0].claim.status, 'queued');
    assert.equal(JSON.stringify(view).includes('0803'), false, 'The public view never carries the number');
  } finally { client.readContract = original; env.AIRTIME_REWARDS_ENABLED = 'false'; env.AIRTIME_STREAK_ENABLED = 'false'; }
});

test('welcome airtime: new verifier + claimed G$ today + season pass, once per identity, runs without the streak ladder, never needs a vote', async () => {
  const route = load('app/api/airtime/route.ts');
  const body = (over = {}) => ({ address: a, milestone: 1, phone: '0803 765 4321', network: 'airtel', ...over });
  const original = client.readContract;
  let root = '0x0000000000000000000000000000000000000000', entitlement = 5n, added = Date.parse('2026-12-01T22:59:59Z') / 1000, identityDown = false;
  const now = Math.floor(Date.now() / 1000);
  client.readContract = async ({ functionName }) => {
    if (functionName === 'checkEntitlement') return entitlement;
    if (functionName !== 'identities') return root;
    if (identityDown) throw Error('RPC unavailable');
    return [BigInt(now), BigInt(added), '', 42220n, 1];
  };
  const welcomeOf = async who => (await (await route.GET(request(null, '', 'https://offline.invalid/api/airtime?address=' + who, 'GET'))).json()).welcome;
  const refused = async (res, status, pattern, why) => { assert.equal(res.status, status, why); assert.match((await res.json()).error, pattern, why); };
  env.AIRTIME_REWARDS_ENABLED = 'true'; env.AIRTIME_STREAK_ENABLED = 'false';
  try {
    const cookie = await session(a);
    assert.equal((await route.POST(request(body(), cookie))).status, 403, 'Unverified');
    root = a;
    await redis.set('season-pass:' + a, { expiry: Date.now() + 864e5, plan: 'weekly' });
    entitlement = 0n;
    await refused(await route.POST(request(body(), cookie)), 403, /new to GoodDollar/, 'First verified a second before launch, renewed today');
    assert.equal(await welcomeOf(a), null, 'The offer is hidden from earlier verifiers');
    identityDown = true;
    await refused(await route.POST(request(body(), cookie)), 503, /retry/, 'An unreadable first-verified date never pays');
    identityDown = false;
    added = Date.parse('2026-12-01T23:00:00Z') / 1000; // midnight in Lagos on launch day
    entitlement = 5n;
    await refused(await route.POST(request(body(), cookie)), 403, /Claim your free G\$/, 'Verified but has not claimed G$ today');
    assert.equal((await route.POST(request(body({ milestone: 2 }), cookie))).status, 403, 'Streak ladder is off');
    entitlement = 0n;
    await redis.del('season-pass:' + a);
    await refused(await route.POST(request(body(), cookie)), 403, /season pass/, 'No pass');
    assert.deepEqual(await welcomeOf(a), { ngn: 100, hasPass: false, claim: null });
    await redis.set('season-pass:' + a, { expiry: Date.now() - 1000, plan: 'weekly' });
    await redis.del('ratelimit:airtime:' + a); // more attempts here than the hourly limit allows
    await refused(await route.POST(request(body(), cookie)), 403, /season pass/, 'Expired pass');
    assert.equal(await redis.get('airtime:claim:' + a + ':1'), null, 'A refused claim never uses up the reward');
    await redis.set('season-pass:' + a, { expiry: Date.now() + 864e5, plan: 'weekly' });
    assert.equal((await welcomeOf(a)).hasPass, true);
    const ok = await route.POST(request(body(), cookie));
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).amountNgn, 100);
    await redis.set('season-pass:' + b, { expiry: Date.now() + 864e5, plan: 'weekly' });
    assert.equal((await route.POST(request(body({ address: b }), await session(b)))).status, 409, 'Once per GoodDollar identity');
    const view = await (await route.GET(request(null, '', 'https://offline.invalid/api/airtime?address=' + a, 'GET'))).json();
    assert.equal(view.enabled, false, 'Streak ladder hidden');
    assert.equal(view.welcome.claim.status, 'queued');
  } finally { client.readContract = original; env.AIRTIME_REWARDS_ENABLED = 'false'; }
});

test('airtime send: welcome airtime is refused, unspent and still queued unless the player is a new verifier with an active pass', async () => {
  const lib = load('app/lib/airtimeStreak.ts');
  const fp = load('app/lib/falconpay.ts');
  const realBuy = fp.buyAirtime, original = client.readContract;
  let buys = 0, added = lib.WELCOME_VERIFIED_SINCE / 1000 - 1, down = false;
  fp.buyAirtime = async ({ reference }) => { buys++; return { state: 'success', reference }; };
  client.readContract = async ({ functionName }) => {
    if (down) throw Error('RPC unavailable');
    assert.equal(functionName, 'identities');
    return [BigInt(Math.floor(Date.now() / 1000)), BigInt(added), '', 42220n, 1];
  };
  const id = 'd'.repeat(16), spent = 'airtime:spent:' + lib.lagosDay();
  await redis.set('airtime:reward:' + id, { id, address: a, root: b, milestone: 1, amountNgn: 100, phone: '08031234567', phoneLast4: '4567', network: 'mtn', status: 'queued', attempts: 0, createdAt: 1, updatedAt: 1 });
  const before = await redis.get(spent);
  const refused = async (pattern, why) => {
    await assert.rejects(lib.sendAirtimeReward(id, c), pattern, why);
    const saved = await redis.get('airtime:reward:' + id);
    assert.deepEqual([saved.status, saved.attempts, saved.phone], ['queued', 0, '08031234567'], why);
    assert.equal(await redis.get(spent), before, why + ': cap untouched');
    assert.equal(buys, 0, why + ': nothing bought');
  };
  try {
    const active = { expiry: Date.now() + 864e5, plan: 'weekly' };
    await redis.set('season-pass:' + a, active);
    await refused(/not a new GoodDollar verifier/, 'Earlier verifier with a pass');
    down = true;
    await refused(/retry/, 'Unreadable verification date');
    down = false; added += 1;
    await redis.set('season-pass:' + a, { ...active, expiry: Date.now() - 1000 });
    await refused(/no active season pass/, 'Expired pass');
    await redis.del('season-pass:' + a);
    await refused(/no active season pass/, 'No pass');
    await redis.set('season-pass:' + a, active);
    assert.equal((await lib.sendAirtimeReward(id, c)).status, 'sent', 'Sendable once the player buys a pass');
    assert.equal(buys, 1);
  } finally { fp.buyAirtime = realBuy; client.readContract = original; }
});

test('airtime send: success clears the number, unknown stays pending until checked, failure refunds the cap, never sent twice', async () => {
  const lib = load('app/lib/airtimeStreak.ts');
  const fp = load('app/lib/falconpay.ts');
  const realBuy = fp.buyAirtime, realStatus = fp.airtimeStatus;
  let buys = 0, next = 'success';
  fp.buyAirtime = async ({ reference }) => { buys++; return { state: next, reference }; };
  fp.airtimeStatus = async (reference) => ({ state: 'success', reference });
  const reward = async (id, ngn) => { await redis.set('airtime:reward:' + id, { id, address: a, root: a, milestone: 2, amountNgn: ngn, phone: '08031234567', phoneLast4: '4567', network: 'mtn', status: 'queued', attempts: 0, createdAt: 1, updatedAt: 1 }); return id; };
  try {
    const one = await lib.sendAirtimeReward(await reward('a'.repeat(16), 100), a);
    assert.equal(one.status, 'sent'); assert.equal(one.phone, null);
    await assert.rejects(lib.sendAirtimeReward('a'.repeat(16), a), /sent/, 'A sent reward cannot be bought again');
    next = 'pending';
    const two = await lib.sendAirtimeReward(await reward('b'.repeat(16), 200), a);
    assert.equal(two.status, 'pending');
    await assert.rejects(lib.sendAirtimeReward('b'.repeat(16), a), /pending/, 'Pending is checked, never re-bought');
    assert.equal((await lib.checkAirtimeReward('b'.repeat(16))).status, 'sent');
    next = 'failed';
    const day = lib.lagosDay();
    const before = Number(await redis.get('airtime:spent:' + day));
    assert.equal((await lib.sendAirtimeReward(await reward('c'.repeat(16), 500), a)).status, 'failed');
    assert.equal(Number(await redis.get('airtime:spent:' + day)), before, 'A confirmed failure gives the cap back');
    env.AIRTIME_DAILY_CAP_NGN = '400';
    next = 'success';
    await assert.rejects(lib.sendAirtimeReward('c'.repeat(16), a), /cap/);
    assert.equal(buys, 3);
  } finally { fp.buyAirtime = realBuy; fp.airtimeStatus = realStatus; delete env.AIRTIME_DAILY_CAP_NGN; }
});
