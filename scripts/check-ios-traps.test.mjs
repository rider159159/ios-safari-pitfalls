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
  parseIosMajorMinor,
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

test('V3: parseIosMajorMinor excludes Android WebView and macOS Safari, parses iOS 26+ Safari and iOS Chrome', () => {
  const androidWebView = 'Mozilla/5.0 (Linux; Android 14; Pixel 8; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0.0.0 Mobile Safari/537.36';
  assert.equal(parseIosMajorMinor(androidWebView), null);

  const macSafari = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15';
  assert.equal(parseIosMajorMinor(macSafari, false), null);
  assert.equal(parseIosMajorMinor(macSafari, true), '26.0'); // iPadOS desktop mode with maxTouchPoints > 1

  const ios26Safari = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.2 Mobile/15E148 Safari/604.1';
  assert.equal(parseIosMajorMinor(ios26Safari), '26.2');

  const iosChrome = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.0.0 Mobile/15E148 Safari/604.1';
  assert.equal(parseIosMajorMinor(iosChrome), '18.6');
});

test('V1: flags sticky with fixed in markup (any class order) AND standalone CSS, passes relative', () => {
  const badVue = `
    <div class="fixed left-0 top-0 w-full h-full">
      <header class="sticky top-0">Title</header>
    </div>`;
  assert.equal(scanContent(badVue, 'Modal.vue').filter((h) => h.id === 'V1').length, 1);

  const badCss = `.modal { position: fixed; inset: 0; } .modal header { position: sticky; top: 0; }`;
  assert.equal(scanContent(badCss, 'modal.css').filter((h) => h.id === 'V1').length, 1);

  const goodVue = `
    <div class="fixed inset-0 flex flex-col">
      <header class="relative shrink-0">Title</header>
      <main class="overflow-y-auto"></main>
    </div>`;
  assert.equal(scanContent(goodVue, 'Modal.vue').filter((h) => h.id === 'V1').length, 0);
});

test('V3: static check flags OS-only iOS UA parser without Version/ fallback', () => {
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

  assert.equal(scanContent(code, 'parser.js', { minSafariVersion: 1604 }).filter((h) => h.id === 'V5').length, 0);

  const safe = `const a = /@(\\w+)/g;`;
  assert.equal(scanContent(safe, 'parser.js', { minSafariVersion: 1600 }).filter((h) => h.id === 'V5').length, 0);
});

test('W1: warns on interactive-widget meta and catches direct OR aliased visualViewport resize without scroll', () => {
  const meta = `<meta name="viewport" content="width=device-width, initial-scale=1, interactive-widget=resizes-content">`;
  assert.equal(scanContent(meta, 'index.html').filter((h) => h.id === 'W1' && h.severity === 'warn').length, 1);

  const aliasedVv = `const vv = window.visualViewport; vv.addEventListener('resize', f);`;
  assert.equal(scanContent(aliasedVv, 'sheet.ts').filter((h) => h.id === 'W1').length, 1);

  const goodVv = `
    const vv = window.visualViewport;
    vv?.addEventListener('resize', update);
    vv?.addEventListener('scroll', update);
  `;
  assert.equal(scanContent(goodVv, 'sheet.ts').filter((h) => h.id === 'W1').length, 0);
});

test('W2: flags iPhone/iPad UA checks in any order or .includes without maxTouchPoints', () => {
  const cases = [
    `const a = /iphone|ipad/i.test(ua);`,
    `const b = ua.includes('iPhone') || ua.includes('iPad');`,
    `const c = /iPad|iPod|iPhone/.test(ua);`,
    `const d = /(iPhone|iPod|iPad)/.test(ua);`,
  ];
  for (const snippet of cases) {
    assert.equal(scanContent(snippet, 'device.ts').filter((h) => h.id === 'W2').length, 1, snippet);
  }

  const good = `const isIos = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);`;
  assert.equal(scanContent(good, 'device.ts').filter((h) => h.id === 'W2').length, 0);
});

