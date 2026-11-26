const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const vm = require('node:vm');
const viem = require('viem');
const { privateKeyToAccount } = require('viem/accounts');
function moduleFrom(file, dependencies, globals = {}) {
 const output = {};
 vm.runInNewContext(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText,
  { exports: output, require: id => dependencies[id] ?? require(id), Response, Request, TextDecoder, AbortSignal, ...globals });
 return output;
}
const flow = moduleFrom('app/lib/flowstate.ts', {});
const account = privateKeyToAccount('0x' + '11'.repeat(32)); // Deterministic unfunded test signer; never used on a network.
const OTHER = '0x2222222222222222222222222222222222222222';
const snapshot = { verified: true, recipientActive: true, votingPower: 10n, maxSpread: 0, votes: [{ recipient: OTHER, amount: 4n }, { recipient: flow.ACTION_ORDER_RECIPIENT, amount: 2n }] };
const normalize = x => JSON.parse(JSON.stringify(x, (_,v) => typeof v === 'bigint' ? v.toString() : v));
test('ballot updates only the pinned recipient and respects other allocations', () => {
 const before = normalize(snapshot);
 assert.equal(flow.flowAllocation(snapshot).maximum, 6n);
 assert.deepEqual(normalize(flow.buildFlowVote(snapshot, '6')), [{ recipient: flow.ACTION_ORDER_RECIPIENT, amount: '6' }]);
 assert.deepEqual(normalize(snapshot), before);
 for (const value of ['7','0','-1','1.5','2','NaN','1e2','']) assert.throws(() => flow.buildFlowVote(snapshot, value));
 assert.throws(() => flow.buildFlowVote({ ...snapshot, maxSpread: 1 }, '3'), /project limit/);
 assert.throws(() => flow.buildFlowVote({ ...snapshot, verified: false }, '3'), /verification/);
 assert.throws(() => flow.buildFlowVote({ ...snapshot, recipientActive: false }, '3'), /not accepting/);
 assert.throws(() => flow.buildFlowVote({ ...snapshot, votingPower: 0n }, '3'), /rights/);
});
test('claim text matches Flowstate normalization, and ballot snapshots notice intervening changes', () => {
 const at = Date.parse('2026-11-19T10:20:30.999Z');
 assert.equal(flow.flowClaimMessage(account.address, at), `Claim voting rights in this Flow Council.\n\nCouncil: ${flow.FLOW_COUNCIL}\nChain: 42220\nWallet: ${account.address.toLowerCase()}\nIssued at: 2026-11-19T10:20:30Z`);
 assert.equal(flow.flowSnapshotKey(snapshot), flow.flowSnapshotKey({ ...snapshot, votes: [...snapshot.votes].reverse() }));
 assert.notEqual(flow.flowSnapshotKey(snapshot), flow.flowSnapshotKey({ ...snapshot, votes: [{ recipient: OTHER, amount: 5n }] }));
});
function relay(reply = () => Response.json({ success: true })) {
 const calls = [];
 const routes = moduleFrom('app/api/flowstate/route.ts', { '../../lib/flowstate': flow, 'next/server': { NextResponse: { json: (data, init) => Response.json(data, init) } } }, { fetch: async (url, options) => { calls.push({ url, options }); return reply(url, options); } });
 return { ...routes, calls };
}
function request(body, headers = {}) {
 const req = new Request('https://example.test/api/flowstate', { method: 'POST', headers: { origin: 'https://example.test', 'x-ao-request': '1', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
 req.nextUrl = new URL(req.url); return req;
}
async function proof(extra = {}) { const issuedAt = Date.now(); return { address: account.address, issuedAt, signature: await account.signMessage({ message: flow.flowClaimMessage(account.address, issuedAt) }), ...extra }; }
test('relay requires a recent signature from the exact wallet and fixes council/chain upstream', async () => {
 const api = relay();
 assert.equal((await api.POST(request(await proof()))).status, 200);
 const forwarded = JSON.parse(api.calls[0].options.body);
 assert.equal(forwarded.councilId, flow.FLOW_COUNCIL); assert.equal(forwarded.chainId, 42220);
 assert.equal(api.calls[0].url, 'https://flowstate.network/api/flow-council/eligibility');
 for (const [body, headers, status] of [
  [await proof(), { origin: 'https://evil.test' }, 403],
  [await proof(), { 'x-ao-request': '' }, 403],
  [await proof(), { 'user-agent': 'MiniPay' }, 403],
  [await proof({ address: OTHER }), {}, 401],
  [await proof({ issuedAt: Date.now() - 600000 }), {}, 400],
  ['invalid json', {}, 400], ['x'.repeat(2200), {}, 413],
 ]) assert.equal((await api.POST(request(body, headers))).status, status);
 assert.equal(api.calls.length, 1, 'No unproven request reaches Flowstate');
 const wrong = await proof(); wrong.signature = await account.signMessage({ message: flow.flowClaimMessage(account.address, wrong.issuedAt).replace(flow.FLOW_COUNCIL, OTHER) });
 assert.equal((await api.POST(request(wrong))).status, 401);
 assert.equal(api.calls.length, 1);
});
test('relay treats conflicts, malformed responses and verification failures honestly', async () => {
 for (const [response, status] of [[{ success:false, alreadyClaimed:true },409], [{ success:false, notWhitelisted:true },403], [{ success:false },503], [null,503]]) {
  const api = relay(() => response === null ? new Response('<html>bad gateway</html>', {status:502}) : Response.json(response));
  assert.equal((await api.POST(request(await proof()))).status, status);
 }
});
test('metadata fails closed if Action Order disappears or GoodDollar eligibility is disabled', async () => {
 for (const [recipient, groups, expected] of [[true,true,200], [false,true,503], [true,false,503]]) {
  const api = relay(url => Response.json(url.includes('recipients?') ? { recipients: recipient ? [{ address: flow.ACTION_ORDER_RECIPIENT, name:'ACTION-ORDER' }] : [] } : { groups: groups ? [{ eligibilityMethod:'gooddollar', defaultVotingPower:10 }] : [] }));
  assert.equal((await api.GET()).status, expected);
 }
});
test('receipt success only counts for the exact wallet, council, recipient and reviewed amount', () => {
 const tx = { from:account.address,to:flow.FLOW_COUNCIL,value:0n,input:viem.encodeFunctionData({abi:flow.FLOW_ABI,functionName:'vote',args:[[{recipient:flow.ACTION_ORDER_RECIPIENT,amount:3n}]]}) };
 assert.equal(flow.matchesFlowVoteTransaction(account.address,'3',tx),true);
 for (const changed of [{from:OTHER},{to:OTHER},{to:null},{value:1n},{input:'0x'},{input:viem.encodeFunctionData({abi:flow.FLOW_ABI,functionName:'vote',args:[[{recipient:OTHER,amount:3n}]]})}]) assert.equal(flow.matchesFlowVoteTransaction(account.address,'3',{...tx,...changed}),false);
 assert.equal(flow.matchesFlowVoteTransaction(account.address,'4',tx),false);
});
