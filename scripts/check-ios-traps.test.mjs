import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  checkUrlReferrerPolicy,
  collectFiles,
  isHostAllowed,
  parseSafariVersion,
  runCli,
  scanContent,
} from './check-ios-traps.mjs';

test('parseSafariVersion handles major and major.minor', () => {
  assert.equal(parseSafariVersion('16.3'), 1603);
  assert.equal(parseSafariVersion('16.4'), 1604);
  assert.equal(parseSafariVersion('26'), 2600);
  assert.throws(() => parseSafariVersion('abc'));
});

test('V1: flags sticky co-located with fixed overlay, passes relative', () => {
  const bad = `
    <div class="fixed inset-0 flex flex-col">
      <header class="sticky top-0">Title</header>
      <main class="overflow-y-auto"></main>
    </div>`;
  const hits = scanContent(bad, 'Modal.vue');
  assert.equal(hits.filter((h) => h.id === 'V1').length, 1);

  const good = `
    <div class="fixed inset-0 flex flex-col">
      <header class="relative shrink-0">Title</header>
      <main class="overflow-y-auto"></main>
    </div>`;
  assert.equal(scanContent(good, 'Modal.vue').filter((h) => h.id === 'V1').length, 0);
});

test('V3: flags OS-only iOS UA parser without Version/ fallback', () => {
  const bad = `const m = ua.match(/CPU (?:iPhone )?OS (\\d+)_(\\d+)/);`;
  assert.equal(scanContent(bad, 'ua.ts').filter((h) => h.id === 'V3').length, 1);

  const good = `
    const safari = ua.match(/Version\\/(\\d+\\.\\d+)/);
    const os = ua.match(/CPU (?:iPhone )?OS (\\d+)_(\\d+)/);
  `;
  assert.equal(scanContent(good, 'ua.ts').filter((h) => h.id === 'V3').length, 0);
});

test('V4: catches @media range syntax in source and minified built CSS when minSafari < 16.4', () => {
  const minifiedBuiltCss = '.a{color:red}@media (width >= 768px){.a{color:blue}}.b{margin:0}';
  const legacyHits = scanContent(minifiedBuiltCss, 'dist/app.css', { minSafariVersion: 1603, built: true });
  assert.equal(legacyHits.filter((h) => h.id === 'V4' && h.severity === 'error').length, 1);

  const modernHits = scanContent(minifiedBuiltCss, 'dist/app.css', { minSafariVersion: 1604, built: true });
  assert.equal(modernHits.filter((h) => h.id === 'V4').length, 0);
});

test('V5: catches regex lookbehind in literal and RegExp constructor when minSafari < 16.4', () => {
  const code = `
    const a = /(?<=@)\\w+/g;
    const b = new RegExp('(?<!foo)bar');
  `;
  const hits = scanContent(code, 'parser.js', { minSafariVersion: 1603 });
  assert.equal(hits.filter((h) => h.id === 'V5' && h.severity === 'error').length, 2);

  // Ignored when Safari 16.4+ baseline
  assert.equal(scanContent(code, 'parser.js', { minSafariVersion: 1604 }).filter((h) => h.id === 'V5').length, 0);

  // Safe capturing group passes
  const safe = `const a = /@(\\w+)/g;`;
  assert.equal(scanContent(safe, 'parser.js', { minSafariVersion: 1600 }).filter((h) => h.id === 'V5').length, 0);
});

test('W1: flags bare 1fr in CSS and Tailwind arbitrary grid-cols, passes minmax(0, 1fr)', () => {
  const badCss = `.tabs { display: grid; grid-template-columns: 1fr 1fr; }`;
  assert.equal(scanContent(badCss, 'tabs.css').filter((h) => h.id === 'W1').length, 1);

  const goodCss = `.tabs { display: grid; grid-template-columns: minmax(0, 1fr) repeat(2, minmax(0, 1fr)); }`;
  assert.equal(scanContent(goodCss, 'tabs.css').filter((h) => h.id === 'W1').length, 0);

  const badTw = `<div class="grid grid-cols-[1fr_auto]"></div>`;
  assert.equal(scanContent(badTw, 'Tabs.vue').filter((h) => h.id === 'W1').length, 1);

  const goodTw = `<div class="grid grid-cols-[minmax(0,1fr)_auto]"></div>`;
  assert.equal(scanContent(goodTw, 'Tabs.vue').filter((h) => h.id === 'W1').length, 0);
});

