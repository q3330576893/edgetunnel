'use strict';
// Local integration tests. All credentials, tokens and hosts below are synthetic.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createHash, createHmac, webcrypto, randomUUID } = require('node:crypto');
const root = path.resolve(__dirname, '..');
const HOST = 'fixture.invalid';
const UUID = '00000000-0000-4000-8000-000000000001';
const ADMIN = 'fixture-admin';
const KEY = 'fixture-key';
const UA = 'edgetunnel-route-fixture';
const HELLO = new Uint8Array([16, 0, 0, 0, 0, 0, 0, 1, 1]);
function doubleMd5(text) {
  const first = createHash('md5').update(text).digest('hex');
  return createHash('md5').update(first.slice(7, 27)).digest('hex');
}
const boot = doubleMd5(UUID + HOST + KEY);
function signedToken(kind, expires, nonce = Buffer.alloc(12, 7)) {
  const body = Buffer.alloc(16);
  body.writeUInt32BE(expires, 0);
  nonce.copy(body, 4);
  const tag = createHmac('sha256', boot).update(kind + '\n').update(body).digest().subarray(0, 16);
  return Buffer.concat([body, tag]).toString('base64url');
}
function fixture(file = '_worker.js', overrides = {}) {
  const traffic = { kvReads: 0, kvWrites: 0, outbound: [], background: 0 };
  const subtle = {
    digest: async (algorithm, bytes) => {
      if (String(algorithm).toLowerCase() === 'md5') {
        return Uint8Array.from(createHash('md5').update(Buffer.from(bytes)).digest()).buffer;
      }
      return webcrypto.subtle.digest(algorithm, bytes);
    },
    importKey: webcrypto.subtle.importKey.bind(webcrypto.subtle),
    sign: webcrypto.subtle.sign.bind(webcrypto.subtle),
    encrypt: webcrypto.subtle.encrypt.bind(webcrypto.subtle),
    decrypt: webcrypto.subtle.decrypt.bind(webcrypto.subtle),
  };
  const sandbox = {
    console, URL, URLSearchParams, Request, Response, Headers,
    TextEncoder, TextDecoder, ReadableStream, WritableStream, TransformStream,
    AbortController, performance, setTimeout, clearTimeout, atob, btoa,
    Uint8Array, ArrayBuffer, DataView,
    crypto: { subtle, getRandomValues: webcrypto.getRandomValues.bind(webcrypto), randomUUID },
    fetch: async input => {
      traffic.outbound.push(typeof input === 'string' ? input : input.url);
      return new Response('<html>fixture page</html>', { headers: { 'Content-Type': 'text/html' } });
    },
  };
  const source = fs.readFileSync(path.join(root, file), 'utf8');
  assert.equal(source.split('export default {').length, 2);
  vm.createContext(sandbox);
  vm.runInContext(source.replace('export default {', 'globalThis.__worker = {'), sandbox,
    { filename: file, timeout: 10000 });
  const env = { UUID, ADMIN, KEY, KV: {
    get: async () => { traffic.kvReads++; throw new Error('Unexpected KV read'); },
    put: async () => { traffic.kvWrites++; throw new Error('Unexpected KV write'); },
  }, ...overrides };
  return {
    traffic,
    async request(route, init = {}) {
      const headers = new Headers(init.headers);
      if (!headers.has('User-Agent')) headers.set('User-Agent', UA);
      const request = new Request('https://' + HOST + route, { ...init, headers });
      Object.defineProperty(request, 'cf', { value: { colo: 'HKG', asn: 13335, asOrganization: 'Fixture' } });
      return sandbox.__worker.fetch(request, env, { waitUntil() { traffic.background++; } });
    },
  };
}
function sessionInit(token = boot, body = HELLO) {
  return { method: 'POST', headers: { Authorization: 'Bearer ' + token,
    'Content-Type': 'application/octet-stream' }, body };
}
for (const file of ['_worker.js', '_worker.v2.js']) {
  test(file + ': admin login and Pages requests preserve existing authentication/cache behavior', async () => {
    const f = fixture();
    const admin = await f.request('/admin');
    assert.equal(admin.status, 302);
    assert.equal(admin.headers.get('location'), '/login');
    const login = await f.request('/login');
    assert.equal(login.status, 200);
    const etag = login.headers.get('etag');
    assert.match(etag, /^W\/"[a-f0-9]{64}"$/);
    assert.equal((await f.request('/login', { headers: { 'If-None-Match': etag } })).status, 304);
    const post = await f.request('/login', { method: 'POST', body: new URLSearchParams({ password: ADMIN }) });
    assert.equal(post.status, 200);
    assert.equal((await post.json()).success, true);
    const cookie = post.headers.get('set-cookie');
    assert.ok(cookie.includes('HttpOnly') && cookie.includes('Secure') && cookie.includes('SameSite=Lax'));
    const authenticated = await f.request('/login', { headers: { Cookie: cookie.split(';')[0] } });
    assert.equal(authenticated.status, 302);
    assert.equal(authenticated.headers.get('location'), '/admin');
    assert.deepEqual(f.traffic.outbound, ['https://edt-glass-ui.pages.dev/login/']);
    assert.equal(f.traffic.kvReads + f.traffic.kvWrites, 0);
  });
  test(file + ': bridge GET validates capability and emits a private bootstrap page', async () => {
    const f = fixture();
    const cap = createHmac('sha256', Buffer.from('dd' + UUID.replaceAll('-', ''), 'hex'))
      .update('tdesktop-web-proxy-bridge-v1\n' + HOST).digest('base64url');
    const response = await f.request('/?bridge=' + cap);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.match(response.headers.get('content-security-policy'), /script-src 'nonce-/);
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
    const page = await response.text();
    assert.ok(page.includes('/api/v1/session') && page.includes('/api/v1/ws'));
    const invalid = await f.request('/?bridge=invalid');
    assert.equal(invalid.status, 200);
    assert.ok(!(await invalid.text()).includes('/api/v1/session'));
    const head = await f.request('/?bridge=' + cap, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), '');
    assert.deepEqual(f.traffic.outbound, []);
    assert.equal(f.traffic.kvReads + f.traffic.kvWrites + f.traffic.background, 0);
  });
  test(file + ': session handshake validates bearer and binary hello before minting a signed token', async () => {
    const f = fixture();
    const response = await f.request('/api/v1/session', sessionInit());
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('x-carrier-mode'), 'websocket-lanes');
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), Buffer.from([17, 0, 0, 0, 0, 0, 0, 0]));
    const token = response.headers.get('x-session-token');
    assert.match(token, /^[A-Za-z0-9_-]{43}$/);
    const decoded = Buffer.from(token, 'base64url');
    const body = decoded.subarray(0, 16);
    const tag = createHmac('sha256', boot).update('session\n').update(body).digest().subarray(0, 16);
    assert.deepEqual(decoded.subarray(16), tag);
    assert.ok(body.readUInt32BE(0) > Math.floor(Date.now() / 1000));
    const validDelete = await f.request('/api/v1/session', { method: 'DELETE', headers: { Authorization: 'Bearer ' + token } });
    assert.equal(validDelete.status, 204);
    assert.equal(f.traffic.kvReads + f.traffic.kvWrites + f.traffic.background, 0);
    assert.deepEqual(f.traffic.outbound, []);
  });
  test(file + ': malformed, expired and cross-purpose bootstrap tokens stay closed', async () => {
    const f = fixture();
    const validBootstrap = signedToken('bootstrap', Math.floor(Date.now() / 1000) + 120);
    assert.equal((await f.request('/api/v1/session', sessionInit(validBootstrap))).status, 200);
    const invalidCases = [
      {},
      { method: 'DELETE' },
      sessionInit('wrong-token'),
      sessionInit(signedToken('bootstrap', Math.floor(Date.now() / 1000) - 1)),
      sessionInit(signedToken('session', Math.floor(Date.now() / 1000) + 120)),
      sessionInit(boot, new Uint8Array([16, 0, 0])),
      { ...sessionInit(), headers: { Authorization: 'Bearer ' + boot, 'Content-Type': 'application/json' } },
    ];
    for (const init of invalidCases) {
      assert.equal((await f.request('/api/v1/session', init)).status, 404);
    }
    assert.equal((await f.request('/api/v1/ws')).status, 404);
    assert.equal((await f.request('/api/v1/ws', { headers: { Upgrade: 'websocket', Origin: 'https://other.invalid' } })).status, 404);
    assert.equal((await f.request('/api/v1/ws', { headers: { Upgrade: 'websocket', 'Sec-WebSocket-Protocol': 'invalid' } })).status, 404);
    assert.equal(f.traffic.kvReads + f.traffic.kvWrites + f.traffic.background, 0);
    assert.deepEqual(f.traffic.outbound, []);
  });
}
