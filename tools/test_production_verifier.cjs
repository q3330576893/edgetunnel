'use strict';
// Regression for the verifier's public/authenticated reporting and error redaction.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
async function runFixture(authMode) {
  const script = fs.readFileSync(path.join(__dirname, 'verify_production.cjs'), 'utf8');
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'tools/reports/admin-build.json')));
  const source = fs.readFileSync(path.join(root, '_worker.js'), 'utf8');
  const version = Number(/const Version = '([^']+)'/.exec(source)[1].replace(/\D/g, ''));
  const privateMarker = 'fixture-private-response-do-not-retain';
  const requests = [];
  const output = [];
  const written = [];
  const runtimeProcess = { argv: ['node', 'verify_production.cjs', ...(authMode ? ['--authenticated'] : [])],
    env: { EDT_ADMIN_PASSWORD: 'synthetic-password' }, exitCode: 0 };
  const mockFs = { ...fs,
    readFileSync(file, ...args) {
      assert.notEqual(path.basename(file), 'wrangler.toml', 'Fixture must not access real credentials');
      return fs.readFileSync(file, ...args);
    },
    writeFileSync(file, data) { written.push({ file, report: JSON.parse(data) }); },
  };
  const request = async (url, init) => {
    const parsed = new URL(url);
    requests.push({ pathname: parsed.pathname, method: init.method || 'GET' });
    if (parsed.hostname === 'edt-glass-ui.pages.dev') {
      if (parsed.pathname === '/admin/') return new Response(fs.readFileSync(path.join(root, 'ui-deploy/admin/index.html')));
      const asset = manifest.assets.find(item => '/' + item.file === parsed.pathname);
      assert.ok(asset, 'Unexpected asset request');
      return new Response(fs.readFileSync(path.join(root, 'ui-deploy', asset.file)), { headers: {
        'Content-Type': asset.kind === 'js' ? 'text/javascript' : 'text/css',
        'Access-Control-Allow-Origin': '*', 'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'public, max-age=31536000, immutable' } });
    }
    if (parsed.pathname === '/login' && init.method === 'POST') {
      if (authMode === 'login-page') return new Response('<!DOCTYPE html>' + privateMarker, { headers: { 'Content-Type': 'text/html' } });
      return new Response('{"success":true}', { headers: { 'Content-Type': 'application/json',
        'Set-Cookie': 'auth=synthetic-cookie; Path=/; Secure; HttpOnly' } });
    }
    if (parsed.pathname === '/login') return new Response('<title>Fixture login</title>', { headers: { 'Content-Type': 'text/html' } });
    if (parsed.pathname === '/admin' && !init.headers.Cookie) return new Response(null, { status: 302, headers: { Location: '/login' } });
    if (parsed.pathname === '/admin') return new Response(fs.readFileSync(path.join(root, 'ui-deploy/admin/index.html')));
    if (parsed.pathname === '/admin/nodes-status') {
      return authMode === 'malformed-json' ? new Response(privateMarker) : new Response('{"enabled":true}');
    }
    if (parsed.pathname === '/__diag') return new Response(JSON.stringify({ '版本': version }));
    throw new Error('Unexpected fixture URL');
  };
  const context = {
    __dirname, Buffer, URL, URLSearchParams, Response, AbortSignal,
    process: runtimeProcess,
    console: { log: message => output.push(message), error: message => output.push(message) },
    require: name => name === 'node:fs' ? mockFs : require(name), fetch: request,
  };
  await vm.runInNewContext(script, context, { filename: 'verify_production.cjs', timeout: 10000 });
  assert.equal(written.length, 1);
  assert.ok(!JSON.stringify({ written, output }).includes(privateMarker));
  assert.ok(!JSON.stringify({ written, output }).includes('synthetic-cookie'));
  assert.ok(!JSON.stringify({ written, output }).includes('synthetic-password'));
  return { report: written[0].report, requests, exitCode: runtimeProcess.exitCode };
}
test('public mode reports static-only coverage without a login attempt', async () => {
  const { report, requests, exitCode } = await runFixture(null);
  assert.equal(report.passed, true); assert.equal(exitCode, 0);
  assert.equal(report.publicStaticChecksPassed, true);
  assert.equal(report.authenticatedChecksRequested, false);
  assert.equal(report.loginSucceeded, false);
  assert.equal(report.authenticatedChecksPassed, null);
  assert.equal(report.coverage, 'public-static-only');
  assert.ok(requests.every(item => item.method === 'GET'));
});
test('HTML login response fails authenticated acceptance without claiming a session', async () => {
  const { report, requests, exitCode } = await runFixture('login-page');
  assert.equal(report.publicStaticChecksPassed, true);
  assert.equal(report.authenticatedChecksRequested, true);
  assert.equal(report.loginSucceeded, false);
  assert.equal(report.authenticatedChecksPassed, false);
  assert.equal(report.passed, false); assert.equal(exitCode, 1);
  assert.equal(report.checks.find(item => item.name === 'authenticated-login').failureCode, 'LOGIN_PAGE_RETURNED');
  assert.ok(!requests.some(item => item.pathname === '/__diag'));
});
test('successful login is distinguished from malformed private API output', async () => {
  const { report, exitCode } = await runFixture('malformed-json');
  assert.equal(report.loginSucceeded, true);
  assert.equal(report.authenticatedChecksPassed, false);
  assert.equal(report.passed, false); assert.equal(exitCode, 1);
  assert.equal(report.checks.find(item => item.name === 'authenticated-node-status').failureCode, 'INVALID_JSON_RESPONSE');
});
test('authenticated acceptance requires every requested check to succeed', async () => {
  const { report, exitCode } = await runFixture('success');
  assert.equal(report.loginSucceeded, true);
  assert.equal(report.authenticatedChecksPassed, true);
  assert.equal(report.passed, true); assert.equal(exitCode, 0);
});