test('W2: catches interactive-widget meta and visualViewport resize without scroll', () => {
  const badMeta = `<meta name="viewport" content="width=device-width, initial-scale=1, interactive-widget=resizes-content">`;
  assert.equal(scanContent(badMeta, 'index.html').filter((h) => h.id === 'W2' && h.severity === 'error').length, 1);

  const badVv = `window.visualViewport?.addEventListener('resize', onResize);`;
  assert.equal(scanContent(badVv, 'sheet.ts').filter((h) => h.id === 'W2').length, 1);

  const goodVv = `
    window.visualViewport?.addEventListener('resize', update);
    window.visualViewport?.addEventListener('scroll', update);
  `;
  assert.equal(scanContent(goodVv, 'sheet.ts').filter((h) => h.id === 'W2').length, 0);
});

test('W3: flags iPhone|iPad UA detector missing maxTouchPoints', () => {
  const bad = `const isIos = /iPhone|iPad/.test(navigator.userAgent);`;
  assert.equal(scanContent(bad, 'device.ts').filter((h) => h.id === 'W3').length, 1);

  const good = `const isIos = /iPhone|iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);`;
  assert.equal(scanContent(good, 'device.ts').filter((h) => h.id === 'W3').length, 0);
});

test('W4: flags space-separated dates and non-colon offsets, passes ISO 8601', () => {
  const bad = `
    const d1 = new Date('2026-03-15 12:00:00');
    const d2 = Date.parse("2026-03-15T12:00:00+0800");
  `;
  assert.equal(scanContent(bad, 'date.ts').filter((h) => h.id === 'W4' && h.severity === 'error').length, 2);

  const good = `
    const d1 = new Date('2026-03-15T12:00:00+08:00');
    const d2 = new Date('2026-03-15T12:00:00Z');
  `;
  assert.equal(scanContent(good, 'date.ts').filter((h) => h.id === 'W4').length, 0);
});

test('W5: flags await before clipboard.writeText / window.open, passes sync pre-open & ClipboardItem', () => {
  const bad = `
    btn.addEventListener('click', async () => {
      const url = await fetchUrl();
      await navigator.clipboard.writeText(url);
      window.open(url, '_blank');
    });
  `;
  assert.equal(scanContent(bad, 'share.ts').filter((h) => h.id === 'W5').length, 2);

  const good = `
    btn.addEventListener('click', async () => {
      const popup = window.open('', '_blank', 'noopener');
      const url = await fetchUrl();
      if (popup) popup.location.href = url;
    });
    copyBtn.addEventListener('click', () => {
      navigator.clipboard.write([new ClipboardItem({ 'text/plain': fetchBlob() })]);
    });
  `;
  assert.equal(scanContent(good, 'share.ts').filter((h) => h.id === 'W5').length, 0);
});

test('W7: flags document.cookie max-age > 7 days', () => {
  const bad = `document.cookie = 'pref=1; max-age=31536000; path=/';`;
  assert.equal(scanContent(bad, 'cookie.ts').filter((h) => h.id === 'W7').length, 1);

  const good = `document.cookie = 'pref=1; max-age=86400; path=/';`;
  assert.equal(scanContent(good, 'cookie.ts').filter((h) => h.id === 'W7').length, 0);
});

