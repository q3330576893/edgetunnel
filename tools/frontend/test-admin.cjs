'use strict';
// Local fixture only. No Cloudflare credentials or production writes.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const { chromium } = require('playwright-core');
const root = path.resolve(__dirname, '../..');
const reportDir = path.join(root, 'tools/reports');
const shotsRelative = 'shots/ui-refactor-20261128';
const shots = path.join(root, shotsRelative);
fs.mkdirSync(shots, { recursive: true });
const manifest = JSON.parse(fs.readFileSync(path.join(reportDir, 'admin-build.json'), 'utf8'));
const builtHtmlSha256 = crypto.createHash('sha256')
  .update(fs.readFileSync(path.join(root, 'ui-deploy/admin/index.html'))).digest('hex');
assert.equal(builtHtmlSha256, manifest.htmlSha256, 'Build report does not match deployed HTML');
const counts = new Map();
const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/admin-config.json'), 'utf8'));
const visualViewports = [{ width: 1400, height: 1000 }, { width: 390, height: 844 }, { width: 320, height: 740 }];
let assetOrigin;
function send(req, res, body, type = 'application/json', cache = 'no-store') {
  const bytes = Buffer.isBuffer(body) ? body : Buffer.from(body);
  const etag = '"' + crypto.createHash('sha256').update(bytes).digest('hex') + '"';
  const headers = { 'Content-Type': type, 'Cache-Control': cache,
    'Access-Control-Allow-Origin': '*', 'Timing-Allow-Origin': '*',
    'X-Content-Type-Options': 'nosniff', ETag: etag };
  if (req.headers['if-none-match'] === etag) { res.writeHead(304, headers); return res.end(); }
  const encoded = zlib.gzipSync(bytes);
  res.writeHead(200, { ...headers, 'Content-Encoding': 'gzip', 'Content-Length': encoded.length });
  res.end(encoded);
}
function handler(req, res) {
  const url = new URL(req.url, 'http://fixture.invalid');
  const name = url.pathname;
  counts.set(name, (counts.get(name) || 0) + 1);
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
  if (name.startsWith('/assets/admin/')) {
    const file = path.resolve(root, 'ui-deploy', '.' + name);
    if (!file.startsWith(path.join(root, 'ui-deploy/assets/admin') + path.sep) || !fs.existsSync(file)) {
      res.writeHead(404); return res.end();
    }
    const type = file.endsWith('.js') ? 'text/javascript; charset=utf-8' : 'text/css; charset=utf-8';
    return send(req, res, fs.readFileSync(file), type, 'public, max-age=31536000, immutable');
  }
  if (name === '/baseline/admin/' || name === '/optimized/admin/') {
    const file = name.startsWith('/baseline') ? 'ui-src/admin/index.html' : 'ui-deploy/admin/index.html';
    const html = fs.readFileSync(path.join(root, file), 'utf8')
      .replaceAll('https://edt-glass-ui.pages.dev/assets/admin/', assetOrigin + '/assets/admin/');
    // Keep this regression fixture independent of external fonts, map/CDN and network probes.
    res.setHeader('Content-Security-Policy', "default-src 'self' data: blob: http://127.0.0.1:*; script-src 'self' 'unsafe-inline' 'unsafe-eval' http://127.0.0.1:*; style-src 'self' 'unsafe-inline' http://127.0.0.1:*; connect-src 'self' http://127.0.0.1:*; img-src 'self' data: blob: http://127.0.0.1:*");
    return send(req, res, html, 'text/html; charset=utf-8');
  }
  if (name === '/admin/config.json') return send(req, res, JSON.stringify(fixture));
  if (name === '/admin/nodes-status') return send(req, res, JSON.stringify({ enabled: true,
    checkedAt: new Date('2026-11-26T08:00:00Z').toISOString(), total: 3, alive: 2, kept: 2, added: 0 }));
  if (name === '/admin/ADD.txt') return send(req, res, '192.0.2.1:443#fixture\n', 'text/plain');
  if (name === '/admin/log.json') return send(req, res, '[]');
  if (name === '/' + fixture.UUID) return send(req, res, JSON.stringify({ Version: '2026-11-10 23:26:46' }));
  if (name === '/cdn-cgi/trace') return send(req, res, 'ip=192.0.2.1\nloc=CN\n', 'text/plain');
  res.writeHead(404); res.end('fixture not found');
}
const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const close = server => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
const counter = file => counts.get('/' + file) || 0;
async function snapshot(page) {
  return page.evaluate(() => {
    const properties = ['backgroundColor', 'backdropFilter', 'fontSize', 'fontFamily', 'color', 'borderRadius'];
    const styles = Object.fromEntries(['body', '.header', '.module', '.btn'].map(selector => {
      const el = document.querySelector(selector), css = el && getComputedStyle(el);
      return [selector, css ? Object.fromEntries(properties.map(p => [p, css[p]])) : null];
    }));
    return { title: document.title, classes: document.documentElement.className,
      reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
      link: document.getElementById('LinkURL').value,
      subscription: document.getElementById('subLink').value.replace(/https:\/\/[^/]+/, 'https://fixture.invalid'),
      styles, overflow: Math.max(0, document.documentElement.scrollWidth - innerWidth),
      globals: ['openOnlineOptimizeModal', 'openOptimizeStartModal', 'chooseOnlineOptimize',
        'toggleTheme', 'loadConfig', 'loadNodesStatus', 'refreshNodesNow', 'cleanNodesNow']
        .map(name => [name, typeof window[name]]) };
  });
}
async function settle(page) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.waitForTimeout(380);
}
async function ready(page, url, lowPerformance = true) {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.getElementById('LinkURL')?.value === 'vless://fixture.invalid');
  await page.waitForFunction(() => document.getElementById('autoNodesStats')?.value.includes('测速通过 2'));
  await page.waitForFunction(expected => document.documentElement.classList.contains('low-performance-mode') === expected, lowPerformance);
  await page.evaluate(() => document.fonts.ready);
  await settle(page);
}
async function fixtureContext(browser, viewport, { theme = 'light', reducedMotion = 'reduce' } = {}) {
  const context = await browser.newContext({ viewport, locale: 'zh-CN', timezoneId: 'Asia/Shanghai',
    colorScheme: theme, reducedMotion, serviceWorkers: 'block' });
  await context.addInitScript(({ theme }) => {
    localStorage.setItem('theme', theme);
    localStorage.setItem('userMode', 'simple');
    const originalFetch = window.fetch.bind(window);
    window.fetch = (input, options) => {
      const value = typeof input === 'string' ? input : input.url;
      const url = new URL(value, location.href);
      if (url.hostname !== '127.0.0.1') {
        const text = url.pathname.includes('SUBCONFIG') ? '[]' :
          url.pathname.includes('trace') ? 'ip=192.0.2.1\nloc=CN\n' :
          JSON.stringify({ ip: '192.0.2.1', country: 'CN', country_code: 'CN', loc: 'CN', name: 'fixture' });
        return Promise.resolve(new Response(text, { status: 200 }));
      }
      return originalFetch(input, options);
    };
  }, { theme });
  return context;
}
async function inspectLayout(page, label) {
  const state = await page.evaluate(() => {
    const containers = ['html', 'body', '.page-wrapper', '.workspace-shell', '.workspace-main'];
    const overflow = containers.map(selector => {
      const el = document.querySelector(selector);
      return { selector, pixels: el ? Math.max(0, el.scrollWidth - el.clientWidth) : null };
    });
    const candidates = document.querySelectorAll('.workspace-nav a, .workspace-section, .workspace-main .module, .workspace-main input, .workspace-main select, .workspace-main textarea, .workspace-main button');
    const outside = Array.from(candidates).filter(el => el.getClientRects().length).flatMap(el => {
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && (rect.left < -0.5 || rect.right > innerWidth + 0.5) ?
        [{ tag: el.tagName, id: el.id, classes: el.className, left: rect.left, right: rect.right }] : [];
    });
    const selectors = ['.workspace-shell', '.header', '.workspace-rail', '.workspace-main', '.workspace-primary', '.workspace-section', '.workspace-main .module'];
    const geometry = selectors.flatMap(selector => Array.from(document.querySelectorAll(selector)).filter(el => el.getClientRects().length).map((el, index) => {
      const rect = el.getBoundingClientRect(), css = getComputedStyle(el);
      return { selector, index, id: el.id, left: Math.round(rect.left * 100) / 100,
        width: Math.round(rect.width * 100) / 100, display: css.display,
        columns: css.gridTemplateColumns, columnGap: css.columnGap, rowGap: css.rowGap,
        padding: css.padding, collapsed: el.classList.contains('collapsed') };
    }));
    return { documentOverflow: Math.max(0, document.documentElement.scrollWidth - innerWidth), overflow, outside, geometry };
  });
  assert.equal(state.documentOverflow, 0, label + ': document overflows horizontally');
  assert.ok(state.overflow.every(item => item.pixels === 0), label + ': container overflow ' + JSON.stringify(state.overflow));
  assert.deepEqual(state.outside, [], label + ': visible controls leave viewport');
  return state;
}
async function materialState(page, lowPerformance, label) {
  const state = await page.evaluate(() => {
    const read = el => ({ id: el.id, tag: el.tagName, classes: el.className,
      backdropFilter: getComputedStyle(el).backdropFilter,
      color: getComputedStyle(el).color, fontSize: getComputedStyle(el).fontSize });
    return { lowPerformance: document.documentElement.classList.contains('low-performance-mode'),
      reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
      dark: document.documentElement.classList.contains('dark-mode'),
      shell: getComputedStyle(document.querySelector('.workspace-shell')).backdropFilter,
      surfaces: Array.from(document.querySelectorAll('.workspace-rail, .header, .workspace-main .module')).map(read),
      controls: Array.from(document.querySelectorAll('.workspace-main input, .workspace-main select, .workspace-main textarea, .workspace-main button')).map(read) };
  });
  assert.equal(state.lowPerformance, lowPerformance, label + ': wrong material mode');
  assert.equal(state.shell, 'none', label + ': outer shell creates nested blur');
  assert.ok(state.surfaces.length >= 3, label + ': missing glass surfaces');
  for (const surface of state.surfaces) {
    assert.equal(/\bblur\(/.test(surface.backdropFilter), !lowPerformance,
      label + ': surface blur ' + JSON.stringify(surface));
  }
  assert.ok(state.controls.length > 0, label + ': no form controls');
  for (const control of state.controls) {
    assert.equal(control.backdropFilter, 'none', label + ': nested control blur ' + JSON.stringify(control));
  }
  return state;
}
async function assertUnobscured(page, label) {
  await page.waitForFunction(() => !Array.from(document.querySelectorAll('.modal-overlay.show, #bootLoading, .boot-loading:not(.is-hidden), .mode-transition-overlay'))
    .some(el => {
      const css = getComputedStyle(el), rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && css.visibility !== 'hidden' &&
        css.display !== 'none' && Number(css.opacity) > 0;
    }), null, { timeout: 5000 });
  const blockers = await page.locator('.modal-overlay.show').evaluateAll(overlays =>
    overlays.filter(el => el.getClientRects().length).map(el => el.id));
  assert.deepEqual(blockers, [], label + ': modal overlay covers screenshot');
}
async function preparePresentation(page) {
  const title = page.locator('#linksModule > .module-title');
  if (await page.locator('#linksModule').evaluate(el => el.classList.contains('collapsed'))) await title.click();
  await page.waitForFunction(() => !document.getElementById('linksModule').classList.contains('collapsed'));
  await page.evaluate(() => document.querySelector('.page-wrapper').scrollTo({ top: 0, behavior: 'instant' }));
  await page.mouse.move(0, 0);
  await settle(page);
}
async function interactionCase(page, label) {
  const navigation = await page.locator('.workspace-nav a').evaluateAll(anchors => anchors.map(anchor => {
    const hash = anchor.getAttribute('href'), target = hash?.startsWith('#') && document.getElementById(hash.slice(1));
    return { hash, target: !!target, section: target?.matches('section.workspace-section'), label: target?.getAttribute('aria-labelledby') };
  }));
  assert.equal(navigation.length, 4, label + ': expected four workspace links');
  assert.equal(new Set(navigation.map(item => item.hash)).size, navigation.length);
  assert.ok(navigation.every(item => item.target && item.section && item.label), label + ': dangling navigation anchor');
  for (const item of navigation) {
    await page.locator('.workspace-nav a[href="' + item.hash + '"]').click();
    await page.waitForFunction(hash => {
      const rect = document.getElementById(hash.slice(1)).getBoundingClientRect();
      return location.hash === hash && rect.top < innerHeight && rect.bottom > 0;
    }, item.hash);
  }
  const nodes = page.locator('#autoNodesModule'), title = page.locator('#autoNodesModule > .module-title');
  assert.equal(await nodes.evaluate(el => el.classList.contains('collapsed')), false, label + ': first-visit node pool should be expanded');
  await title.click();
  await page.waitForFunction(() => document.getElementById('autoNodesModule').classList.contains('collapsed') &&
    getComputedStyle(document.querySelector('#autoNodesModule > .module-content')).display === 'none');
  await title.click();
  await page.waitForFunction(() => !document.getElementById('autoNodesModule').classList.contains('collapsed') &&
    document.querySelector('#autoNodesModule > .module-content').getBoundingClientRect().height > 0);
  await page.locator('#preferredSubscriptionModule > .module-title').click();
  assert.equal(await page.locator('#preferredSubscriptionModule').evaluate(el => el.classList.contains('collapsed')), false);
  await page.locator('#modeToggleBtn').click();
  await page.waitForFunction(() => !document.querySelector('.card-container').classList.contains('simple-mode') &&
    !document.getElementById('modeToggleBtn').disabled);
  await page.waitForFunction(() => {
    const modules = Array.from(document.querySelectorAll('.workspace-main .advanced-module:not(.mode-always-visible)'));
    return modules.length > 0 && modules.every(el => {
      const css = getComputedStyle(el);
      return css.display !== 'none' && Number(css.opacity) === 1 && css.pointerEvents !== 'none' &&
        el.getBoundingClientRect().height > 0;
    });
  });
  assert.ok(await page.locator('.workspace-main .advanced-module:not(.mode-always-visible)').evaluateAll(modules =>
    modules.every(el => Number(getComputedStyle(el).opacity) === 1)), label + ': expert modules remain hidden');
  await inspectLayout(page, label + '/expert');
  await page.locator('#detailsModule > .module-title').click();
  await page.locator('#subName').waitFor({ state: 'visible' });
  const originalName = await page.locator('#subName').inputValue();
  await page.locator('#subName').fill('Fixture edited');
  await page.locator('#subName').press('Tab');
  await page.waitForFunction(() => !document.getElementById('saveConfigBtn').disabled && !document.getElementById('cancelConfigBtn').disabled);
  await inspectLayout(page, label + '/editing');
  await page.locator('#cancelConfigBtn').click();
  await page.waitForFunction(expected => document.getElementById('subName').value === expected &&
    document.getElementById('saveConfigBtn').disabled && document.getElementById('cancelConfigBtn').disabled, originalName);
  await page.locator('#detailsModule > .module-title').click();
  await page.locator('#modeToggleBtn').click();
  await page.waitForFunction(() => document.querySelector('.card-container').classList.contains('simple-mode') &&
    !document.getElementById('modeToggleBtn').disabled);
  await page.waitForFunction(() => {
    const modules = Array.from(document.querySelectorAll('.workspace-main .advanced-module:not(.mode-always-visible)'));
    return modules.length > 0 && modules.every(el => {
      const css = getComputedStyle(el);
      return Number(css.opacity) === 0 && parseFloat(css.maxHeight) === 0 && css.pointerEvents === 'none' &&
        parseFloat(css.paddingTop) === 0 && parseFloat(css.paddingBottom) === 0 &&
        el.getBoundingClientRect().height <= 3;
    });
  });
  assert.ok(await page.locator('.workspace-main .advanced-module:not(.mode-always-visible)').evaluateAll(modules =>
    modules.every(el => Number(getComputedStyle(el).opacity) === 0 && getComputedStyle(el).pointerEvents === 'none')),
  label + ': simple mode exposes advanced modules');
  await inspectLayout(page, label + '/simple');
  return { navigation, moduleCollapseVerified: true, preferredExpandedVerified: true,
    simpleExpertVerified: true, editCancelVerified: true, originalName };
}
async function visualCase(browser, viewport, theme, uiOrigin) {
  const label = `${viewport.width}-${theme}`;
  console.log('Material and interactions:', label);
  let glassLayout;
  const cases = [];
  for (const lowPerformance of [false, true]) {
    const mode = lowPerformance ? 'lite' : 'glass';
    const context = await fixtureContext(browser, viewport, { theme, reducedMotion: 'no-preference' });
    const page = await context.newPage(), errors = [];
    page.on('pageerror', error => errors.push(error.message));
    try {
      await ready(page, `${uiOrigin}/optimized/admin/?lite=${lowPerformance ? 1 : 0}`, lowPerformance);
      await preparePresentation(page);
      const material = await materialState(page, lowPerformance, label + '/' + mode);
      assert.equal(material.reducedMotion, false, label + ': normal motion context required');
      assert.equal(material.dark, theme === 'dark');
      const layout = await inspectLayout(page, label + '/' + mode);
      if (!lowPerformance) glassLayout = layout.geometry;
      else assert.deepEqual(layout.geometry, glassLayout, label + ': lite mode changes layout');
      const screenshot = `${shotsRelative}/${viewport.width}-${mode}-${theme}.png`;
      await assertUnobscured(page, label + '/' + mode);
      await page.screenshot({ path: path.join(root, screenshot), animations: 'disabled' });
      const interaction = !lowPerformance ? await interactionCase(page, label) : null;
      assert.deepEqual(errors, [], label + '/' + mode + ': uncaught browser errors');
      cases.push({ viewport, theme, mode, material, layout, screenshot, interaction, errors });
    } catch (error) {
      const failure = path.join(shots, `${viewport.width}-${mode}-${theme}-failure.png`);
      await page.screenshot({ path: failure, animations: 'disabled' }).catch(() => {});
      console.error('Failure screenshot:', failure);
      throw error;
    } finally {
      await context.close();
    }
  }
  return cases;
}
async function optimizerLoaded(page) {
  await page.waitForFunction(() => {
    const frame = document.getElementById('onlineOptimizeFrame');
    const doc = frame?.contentDocument;
    const assets = doc && Array.from(doc.querySelectorAll('[data-edt-optimizer-asset]'));
    return frame?.dataset.loaded === 'true' && !frame.dataset.loading && !!doc.querySelector('main') &&
      assets.length === 2 && assets.every(asset => asset.dataset.edtLoaded === 'true' && !asset.dataset.edtLoadFailed);
  }, null, { timeout: 10000 }).catch(async error => {
    console.error('Optimizer readiness failure', JSON.stringify(await page.evaluate(() => {
      const frame = document.getElementById('onlineOptimizeFrame');
      const doc = frame?.contentDocument;
      return { frame: { ...frame?.dataset }, attempt: doc?.documentElement?.dataset.edtAttempt,
        readyState: doc?.readyState, main: !!doc?.querySelector('main'),
        resources: Array.from(doc?.querySelectorAll('[data-edt-optimizer-asset]') || [])
          .map(asset => ({ tag: asset.tagName, href: asset.href || asset.src, data: { ...asset.dataset } })) };
    })));
    throw error;
  });
}
async function retryCase(browser, viewport, uiOrigin, mode) {
  console.log('Optimizer retry:', viewport.width, mode);
  const context = await fixtureContext(browser, viewport);
  let release = () => {};
  try {
    const page = await context.newPage(), errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const kind = mode === 'css-503' ? 'css' : 'js';
    const asset = manifest.assets.find(asset => asset.lazy && asset.kind === kind);
    assert.ok(asset, 'Missing optimizer asset for ' + mode);
    let requests = 0;
    const gate = new Promise(resolve => { release = resolve; });
    await page.route('**/' + asset.file, async route => {
      requests++;
      if (requests !== 1) return route.continue();
      if (mode === 'close-during-load') {
        await gate;
        return route.abort('aborted').catch(() => {});
      }
      if (mode === 'sri-mismatch') {
        const source = fs.readFileSync(path.join(root, 'ui-deploy', asset.file), 'utf8');
        return route.fulfill({ status: 200, contentType: 'text/javascript; charset=utf-8',
          headers: { 'Access-Control-Allow-Origin': '*' }, body: source + '\n/* integrity mismatch fixture */' });
      }
      return route.fulfill({ status: 503, contentType: 'text/plain',
        headers: { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' }, body: 'fixture unavailable' });
    });
    await ready(page, `${uiOrigin}/optimized/admin/`);
    const firstRequest = mode === 'close-during-load' ?
      page.waitForRequest(request => request.url().endsWith('/' + asset.file), { timeout: 10000 }) : null;
    await page.evaluate(() => openOnlineOptimizeModal());
    if (mode === 'close-during-load') {
      await firstRequest;
      assert.equal(await page.evaluate(() => document.getElementById('onlineOptimizeFrame').dataset.loading), 'true');
    } else {
      await page.waitForFunction(() => {
        const frame = document.getElementById('onlineOptimizeFrame');
        return !frame.dataset.loading && !frame.dataset.loaded &&
          !!frame.contentDocument?.querySelector('[data-edt-load-failed="true"]');
      });
    }
    const failedAttempt = await page.evaluate(() => document.getElementById('onlineOptimizeFrame').contentDocument.documentElement.dataset.edtAttempt);
    await page.evaluate(() => closeOnlineOptimizeModal());
    assert.deepEqual(await page.evaluate(() => {
      const frame = document.getElementById('onlineOptimizeFrame');
      return { loaded: !!frame.dataset.loaded, loading: !!frame.dataset.loading,
        source: frame.hasAttribute('srcdoc'), shown: document.getElementById('onlineOptimizeModal').classList.contains('show'),
        overflow: document.body.style.overflow };
    }), { loaded: false, loading: false, source: false, shown: false, overflow: '' });
    await page.evaluate(() => openOnlineOptimizeModal());
    await optimizerLoaded(page);
    release();
    const successfulAttempt = await page.evaluate(() => document.getElementById('onlineOptimizeFrame').contentDocument.documentElement.dataset.edtAttempt);
    assert.notEqual(successfulAttempt, failedAttempt, 'Retry must start a new iframe attempt');
    assert.ok(requests >= 2, 'Failed asset was not requested again');
    const beforeReuse = requests;
    await page.evaluate(() => { closeOnlineOptimizeModal(); openOnlineOptimizeModal(); });
    await optimizerLoaded(page);
    assert.equal(requests, beforeReuse, 'Successfully loaded optimizer should be reused');
    assert.deepEqual(errors, [], mode + ': uncaught browser errors');
    return { viewport, mode, passed: true, failedAttempt, successfulAttempt, assetRequests: requests,
      closedLoadingStateCleared: true, successReused: true, errors };
  } finally {
    release();
    await context.close();
  }
}
(async () => {
  const uiServer = http.createServer(handler), assetsServer = http.createServer(handler);
  let browser;
  const results = [], retryResults = [], visualResults = [];
  try {
    await Promise.all([listen(uiServer), listen(assetsServer)]);
    const uiOrigin = 'http://127.0.0.1:' + uiServer.address().port;
    assetOrigin = 'http://127.0.0.1:' + assetsServer.address().port;
    browser = await chromium.launch({ executablePath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      headless: true, args: ['--disable-gpu', '--no-first-run', '--disable-background-networking'] });
    for (const viewport of [{ width: 1400, height: 1000 }, { width: 390, height: 844 }]) {
      const label = viewport.width > 500 ? 'desktop' : 'mobile';
      let baseline;
      for (const variant of ['baseline', 'optimized']) {
        const context = await fixtureContext(browser, viewport);
        const page = await context.newPage(), errors = [];
        page.on('pageerror', error => errors.push(error.message));
        const beforeLazy = manifest.assets.filter(a => a.lazy).map(a => counter(a.file));
        await ready(page, `${uiOrigin}/${variant}/admin/`);
        const state = await snapshot(page);
        assert.ok(state.globals.every(([, type]) => type === 'function'), 'Global handlers missing');
        assert.equal(state.link, 'vless://fixture.invalid');
        assert.match(state.subscription, /fixture-token$/);
        assert.equal(state.overflow, 0, `${label}/${variant}: horizontal overflow`);
        await inspectLayout(page, `${label}/${variant}`);
        await assertUnobscured(page, `${label}/${variant}`);
        await page.screenshot({ path: path.join(shots, `${label}-${variant}.png`), animations: 'disabled' });
        if (variant === 'baseline') baseline = state;
        else assert.deepEqual(state, baseline, `${label}: source and built page differ`);
        assert.deepEqual(manifest.assets.filter(a => a.lazy).map(a => counter(a.file)), beforeLazy, 'Optimizer assets loaded before the modal opened');
        await page.locator('#themeToggle').click();
        await page.waitForFunction(() => document.documentElement.classList.contains('dark-mode'));
        await page.locator('#themeToggle').click();
        await page.waitForFunction(() => !document.documentElement.classList.contains('dark-mode'));
        await page.evaluate(() => openOptimizeStartModal());
        await page.waitForFunction(() => document.getElementById('optimizeStartModal').classList.contains('show'));
        await page.evaluate(() => chooseOnlineOptimize());
        await page.waitForFunction(() => {
          const frame = document.getElementById('onlineOptimizeFrame');
          return frame?.contentDocument?.readyState === 'complete' && frame.contentDocument.querySelector('main');
        });
        await page.waitForFunction(() => document.getElementById('onlineOptimizeFrame').dataset.loaded === 'true');
        if (variant === 'optimized') await optimizerLoaded(page);
        const frame = page.frames().find(frame => frame.url() === 'about:srcdoc');
        assert.ok(frame, 'srcdoc iframe was not created');
        const iframeState = await frame.evaluate(() => ({ sheets: document.styleSheets.length,
          scripts: document.scripts.length, title: document.title, button: !!document.querySelector('button') }));
        assert.ok(iframeState.sheets >= 1 && iframeState.scripts >= 1 && iframeState.button, 'Optimizer did not initialize');
        if (variant === 'optimized') {
          for (const a of manifest.assets.filter(a => a.lazy)) assert.ok(counter(a.file) > beforeLazy[manifest.assets.filter(a => a.lazy).indexOf(a)]);
          const initialAssets = manifest.assets.filter(a => !a.lazy);
          const beforeWarm = initialAssets.map(a => counter(a.file));
          const warmPage = await context.newPage();
          await ready(warmPage, `${uiOrigin}/optimized/admin/`);
          assert.deepEqual(initialAssets.map(a => counter(a.file)), beforeWarm, 'Warm navigation requested immutable assets again');
          await warmPage.close();
        }
        assert.deepEqual(errors, [], `${label}/${variant} uncaught browser errors`);
        results.push({ viewport, variant, errors, iframeState, state });
        await context.close();
      }
      for (const mode of ['css-503', 'js-503', 'sri-mismatch', 'close-during-load']) {
        retryResults.push(await retryCase(browser, viewport, uiOrigin, mode));
      }
    }
    for (const viewport of visualViewports) {
      for (const theme of ['light', 'dark']) {
        visualResults.push(...await visualCase(browser, viewport, theme, uiOrigin));
      }
    }
    assert.equal(crypto.createHash('sha256').update(fs.readFileSync(path.join(root, 'ui-deploy/admin/index.html'))).digest('hex'),
      builtHtmlSha256, 'Deployed HTML changed during regression; rerun against the final build');
    const result = { passed: true, generatedAt: new Date().toISOString(), buildHtmlSha256: builtHtmlSha256,
      environment: 'Synthetic local fixture; external fonts/CDN/network probes isolated',
      fixture: 'tools/frontend/fixtures/admin-config.json',
      sourceAndBuiltEquivalent: true, lazyOptimizerVerified: true, warmAssetCacheVerified: true,
      optimizerRetryVerified: true, optimizerCancelVerified: true,
      materialModesVerified: true, navigationVerified: true, interactionVerified: true,
      results, retryResults, visualResults,
      assetRequests: Object.fromEntries([...counts].filter(([key]) => key.startsWith('/assets/admin/'))) };
    fs.writeFileSync(path.join(reportDir, 'admin-browser.json'), JSON.stringify(result, null, 2) + '\n');
    console.log(JSON.stringify({ passed: true, cases: results.length, retryCases: retryResults.length,
      materialCases: visualResults.length, buildHtmlSha256: builtHtmlSha256,
      lazyOptimizerVerified: true, warmAssetCacheVerified: true, optimizerRetryVerified: true,
      optimizerCancelVerified: true, materialModesVerified: true, navigationVerified: true, interactionVerified: true,
      report: 'tools/reports/admin-browser.json', screenshots: shotsRelative }, null, 2));
  } catch (error) {
    fs.writeFileSync(path.join(reportDir, 'admin-browser-failure.json'), JSON.stringify({
      passed: false, generatedAt: new Date().toISOString(), buildHtmlSha256: builtHtmlSha256,
      error: error.stack || error.message, results, retryResults, visualResults,
      screenshots: shotsRelative }, null, 2) + '\n');
    throw error;
  } finally {
    if (browser) await browser.close();
    await Promise.all([close(uiServer), close(assetsServer)]);
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
