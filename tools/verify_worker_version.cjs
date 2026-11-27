'use strict';
// One read-only version query using the existing project configuration; no credential output.
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const destination = path.join(root, 'tools/reports/worker-version-20261128.json');
const report = { checkedAt: new Date().toISOString(), passed: false,
  scope: 'One GET to the fixed production version endpoint with the existing project UUID. No login attempt or KV/settings mutation.',
  credentialSource: 'current local project configuration; value omitted' };
(async () => {
  const config = fs.readFileSync(path.join(root, 'wrangler.toml'), 'utf8');
  const vars = /^\[vars\]\s*\r?\n([\s\S]*?)(?=^\[|$(?![\s\S]))/m.exec(config)?.[1] || '';
  const literal = /^UUID\s*=\s*("(?:[^"\\]|\\.)*")\s*$/m.exec(vars)?.[1];
  const uuid = literal ? JSON.parse(literal) : '';
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(uuid)) {
    report.failureCode = 'LOCAL_UUID_UNAVAILABLE'; return;
  }
  const local = fs.readFileSync(path.join(root, '_worker.js'), 'utf8');
  const version = /const Version = '([^']+)'/.exec(local)?.[1];
  report.expectedVersion = Number(version?.replace(/\D/g, ''));
  const url = new URL('https://edt.liaoshiyun.dpdns.org/version');
  url.searchParams.set('uuid', uuid);
  const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(20000),
    headers: { 'User-Agent': 'edgetunnel-readonly-version-check/20261128' } });
  report.status = response.status;
  const isJson = (response.headers.get('content-type') || '').includes('application/json');
  if (response.status !== 200 || !isJson) {
    await response.arrayBuffer(); report.failureCode = 'VERSION_RESPONSE_NOT_JSON_200'; return;
  }
  let data;
  try { data = await response.json(); }
  catch { report.failureCode = 'INVALID_VERSION_JSON'; return; }
  if (typeof data.Version !== 'number' || !Number.isFinite(data.Version)) {
    report.failureCode = 'VERSION_FIELD_UNAVAILABLE'; return;
  }
  report.observedVersion = data.Version;
  report.passed = data.Version === report.expectedVersion;
  if (!report.passed) report.failureCode = 'VERSION_DIFFERS_FROM_LOCAL';
})().catch(() => { report.failureCode = 'CHECK_EXECUTION_FAILED'; }).finally(() => {
  fs.writeFileSync(destination, JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log(JSON.stringify(report, null, 2));
  if (!report.passed) process.exitCode = 1;
});