test('M1, M2, M3, M4 detection and inline suppression', () => {
  const m1Bad = `<div class="fixed inset-0 h-screen"></div>`;
  assert.equal(scanContent(m1Bad, 'Popup.vue').filter((h) => h.id === 'M1').length, 1);

  const m2Bad = `window.addEventListener('resize', () => collapseText());`;
  assert.equal(scanContent(m2Bad, 'text.ts').filter((h) => h.id === 'M2').length, 1);
  const m2Good = `window.addEventListener('resize', () => { if (window.innerWidth !== prev) collapseText(); });`;
  assert.equal(scanContent(m2Good, 'text.ts').filter((h) => h.id === 'M2').length, 0);

  const m3Bad = `.page { overflow-x: hidden; } .bar { position: sticky; top: 0; }`;
  assert.equal(scanContent(m3Bad, 'page.css').filter((h) => h.id === 'M3' && h.severity === 'warn').length, 1);
  const m3Good = `.page { overflow-x: clip; } .bar { position: sticky; top: 0; }`;
  assert.equal(scanContent(m3Good, 'page.css').filter((h) => h.id === 'M3').length, 0);

  const m4Bad = `
    .outline { -webkit-text-stroke: 2px #000; }
  `;
  assert.equal(scanContent(m4Bad, 'text.css').filter((h) => h.id === 'M4').length, 1);

  const m4Unload = `window.addEventListener('unload', cleanup);`;
  assert.equal(scanContent(m4Unload, 'life.ts').filter((h) => h.id === 'M4').length, 1);

  const suppressed = `
    // ios-safari-pitfalls-ignore
    const d = new Date('2026-03-15 12:00:00');
  `;
  assert.equal(scanContent(suppressed, 'ok.ts').filter((h) => h.id === 'W4').length, 0);
});

test('V2: checkUrlReferrerPolicy enforces host guardrails and inspects Referrer-Policy header', async () => {
  assert.equal(isHostAllowed('localhost', {}).allowed, true);
  assert.equal(isHostAllowed('127.0.0.1', {}).allowed, true);
  assert.equal(isHostAllowed('example.com', {}).allowed, false);
  assert.equal(isHostAllowed('staging.example.com', { ALLOWED_HOSTS: 'staging.example.com' }).allowed, true);
  assert.equal(isHostAllowed('staging.example.com', {
    ALLOWED_HOSTS: 'staging.example.com',
    DENY_HOSTS: 'staging.example.com',
  }).allowed, false);

  const server = http.createServer((req, res) => {
    if (req.url === '/missing') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<html><body>missing</body></html>');
    } else if (req.url === '/origin-only') {
      res.writeHead(200, { 'Content-Type': 'text/html', 'Referrer-Policy': 'origin' });
      res.end('<html><body>origin</body></html>');
    } else {
      res.writeHead(200, { 'Content-Type': 'text/html', 'Referrer-Policy': 'strict-origin-when-cross-origin' });
      res.end('<html><body>ok</body></html>');
    }
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const miss = await checkUrlReferrerPolicy(`http://127.0.0.1:${port}/missing`);
    assert.equal(miss.findings.length, 1);
    assert.equal(miss.findings[0].severity, 'error');

    const orig = await checkUrlReferrerPolicy(`http://127.0.0.1:${port}/origin-only`);
    assert.equal(orig.findings.length, 1);
    assert.equal(orig.findings[0].severity, 'warn');

    const ok = await checkUrlReferrerPolicy(`http://127.0.0.1:${port}/ok`);
    assert.equal(ok.findings.length, 0);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('CLI scans temp project with --built and returns non-zero on error', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ios-pitfalls-'));
  try {
    fs.mkdirSync(path.join(tmp, 'src'));
    fs.mkdirSync(path.join(tmp, 'dist'));
    fs.writeFileSync(path.join(tmp, 'src', 'ok.ts'), `const d = new Date('2026-03-15T12:00:00Z');\n`);
    fs.writeFileSync(path.join(tmp, 'dist', 'bundle.css'), `@media (width >= 768px){.x{display:block}}`);

    const collected = collectFiles(path.join(tmp, 'dist'), { built: true });
    assert.equal(collected.files.length, 1);

    const legacyOut = [];
    const codeLegacy = await runCli(
      [path.join(tmp, 'src'), '--built', path.join(tmp, 'dist'), '--min-safari', '16.3', '--json'],
      process.env,
      { log: (s) => legacyOut.push(s) },
    );
    assert.equal(codeLegacy, 1);
    assert.equal(JSON.parse(legacyOut.join('\n')).counts.error, 1);

    const modernOut = [];
    const codeModern = await runCli(
      [path.join(tmp, 'src'), '--built', path.join(tmp, 'dist'), '--min-safari', '16.4', '--json'],
      process.env,
      { log: (s) => modernOut.push(s) },
    );
    assert.equal(codeModern, 0);
    assert.equal(JSON.parse(modernOut.join('\n')).counts.error, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