test('W3: flags unpadded new Date("2026-3-5") as error (< 26.0), does NOT error on WebKit 17.4+ valid space/offset strings', () => {
  const unpadded = `const d = new Date('2026-3-5');`;
  assert.equal(scanContent(unpadded, 'date.ts', { minSafariVersion: 1804 }).filter((h) => h.id === 'W3' && h.severity === 'error').length, 1);
  assert.equal(scanContent(unpadded, 'date.ts', { minSafariVersion: 2600 }).filter((h) => h.id === 'W3').length, 0);

  const spaceAndOffset = `
    const d1 = new Date('2026-03-15 12:00:00');
    const d2 = Date.parse('2026-03-15T12:00:00+0800');
  `;
  // Valid in WebKit 17.4–27.2: 0 findings at 17.4+, warn only at < 17.4
  assert.equal(scanContent(spaceAndOffset, 'date.ts', { minSafariVersion: 1704 }).filter((h) => h.id === 'W3').length, 0);
  assert.equal(scanContent(spaceAndOffset, 'date.ts', { minSafariVersion: 1604 }).filter((h) => h.id === 'W3' && h.severity === 'warn').length, 2);
});

test('W4: flags noopener handle bug, method shorthand async, and .then(); skips nested event handlers after await', () => {
  const brokenNoopener = `const popup = window.open('', '_blank', 'noopener');`;
  assert.equal(scanContent(brokenNoopener, 'open.ts').filter((h) => h.id === 'W4' && h.severity === 'error').length, 1);

  const methodAndThen = `
    btn.onclick = () => fetchUrl().then(u => window.open(u));
    export default { methods: { async copy() { const u = await fetchUrl(); await navigator.clipboard.writeText(u); } } };
  `;
  assert.equal(scanContent(methodAndThen, 'share.ts').filter((h) => h.id === 'W4').length, 2);

  // Nested click handler assigned after await runs synchronously on click — must NOT false-positive!
  const okNestedHandler = `
    async function load() {
      const a = await api();
      btn.onclick = () => window.open(a.url);
    }
  `;
  assert.equal(scanContent(okNestedHandler, 'ok.ts').filter((h) => h.id === 'W4').length, 0);

  // Safe sync pre-open without 'noopener' + opener=null
  const safeSync = `
    btn.addEventListener('click', async () => {
      const popup = window.open('', '_blank');
      if (popup) popup.opener = null;
      const url = await fetchUrl();
      if (popup) popup.location.href = url;
    });
    copyBtn.addEventListener('click', () => {
      navigator.clipboard.write([new ClipboardItem({ 'text/plain': fetchBlob() })]);
    });
  `;
  assert.equal(scanContent(safeSync, 'safe.ts').filter((h) => h.id === 'W4').length, 0);
});

test('W6: flags document.cookie max-age > 7 days, computed max-age, and expires', () => {
  const bad = `
    document.cookie = 'pref=1; max-age=31536000; path=/';
    document.cookie = \`pref=1; max-age=\${60*60*24*365}; path=/\`;
    document.cookie = 'pref=1; expires=' + new Date(Date.now()+365*864e5).toUTCString();
  `;
  assert.equal(scanContent(bad, 'cookie.ts').filter((h) => h.id === 'W6').length, 3);

  const good = `document.cookie = 'pref=1; max-age=86400; path=/';`;
  assert.equal(scanContent(good, 'cookie.ts').filter((h) => h.id === 'W6').length, 0);
});

