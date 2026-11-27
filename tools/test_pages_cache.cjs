'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');
const root = path.resolve(__dirname, '..');
function fixture(file = '_worker.v2.js') {
  let now = 1000000;
  const replies = [];
  const requests = [];
  class Clock extends Date { static now() { return now; } }
  let hashFailure = false;
  const sandbox = { Headers, Request, Response, crypto: { subtle: { digest: (...args) => {
    if (hashFailure) return Promise.reject(new Error('fixture digest failure'));
    return webcrypto.subtle.digest(...args);
  } } }, Date: Clock,
    fetch: async url => {
      requests.push(url);
      const reply = replies.shift() || { body: '<html>fixture</html>', status: 200 };
      if (reply.error) throw new Error('fixture network failure');
      const response = new Response(reply.body, { status: reply.status || 200, headers: {
        'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=3600',
        'Content-Length': '9999', 'Content-Encoding': 'gzip', 'ETag': '"upstream"',
        'Vary': 'Accept-Encoding', 'Pragma': 'no-cache', 'Expires': 'yesterday'
      } });
      if (reply.readError) response.arrayBuffer = async () => { throw new Error('fixture body failure'); };
      return response;
    }
  };
  vm.createContext(sandbox);
  const text = fs.readFileSync(path.join(root, file), 'utf8').split('\nconst WS')[0];
  vm.runInContext(text + '\nglobalThis.pageHelper = 取Pages页面; globalThis.pageCache = Pages页面缓存;', sandbox);
  return { sandbox, requests, replies, advance: ms => { now += ms; }, failHash: () => { hashFailure = true; },
    get: (url = '/admin', headers = {}, method = 'GET') => sandbox.pageHelper(url, new Request('https://fixture.invalid/admin', { method, headers })) };
}
test('GET preserves query, avoids redirect and strips stale transfer headers', async () => {
  const f = fixture(), r = await f.get('/admin?view=test');
  assert.equal(r.status, 200);
  assert.equal(f.requests[0], 'https://edt-glass-ui.pages.dev/admin/?view=test');
  assert.match(r.headers.get('etag'), /^W\/"[a-f0-9]{64}"$/);
  assert.equal(r.headers.get('content-length'), null);
  assert.equal(r.headers.get('content-encoding'), null);
  assert.equal(r.headers.get('pragma'), null);
  assert.equal(r.headers.get('expires'), null);
  assert.match(r.headers.get('cache-control'), /^private,/);
  assert.equal(await r.text(), '<html>fixture</html>');
});
test('matching validator returns 304 with the original cache policy', async () => {
  const f = fixture(), a = await f.get(), etag = a.headers.get('etag');
  const b = await f.get('/admin', { 'If-None-Match': etag });
  assert.equal(b.status, 304);
  assert.equal(await b.text(), '');
  assert.equal(b.headers.get('etag'), etag);
  assert.equal(b.headers.get('cache-control'), a.headers.get('cache-control'));
  assert.equal(b.headers.get('vary'), 'Accept-Encoding');
  assert.equal(f.requests.length, 1);
});
test('weak comparison accepts a list, strong equivalent and wildcard', async () => {
  const f = fixture(), etag = (await f.get()).headers.get('etag');
  for (const value of [etag.slice(2), '"other", ' + etag, '*']) {
    assert.equal((await f.get('/admin', { 'If-None-Match': value })).status, 304);
  }
  assert.equal((await f.get('/admin', { 'If-None-Match': '"other"' })).status, 200);
});
test('HEAD is bodyless; conditional POST does not return 304', async () => {
  const f = fixture(), etag = (await f.get()).headers.get('etag');
  assert.equal(await (await f.get('/admin', {}, 'HEAD')).text(), '');
  assert.equal((await f.get('/admin', { 'If-None-Match': etag }, 'HEAD')).status, 304);
  assert.equal((await f.get('/admin', { 'If-None-Match': etag }, 'POST')).status, 200);
});
test('expiry revalidates upstream and detects a byte missed by the old sampling hash', async () => {
  const f = fixture(), initial = 'a'.repeat(300);
  f.replies.push({ body: initial, status: 200 });
  const etag = (await f.get()).headers.get('etag');
  f.advance(30001);
  f.replies.push({ body: 'ab' + initial.slice(2), status: 200 });
  const r = await f.get('/admin', { 'If-None-Match': etag });
  assert.equal(r.status, 200);
  assert.notEqual(r.headers.get('etag'), etag);
  assert.equal(f.requests.length, 2);
});
test('upstream errors are not cached and do not receive a success validator', async () => {
  const f = fixture();
  f.replies.push({ body: 'temporary failure', status: 503 });
  const r = await f.get();
  assert.equal(r.status, 503);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.equal(r.headers.get('etag'), null);
  assert.equal(f.sandbox.pageCache.size, 0);
  assert.equal((await f.get()).status, 200);
  assert.equal(f.requests.length, 2);
});
test('memory cache remains bounded', async () => {
  const f = fixture();
  for (let i = 0; i < 20; i++) {
    await f.get('/admin?fixture=' + i);
    assert.ok(f.sandbox.pageCache.size <= 8);
  }
});
test('reproduces the original ETag regression and verifies the fix', async () => {
  const old = fixture('_backup_static_20261126/_worker.v2.js');
  const tag = (await old.get()).headers.get('etag');
  assert.equal((await old.get('/admin', { 'If-None-Match': tag })).status, 200);
  const fixed = fixture();
  const tag2 = (await fixed.get()).headers.get('etag');
  assert.equal((await fixed.get('/admin', { 'If-None-Match': tag2 })).status, 304);
});
test('network errors without a usable cached page return a controlled no-store 502', async () => {
  const f = fixture(); f.replies.push({ error: true });
  const r = await f.get();
  assert.equal(r.status, 502);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.equal(f.sandbox.pageCache.size, 0);
  assert.ok((await r.text()).length > 0);
  f.replies.push({ error: true });
  assert.equal(await (await f.get('/admin', {}, 'HEAD')).text(), '');
});
test('network, body-read and digest errors use recent stale content without refreshing it', async () => {
  for (const mode of ['network', 'body', 'digest']) {
    const f = fixture(); const initial = await f.get(); const tag = initial.headers.get('etag');
    const at = f.sandbox.pageCache.get('/admin').at;
    f.advance(30001);
    if (mode === 'digest') f.failHash();
    else f.replies.push(mode === 'network' ? { error: true } : { body: 'new', readError: true });
    const r = await f.get('/admin', { 'If-None-Match': tag });
    assert.equal(r.status, 200, mode);
    assert.equal(r.headers.get('x-edt-cache'), 'stale-if-error', mode);
    assert.equal(r.headers.get('cache-control'), 'no-store', mode);
    assert.equal(r.headers.get('etag'), null, mode);
    assert.equal(await r.text(), '<html>fixture</html>', mode);
    assert.equal(f.sandbox.pageCache.get('/admin').at, at, mode);
  }
});
test('stale fallback has a strict age limit and later requests can recover', async () => {
  const f = fixture(); await f.get(); f.advance(30001);
  f.replies.push({ body: 'temporary', status: 503 });
  assert.equal((await f.get()).headers.get('x-edt-cache'), 'stale-if-error');
  f.advance(15 * 60 * 1000);
  f.replies.push({ error: true });
  assert.equal((await f.get()).status, 502);
  f.replies.push({ body: 'recovered', status: 200 });
  const r = await f.get();
  assert.equal(await r.text(), 'recovered');
  assert.equal(r.headers.get('x-edt-cache'), null);
});
test('a stale page does not mask a current upstream 404', async () => {
  const f = fixture(); await f.get(); f.advance(30001);
  f.replies.push({ body: 'not found', status: 404 });
  assert.equal((await f.get()).status, 404);
});
test('cold body and digest failures also produce controlled errors', async () => {
  const body = fixture(); body.replies.push({ readError: true });
  assert.equal((await body.get()).status, 502);
  const hash = fixture(); hash.failHash();
  assert.equal((await hash.get()).status, 502);
});
test('both Worker entrypoints match and retain local Pages settings with latest upstream handlers', () => {
  const a = fs.readFileSync(path.join(root, '_worker.js'));
  const b = fs.readFileSync(path.join(root, '_worker.v2.js'));
  const source = a.toString('utf8');
  assert.deepEqual(a, b);
  assert.match(source, /const Version = '2026-11-24 19:46:56'/);
  assert.match(source, /const Pages静态页面 = 'https:\/\/edt-glass-ui\.pages\.dev'/);
  assert.match(source, /飞机票务处理请求\(request, SECRET, BOOT\)/);
  assert.match(source, /访问路径 === 'api\/v1\/session'/);
  assert.match(source, /const Pages页面缓存 = new Map\(\)/);
});
