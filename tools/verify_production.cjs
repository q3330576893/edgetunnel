'use strict';
// Fixed project targets only. Reports never contain passwords, cookies or API bodies.
// Run: node tools/verify_production.cjs [--authenticated]
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const root = path.resolve(__dirname, '..');
const production = 'https://edt.liaoshiyun.dpdns.org';
const pages = 'https://edt-glass-ui.pages.dev';
const ua = 'edgetunnel-production-acceptance/20261128';
const hash = (bytes, algorithm = 'sha256', encoding = 'hex') => createHash(algorithm).update(bytes).digest(encoding);
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'tools/reports/admin-build.json'), 'utf8'));
const html = fs.readFileSync(path.join(root, 'ui-deploy/admin/index.html'));
const source = fs.readFileSync(path.join(root, '_worker.js'));
const version = /const Version = '([^']+)'/.exec(source.toString('utf8'))?.[1];
const expectedVersion = Number(version?.replace(/\D/g, ''));
const checks = [];
const report = {
  checkedAt: new Date().toISOString(),
  scope: 'Fixed project URLs; static GETs, optional login and read-only business endpoints. Normal application access may create access logs. No settings, nodes or KV data are edited.',
  authenticatedChecksRequested: process.argv.includes('--authenticated'),
  loginSucceeded: false,
  local: { htmlSha256: hash(html), workerSha256: hash(source), workerVersion: expectedVersion },
  checks,
};
async function fetchProject(url, init = {}) {
  const parsed = new URL(url);
  assert.ok([production, pages].includes(parsed.origin), 'Unexpected target origin');
  return fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(20000), ...init,
    headers: { 'User-Agent': ua, ...init.headers } });
}
async function check(name, fn) {
  try {
    const details = await fn();
    checks.push({ name, passed: true, ...details });
  } catch (error) {
    const failureCode = error.code === 'LOGIN_PAGE_RETURNED' ? 'LOGIN_PAGE_RETURNED' :
      error.name === 'SyntaxError' ? 'INVALID_JSON_RESPONSE' :
      error.name === 'AssertionError' ? 'CHECK_ASSERTION_FAILED' : 'CHECK_EXECUTION_FAILED';
    checks.push({ name, passed: false, failureCode });
  }
}
async function main() {
  await check('local-manifest', async () => {
    assert.equal(hash(html), manifest.htmlSha256, 'Local HTML differs from manifest');
    assert.equal(hash(fs.readFileSync(path.join(root, 'ui-src/admin/index.html'))), manifest.sourceSha256, 'Local source differs from manifest');
    assert.ok(Number.isFinite(expectedVersion) && expectedVersion > 0, 'Worker version missing');
    assert.equal(hash(fs.readFileSync(path.join(root, '_worker.v2.js'))), hash(source), 'Worker entrypoints differ');
    return { htmlSha256: hash(html), sourceSha256: manifest.sourceSha256 };
  });
  await Promise.all([
    check('public-admin-login-redirect', async () => {
      const response = await fetchProject(production + '/admin');
      await response.arrayBuffer();
      assert.equal(response.status, 302, 'Public admin status');
      assert.equal(response.headers.get('location'), '/login', 'Public admin redirect');
      return { status: response.status, location: '/login' };
    }),
    check('public-login', async () => {
      const response = await fetchProject(production + '/login');
      const text = await response.text();
      assert.equal(response.status, 200, 'Login page status');
      assert.match(response.headers.get('content-type') || '', /text\/html/, 'Login MIME');
      assert.ok(text.includes('<title>'), 'Login HTML missing title');
      return { status: response.status, bytes: Buffer.byteLength(text) };
    }),
    check('pages-html', async () => {
      const response = await fetchProject(pages + '/admin/');
      const bytes = Buffer.from(await response.arrayBuffer());
      assert.equal(response.status, 200, 'Pages HTML status');
      assert.equal(hash(bytes), hash(html), 'Pages HTML differs from current build');
      return { status: response.status, sha256: hash(bytes), bytes: bytes.length };
    }),
    ...manifest.assets.map(asset => check('asset:' + asset.file, async () => {
      assert.match(asset.file, /^assets\/admin\/[a-z]+\.[a-f0-9]+\.(?:css|js)$/);
      assert.equal(asset.url, pages + '/' + asset.file, 'Manifest asset URL');
      const response = await fetchProject(asset.url);
      const bytes = Buffer.from(await response.arrayBuffer());
      assert.equal(response.status, 200, 'Asset HTTP status');
      assert.equal(hash(bytes), asset.sha256, 'Asset SHA-256 mismatch');
      assert.equal('sha384-' + hash(bytes, 'sha384', 'base64'), asset.integrity, 'Asset SRI mismatch');
      assert.equal(response.headers.get('access-control-allow-origin'), '*', 'Asset CORS');
      assert.equal(response.headers.get('x-content-type-options'), 'nosniff', 'Asset nosniff');
      assert.match(response.headers.get('cache-control') || '', /max-age=31536000/, 'Asset max-age');
      assert.match(response.headers.get('cache-control') || '', /immutable/, 'Asset immutability');
      assert.match(response.headers.get('content-type') || '', asset.kind === 'js' ? /javascript/ : /text\/css/, 'Asset MIME');
      return { status: response.status, sha256: hash(bytes), sriVerified: true,
        lazy: asset.lazy, bytes: bytes.length };
    })),
  ]);
  if (report.authenticatedChecksRequested) {
    let cookie;
    await check('authenticated-login', async () => {
      let password = process.env.EDT_ADMIN_PASSWORD;
      if (!password) {
        const config = fs.readFileSync(path.join(root, 'wrangler.toml'), 'utf8');
        const vars = /^\[vars\]\s*\r?\n([\s\S]*?)(?=^\[|$(?![\s\S]))/m.exec(config)?.[1] || '';
        const literal = /^ADMIN\s*=\s*("(?:[^"\\]|\\.)*")\s*$/m.exec(vars)?.[1];
        if (literal) password = JSON.parse(literal);
      }
      assert.ok(password, 'Admin password missing from local configuration');
      const response = await fetchProject(production + '/login', { method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ password }) });
      assert.equal(response.status, 200, 'Login POST status');
      const contentType = response.headers.get('content-type') || '';
      if (!contentType.includes('application/json')) {
        await response.arrayBuffer();
        throw Object.assign(new Error('Login did not establish a session'), { code: 'LOGIN_PAGE_RETURNED' });
      }
      const data = await response.json();
      assert.equal(data.success, true, 'Login did not succeed');
      const setCookie = response.headers.get('set-cookie') || '';
      assert.ok(/^auth=[^;]+;/.test(setCookie), 'Authentication cookie missing');
      assert.ok(/HttpOnly/i.test(setCookie) && /Secure/i.test(setCookie), 'Cookie attributes missing');
      cookie = setCookie.split(';')[0];
      report.loginSucceeded = true;
      return { status: response.status, cookieAttributesVerified: true };
    });
    if (cookie) {
      await check('authenticated-admin-html', async () => {
        const response = await fetchProject(production + '/admin', { headers: { Cookie: cookie } });
        const bytes = Buffer.from(await response.arrayBuffer());
        assert.ok(response.status === 200, 'Authenticated admin status');
        const normalized = Buffer.from(bytes.toString('utf8').replace(/&#64;/g, '@'));
        assert.equal(hash(normalized), hash(html), 'Authenticated HTML differs from current build');
        return { status: response.status, sha256: hash(bytes), normalizedSha256: hash(normalized), bytes: bytes.length };
      });
      await check('authenticated-node-status', async () => {
        const response = await fetchProject(production + '/admin/nodes-status', { headers: { Cookie: cookie } });
        const data = await response.json();
        assert.equal(response.status, 200, 'Node status HTTP status');
        assert.equal(typeof data.enabled, 'boolean', 'Node status response shape');
        assert.equal(Boolean(data.error), false, 'Node status reported an error');
        return { status: response.status, responseShapeVerified: true };
      });
      await check('authenticated-worker-version', async () => {
        const response = await fetchProject(production + '/__diag', { headers: { Cookie: cookie } });
        const data = await response.json();
        assert.equal(response.status, 200, 'Diagnostics HTTP status');
        assert.equal(data['版本'], expectedVersion, 'Live Worker version differs from local');
        return { status: response.status, version: data['版本'] };
      });
    }
    cookie = undefined;
  }
  const authNames = ['authenticated-login', 'authenticated-admin-html', 'authenticated-node-status', 'authenticated-worker-version'];
  const publicResults = checks.filter(item => !authNames.includes(item.name));
  report.publicStaticChecksPassed = publicResults.length === manifest.assets.length + 4 && publicResults.every(item => item.passed);
  report.authenticatedChecksPassed = report.authenticatedChecksRequested ? report.loginSucceeded &&
    authNames.every(name => checks.some(item => item.name === name && item.passed)) : null;
  report.coverage = report.authenticatedChecksRequested ? 'public-static-and-authenticated' : 'public-static-only';
  report.passed = report.publicStaticChecksPassed && (!report.authenticatedChecksRequested || report.authenticatedChecksPassed);
  const stamp = report.checkedAt.replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const destination = path.join(root, 'tools/reports/production-acceptance-' + stamp + '.json');
  fs.writeFileSync(destination, JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log(JSON.stringify({ ...report, reportFile: path.relative(root, destination) }, null, 2));
  if (!report.passed) process.exitCode = 1;
}
main().catch(() => { console.error('Production verification failed before a report was saved'); process.exitCode = 1; });
