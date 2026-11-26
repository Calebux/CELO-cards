// Offline checks for the actual request boundary; no environment files loaded.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { NextRequest } = require('next/server');

function load(file, env) {
  const filename = path.resolve(__dirname, '..', file);
  const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(compiled, { module, exports: module.exports, process: { env }, URL,
    require: name => name.startsWith('.') ? load(path.relative(path.resolve(__dirname, '..'), path.resolve(path.dirname(filename), name + '.ts')), env) : require(name),
  }, { filename });
  return module.exports;
}

test('preview isolates APIs, redirects old game entry points, and serves portrait assets', async () => {
  const { proxy } = load('proxy.ts', { VERCEL_ENV: 'preview', PORTRAIT_REVIEW_ONLY: '1' });
  for (const method of ['GET', 'POST', 'PATCH', 'DELETE']) {
    for (const pathname of ['/api/black-market/purchase?checkout=1', '/api/season-pass', '/api/cron/welcome-sweep', '/api/player-auth/challenge', '/api/match/room']) {
      const response = proxy(new NextRequest('https://review.example' + pathname, { method }));
      assert.equal(response.status, 503);
      assert.equal((await response.json()).code, 'PORTRAIT_REVIEW_ONLY');
      assert.equal(response.headers.get('x-middleware-next'), null);
    }
  }
  for (const pathname of ['/', '/create', '/profile', '/agents', '/loadout']) {
    const response = proxy(new NextRequest('https://review.example' + pathname));
    assert.equal(response.headers.get('location'), 'https://review.example/portrait');
  }
  for (const pathname of ['/portrait', '/new-assets/landing-hero.webp', '/material-icons.woff2', '/sw.js']) {
    const response = proxy(new NextRequest('https://review.example' + pathname));
    assert.equal(response.headers.get('x-middleware-next'), '1');
    assert.equal(response.headers.get('x-robots-tag'), 'noindex, nofollow');
  }
});

test('production and ordinary development are unaffected, even with the review flag alone', () => {
  for (const env of [{}, { VERCEL_ENV: 'preview' }, { VERCEL_ENV: 'production', PORTRAIT_REVIEW_ONLY: '1' }]) {
    const { proxy } = load('proxy.ts', env);
    const { isPortraitReviewDeployment } = load('app/lib/portraitPreview.ts', env);
    assert.equal(isPortraitReviewDeployment(), false);
    for (const pathname of ['/', '/api/season-pass', '/create']) assert.equal(proxy(new NextRequest('https://game.example' + pathname)).headers.get('x-middleware-next'), '1');
  }
});

test('explicit portrait rollout routes mobile hub links and preserves invite/OAuth parameters', () => {
  const { proxy } = load('proxy.ts', { VERCEL_ENV: 'production', PORTRAIT_ENABLED: '1' });
  const mobile = url => new NextRequest(url, { headers: { 'user-agent': 'iPhone Mobile' } });
  assert.equal(proxy(mobile('https://game.example/join?id=AO-ROOM&ref=friend')).headers.get('location'), 'https://game.example/portrait?id=AO-ROOM&ref=friend#join');
  assert.equal(proxy(mobile('https://game.example/?state=oauth')).headers.get('location'), 'https://game.example/portrait?state=oauth');
  for (const pathname of ['/api/player-auth', '/portrait', '/ops', '/gameplay']) assert.equal(proxy(mobile('https://game.example' + pathname)).headers.get('x-middleware-next'), '1');
  assert.equal(proxy(new NextRequest('https://game.example/')).headers.get('x-middleware-next'), '1');
  const review = load('proxy.ts', { VERCEL_ENV: 'preview', PORTRAIT_REVIEW_ONLY: '1', PORTRAIT_ENABLED: '1' }).proxy;
  assert.equal(review(mobile('https://review.example/api/season-pass')).status, 503, 'Review isolation wins over rollout');
});
