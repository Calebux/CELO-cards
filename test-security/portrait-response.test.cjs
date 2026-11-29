const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
let response;
const exportsApi = {};
const source = fs.readFileSync('app/portrait/portraitApi.ts', 'utf8');
vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, {
  exports: exportsApi,
  require: id => {
    if (id === '../lib/playerFetch') return { playerFetch: async () => response };
    if (id === '@tanstack/react-query' || id === './usePortraitAccount') return {};
    throw new Error('Unexpected dependency: ' + id);
  },
});
test('empty, HTML and malformed responses expose a retry message rather than a JSON exception', async () => {
  for (const [body, status] of [['',500], ['',200], ['<html>Gateway error</html>',502], ['{"slots":',200], ['null',200]]) {
    response = new Response(body, { status });
    await assert.rejects(exportsApi.portraitRequest('/api/match/vshouse/resolve', {}), /incomplete response.*retry/i);
  }
});
test('valid round responses and meaningful server errors retain their meaning', async () => {
  response = Response.json({ ok:true, roundNumber:1, slots:[] });
  assert.equal((await exportsApi.portraitRequest('/api/match/vshouse/resolve', {})).roundNumber, 1);
  response = Response.json({ error:'Retry your saved round.' }, { status:503 });
  await assert.rejects(exportsApi.portraitRequest('/api/match/vshouse/resolve', {}), /Retry your saved round/);
});
