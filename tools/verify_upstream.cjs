'use strict';
// Inspect official upstream without changing either Worker or running upstream code.
// Saves a verified blob under ignored .upstream-cache and a metadata report under tools/reports.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const root = path.resolve(__dirname, '..');
const base = '8723364cf95584f6621f3085c032a17ba4d758d1';
const api = 'https://api.github.com/repos/cmliu/edgetunnel';
const sha256 = b => createHash('sha256').update(b).digest('hex');
const gitBlob = b => createHash('sha1').update('blob ' + b.length + '\0').update(b).digest('hex');
async function getJson(url) {
  const response = await fetch(url, { headers: { 'User-Agent': 'edgetunnel-upstream-check' },
    signal: AbortSignal.timeout(20000) });
  assert.equal(response.status, 200, 'GitHub metadata HTTP status');
  return response.json();
}
function dispatch(source) {
  const start = source.indexOf("if (访问路径 === 'api/v1/session'");
  assert.ok(start > -1, 'Proxy dispatch missing');
  const end = source.indexOf("} else if (访问路径 === 'version')", start);
  assert.ok(end > start, 'Proxy dispatch boundary missing');
  return source.slice(start, end).replace(/\r\n/g, '\n').trimEnd();
}
function handler(source) {
  const normalized = source.replace(/\r\n/g, '\n');
  const start = normalized.indexOf('const 飞机票务处理请求 = (() => {');
  assert.ok(start > -1, 'Proxy handler missing');
  const endMarker = '\n\treturn handleRequest;\n})();';
  const end = normalized.indexOf(endMarker, start);
  assert.ok(end > start, 'Proxy handler boundary missing');
  return normalized.slice(start, end + endMarker.length);
}
(async () => {
  const head = await getJson(api + '/commits/main');
  const [tree, comparison] = await Promise.all([
    getJson(api + '/git/trees/' + head.commit.tree.sha),
    getJson(api + '/compare/' + base + '...' + head.sha + '?per_page=1'),
  ]);
  const entry = tree.tree.find(item => item.path === '_worker.js');
  assert.ok(entry && entry.type === 'blob', 'Upstream Worker tree entry missing');
  const response = await fetch('https://raw.githubusercontent.com/cmliu/edgetunnel/' + head.sha + '/_worker.js',
    { signal: AbortSignal.timeout(20000) });
  assert.equal(response.status, 200, 'Upstream Worker download status');
  const upstreamBytes = Buffer.from(await response.arrayBuffer());
  assert.equal(gitBlob(upstreamBytes), entry.sha, 'Upstream download differs from Git tree blob');
  const upstream = upstreamBytes.toString('utf8');
  const localBytes = fs.readFileSync(path.join(root, '_worker.js'));
  const local = localBytes.toString('utf8');
  const upstreamVersion = /const Version = '([^']+)'/.exec(upstream)?.[1];
  const localVersion = /const Version = '([^']+)'/.exec(local)?.[1];
  const checks = {
    workerUnchangedSinceBase: !(comparison.files || []).some(item => item.filename === '_worker.js'),
    matchingVersion: upstreamVersion === localVersion,
    identicalProxyDispatch: dispatch(upstream) === dispatch(local),
    identicalProxyHandler: handler(upstream) === handler(local),
    matchingEntrypoints: localBytes.equals(fs.readFileSync(path.join(root, '_worker.v2.js'))),
    localPagesOriginMarkerPresent: local.includes("const Pages静态页面 = 'https://edt-glass-ui.pages.dev'"),
    localPageCacheMarkersPresent: local.includes('const Pages页面缓存 = new Map()') && local.includes('Pages缓存回退上限 = 15 * 60 * 1000'),
    localNodeApiMarkersPresent: ['admin/nodes-status', 'admin/nodes-refresh', 'admin/nodes-clean',
      'admin/nodes-restore', 'admin/init'].every(route => local.includes("访问路径 === '" + route + "'")),
  };
  const report = {
    checkedAt: new Date().toISOString(), passed: Object.values(checks).every(Boolean),
    upstream: { repository: 'https://github.com/cmliu/edgetunnel', commit: head.sha,
      committedAt: head.commit.committer.date, sourceUrl: 'https://github.com/cmliu/edgetunnel/commit/' + head.sha,
      baseCommit: base, workerGitBlob: entry.sha, workerSha256: sha256(upstreamBytes), version: upstreamVersion,
      netFilesChangedSinceBase: (comparison.files || []).map(item => item.filename) },
    local: { workerSha256: sha256(localBytes), version: localVersion }, checks,
  };
  const directory = path.join(root, '.upstream-cache');
  fs.mkdirSync(directory, { recursive: true });
  const artifact = path.join(directory, 'worker-' + head.sha + '.js');
  if (fs.existsSync(artifact)) assert.equal(sha256(fs.readFileSync(artifact)), sha256(upstreamBytes));
  else fs.writeFileSync(artifact, upstreamBytes, { flag: 'wx' });
  const destination = path.join(root, 'tools/reports/upstream-verification.json');
  fs.writeFileSync(destination, JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log(JSON.stringify({ ...report, reportFile: path.relative(root, destination) }, null, 2));
  if (!report.passed) process.exitCode = 1;
})().catch(error => { console.error(error.message); process.exitCode = 1; });