test('M1–M5: avoids table-layout: fixed and file-level innerWidth masking; detects bare 1fr, overflow-x: hidden, stroke & unload', () => {
  // M1 must NOT fire on table-layout: fixed
  const m1Fp = `table { table-layout: fixed; }\n.page { min-height: 100vh; }`;
  assert.equal(scanContent(m1Fp, 'table.css').filter((h) => h.id === 'M1').length, 0);

  const m1Bad = `<div class="fixed inset-0 h-screen"></div>`;
  assert.equal(scanContent(m1Bad, 'Popup.vue').filter((h) => h.id === 'M1').length, 1);

  // M2 must NOT be masked by unrelated innerWidth outside the inline callback
  const m2Mask = `const w0 = window.innerWidth;\nwindow.addEventListener('resize', () => collapseText());`;
  assert.equal(scanContent(m2Mask, 'text.ts').filter((h) => h.id === 'M2').length, 1);

  const m2Good = `window.addEventListener('resize', () => { if (window.innerWidth !== prev) collapseText(); });`;
  assert.equal(scanContent(m2Good, 'text.ts').filter((h) => h.id === 'M2').length, 0);

  // M3
  const m3Bad = `.page { overflow-x: hidden; } .bar { position: sticky; top: 0; }`;
  assert.equal(scanContent(m3Bad, 'page.css').filter((h) => h.id === 'M3' && h.severity === 'warn').length, 1);
  const m3Good = `.page { overflow-x: clip; } .bar { position: sticky; top: 0; }`;
  assert.equal(scanContent(m3Good, 'page.css').filter((h) => h.id === 'M3').length, 0);

  // M4 (Grid 1fr)
  const m4BadCss = `.tabs { display: grid; grid-template-columns: 1fr 1fr; }`;
  assert.equal(scanContent(m4BadCss, 'tabs.css').filter((h) => h.id === 'M4').length, 1);
  const m4BadTw = `<div class="grid grid-cols-[1fr_auto]"></div>`;
  assert.equal(scanContent(m4BadTw, 'Tabs.vue').filter((h) => h.id === 'M4').length, 1);
  const m4Good = `.tabs { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); }`;
  assert.equal(scanContent(m4Good, 'tabs.css').filter((h) => h.id === 'M4').length, 0);

  // M5 + inline ignore
  assert.equal(scanContent(`.outline { -webkit-text-stroke: 2px #000; }`, 't.css').filter((h) => h.id === 'M5').length, 1);
  assert.equal(scanContent(`window.addEventListener('unload', cleanup);`, 'l.ts').filter((h) => h.id === 'M5').length, 1);
  assert.equal(scanContent(`// ios-safari-pitfalls-ignore\nconst d = new Date('2026-3-5');`, 'ok.ts').filter((h) => h.id === 'W3').length, 0);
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

test('CLI skips dot-dirs (.claude), flags [INCOMPLETE] when files are skipped (never [OK]), and handles --built', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ios-pitfalls-'));
  try {
    fs.mkdirSync(path.join(tmp, '.claude'));
    fs.mkdirSync(path.join(tmp, 'src'));
    fs.mkdirSync(path.join(tmp, 'dist'));
    // Put a broken file inside .claude — must be ignored during source scan
    fs.writeFileSync(path.join(tmp, '.claude', 'ignored.ts'), `const d = new Date('2026-3-5');\n`);
    fs.writeFileSync(path.join(tmp, 'src', 'ok.ts'), `const d = new Date('2026-03-15T12:00:00Z');\n`);
    fs.writeFileSync(path.join(tmp, 'dist', 'bundle.css'), `@media (width >= 768px){.x{display:block}}`);

    const collectedSrc = collectFiles(tmp, { built: false });
    assert.equal(collectedSrc.files.length, 1);

    const legacyOut = [];
    const codeLegacy = await runCli(
      [tmp, '--built', path.join(tmp, 'dist'), '--min-safari', '16.3', '--json'],
      process.env,
      { log: (s) => legacyOut.push(s) },
    );
    assert.equal(codeLegacy, 1);
    const parsedLegacy = JSON.parse(legacyOut.join('\n'));
    assert.equal(parsedLegacy.counts.error, 1);
    assert.equal(parsedLegacy.incomplete, false);

    // Oversized file triggers [INCOMPLETE] and must NEVER print [OK]
    fs.writeFileSync(path.join(tmp, 'src', 'big.ts'), 'x'.repeat(200));
    const incompleteText = [];
    await runCli(
      [path.join(tmp, 'src'), '--max-bytes', '100'],
      process.env,
      { log: (s) => incompleteText.push(s) },
    );
    const outStr = incompleteText.join('\n');
    assert.match(outStr, /\[INCOMPLETE\]/);
    assert.doesNotMatch(outStr, /\[OK\]/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
