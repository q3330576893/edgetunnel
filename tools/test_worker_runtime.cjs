'use strict';
// Local synthetic integration against real workerd. No deployment or remote KV access.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { createRequire } = require('node:module');
const { createHash, createHmac, randomBytes } = require('node:crypto');
const root = path.resolve(__dirname, '..');
const UUID = '00000000-0000-4000-8000-000000000001';
const HOST = 'fixture.invalid';
const KEY = 'fixture-key';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const reportFile = path.join(__dirname, 'reports/worker-routes-workerd-fixed.json');
const report = { checkedAt: new Date().toISOString(), syntheticOnly: true,
  test: 'tools/test_worker_runtime.cjs', testSha256: hash(fs.readFileSync(__filename)),
  runtime: 'workerd via Miniflare, compatibility_date 2025-11-04, no flags', passed: false,
  rejectedUpgradeTransport: 'node:http to the same local workerd runtime; response drained and request closed',
  priorFailureReport: 'tools/reports/worker-routes-workerd.json',
  coverageLimits: ['Synthetic local bindings and outbound fixture only; no deployment or production KV validation',
    'WebSocket 101, clean close, replay and revocation covered; proxy payload forwarding not exercised'],
  cleanup: {}, results: [] };
fs.mkdirSync(path.dirname(reportFile), { recursive: true });
const save = () => fs.writeFileSync(reportFile, JSON.stringify(report, null, 2) + '\n', 'utf8');
save();
// This monitor only writes evidence. Node still terminates on uncaught exceptions.
process.on('uncaughtExceptionMonitor', error => {
  report.passed = false;
  report.hostFailure = { code: error.code || null, message: error.message, stack: error.stack };
  save();
});
function loadRuntime() {
  const configured = process.env.EDT_MINIFLARE_MODULE?.trim();
  const candidates = configured ? [configured] : [path.join(__dirname, 'frontend/node_modules/miniflare'), 'miniflare'];
  const missing = [];
  for (const candidate of candidates) {
    let resolved;
    try { resolved = require.resolve(candidate); }
    catch (error) {
      if (error.code !== 'MODULE_NOT_FOUND') throw error;
      missing.push(candidate);
      continue;
    }
    const installedRequire = createRequire(resolved);
    const api = require(resolved);
    return { api, versions: { node: process.version,
      miniflare: installedRequire('miniflare/package.json').version,
      workerd: installedRequire('workerd/package.json').version,
      ws: installedRequire('ws/package.json').version,
      undici: installedRequire('undici/package.json').version } };
  }
  throw new Error('Miniflare module not found. Set EDT_MINIFLARE_MODULE to an installed Miniflare directory, '
    + 'or install it under tools/frontend/node_modules or normal Node module resolution. Searched: ' + missing.join(', '));
}
function doubleMd5(text) {
  const first = createHash('md5').update(text).digest('hex');
  return createHash('md5').update(first.slice(7, 27)).digest('hex');
}
// Miniflare 5.20261123.1-beta's dispatchFetch non-101 Upgrade path leaves
// its ws handshake socket open without an error listener after body consumption.
// Use an HTTP client for expected rejection responses, with the same Upgrade
// headers and original URL as dispatchFetch, then drain and close the request.
async function rejectedUpgrade(runtime, originalURL, headers) {
  const original = new URL(originalURL);
  const local = new URL(original.pathname + original.search, await runtime.ready);
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(local.hostname));
  return new Promise((resolve, reject) => {
    let result;
    const request = http.request(local, { agent: false, headers: { ...headers,
      Connection: 'Upgrade', 'Sec-WebSocket-Version': '13',
      'Sec-WebSocket-Key': randomBytes(16).toString('base64'),
      'MF-Original-URL': original.href, 'MF-Disable-Pretty-Error': 'true' } });
    const timer = setTimeout(() => request.destroy(new Error('Rejected Upgrade request timed out')), 5000);
    request.once('error', reject);
    request.once('upgrade', (_response, socket) => {
      socket.destroy(); request.destroy();
      reject(new Error('Expected rejected Upgrade response, received 101'));
    });
    request.once('response', response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.once('error', error => request.destroy(error));
      response.once('end', () => {
        result = { status: response.statusCode, body: Buffer.concat(chunks), clientClosed: true };
        request.destroy();
      });
    });
    request.once('close', () => {
      clearTimeout(timer);
      if (result) resolve(result);
      else reject(new Error('Rejected Upgrade request closed before response completed'));
    });
    request.end();
  });
}
(async () => {
  const { api, versions } = loadRuntime();
  const { Miniflare, Log, LogLevel, convertV4MiniflareOptions } = api;
  const optionsForRuntime = typeof convertV4MiniflareOptions === 'function' ? convertV4MiniflareOptions : options => options;
  report.versions = versions; save();
  for (const file of ['_worker.js', '_worker.v2.js']) {
    const outbound = [];
    const runtime = new Miniflare(optionsForRuntime({ modules: true,
      scriptPath: path.join(root, file), compatibilityDate: '2025-11-04', compatibilityFlags: [],
      bindings: { ADMIN: 'fixture-admin', UUID, KEY }, kvNamespaces: ['KV'],
      cf: { colo: 'HKG', asn: 13335, asOrganization: 'Fixture' },
      outboundService: async request => {
        outbound.push(request.url);
        return new Response('<html>fixture page</html>', { headers: { 'Content-Type': 'text/html' } });
      }, log: new Log(LogLevel.ERROR) }));
    const run = async (name, fn) => {
      console.log(file + ': ' + name);
      try { report.results.push({ file, name, passed: true, ...await fn() }); }
      catch (error) { report.results.push({ file, name, passed: false, error: error.message }); }
      console.log(JSON.stringify(report.results.at(-1))); save();
    };
    try {
      await runtime.ready;
      await run('admin-login-pages', async () => {
        const admin = await runtime.dispatchFetch('https://' + HOST + '/admin', { redirect: 'manual' });
        assert.equal(admin.status, 302); assert.equal(admin.headers.get('location'), '/login'); await admin.arrayBuffer();
        const login = await runtime.dispatchFetch('https://' + HOST + '/login');
        assert.equal(login.status, 200); await login.arrayBuffer();
        return { adminStatus: admin.status, loginStatus: login.status };
      });
      await run('bridge-capability', async () => {
        const capability = createHmac('sha256', Buffer.from('dd' + UUID.replaceAll('-', ''), 'hex'))
          .update('tdesktop-web-proxy-bridge-v1\n' + HOST).digest('base64url');
        const response = await runtime.dispatchFetch('https://' + HOST + '/?bridge=' + capability);
        assert.equal(response.status, 200); assert.equal(response.headers.get('cache-control'), 'no-store');
        assert.ok((await response.text()).includes('/api/v1/session'));
        return { status: response.status, capabilityVerified: true };
      });
      await run('session-websocket-revocation', async () => {
        const response = await runtime.dispatchFetch('https://' + HOST + '/api/v1/session', {
          method: 'POST', headers: { Authorization: 'Bearer ' + doubleMd5(UUID + HOST + KEY),
            'Content-Type': 'application/octet-stream' }, body: new Uint8Array([16,0,0,0,0,0,0,1,1]) });
        assert.equal(response.status, 200); assert.equal(response.headers.get('cache-control'), 'no-store');
        assert.deepEqual(Buffer.from(await response.arrayBuffer()), Buffer.from([17,0,0,0,0,0,0,0]));
        const token = response.headers.get('x-session-token'); assert.match(token, /^[A-Za-z0-9_-]{43}$/);
        const wsHeaders = { Upgrade: 'websocket', Origin: 'https://' + HOST,
          'Sec-WebSocket-Protocol': 'tproxy-lane-v1.' + token + '.1' };
        const opened = await runtime.dispatchFetch('https://' + HOST + '/api/v1/ws', { headers: wsHeaders });
        assert.equal(opened.status, 101); assert.ok(opened.webSocket);
        const wsClose = await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('Fixture WebSocket close timed out')), 5000);
          opened.webSocket.addEventListener('close', event => {
            clearTimeout(timer); resolve({ code: event.code, readyState: opened.webSocket.readyState });
          }, { once: true });
          opened.webSocket.accept(); opened.webSocket.close(1000);
        });
        assert.equal(wsClose.code, 1000); assert.equal(wsClose.readyState, 3);
        const replay = await rejectedUpgrade(runtime, 'https://' + HOST + '/api/v1/ws', wsHeaders);
        assert.equal(replay.status, 409);
        const revoked = await runtime.dispatchFetch('https://' + HOST + '/api/v1/session', {
          method: 'DELETE', headers: { Authorization: 'Bearer ' + token } });
        assert.equal(revoked.status, 204); await revoked.arrayBuffer();
        const afterDelete = await rejectedUpgrade(runtime, 'https://' + HOST + '/api/v1/ws', {
          ...wsHeaders, 'Sec-WebSocket-Protocol': 'tproxy-lane-v1.' + token + '.2' });
        assert.equal(afterDelete.status, 409);
        return { handshakeStatus: response.status, websocketStatus: opened.status, websocketClose: wsClose,
          replayStatus: replay.status, revokeStatus: revoked.status, afterRevokeStatus: afterDelete.status,
          replayClientClosed: replay.clientClosed, afterRevokeClientClosed: afterDelete.clientClosed };
      });
      await run('no-unexpected-outbound', async () => {
        assert.deepEqual(outbound, ['https://edt-glass-ui.pages.dev/login/']);
        return { outboundRequests: outbound.length, workerSha256: hash(fs.readFileSync(path.join(root, file))) };
      });
    } finally {
      report.cleanup[file] = 'started'; save();
      await runtime.dispose();
      report.cleanup[file] = 'completed'; save();
    }
  }
  report.passed = report.results.length === 8 && report.results.every(result => result.passed) &&
    Object.keys(report.cleanup).length === 2 && Object.values(report.cleanup).every(state => state === 'completed') && !report.hostFailure;
  report.completedAt = new Date().toISOString(); save();
  console.log(JSON.stringify(report, null, 2));
  if (!report.passed) process.exitCode = 1;
})().catch(error => {
  report.passed = false;
  report.runnerFailure = { code: error.code || null, message: error.message, stack: error.stack };
  save(); console.error(error.stack); process.exitCode = 1;
});
