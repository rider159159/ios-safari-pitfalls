import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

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

test('maskComments does not swallow code after accept="image/*" in HTML/Vue templates', () => {
  const vue = `
    <template>
      <input type="file" accept="image/*" />
    </template>
    <script setup lang="ts">
    /* real comment */
    const d = new Date('2026-3-5');
    </script>`;
  assert.equal(scanContent(vue, 'Upload.vue', { minSafariVersion: 1805 }).filter((h) => h.id === 'W3').length, 1);
});

test('V3: parseIosMajorMinor excludes Android WebView and macOS Safari, parses iOS 26+ Safari and iOS Chrome', () => {
  const androidWebView = 'Mozilla/5.0 (Linux; Android 14; Pixel 8; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0.0.0 Mobile Safari/537.36';
  assert.equal(parseIosMajorMinor(androidWebView), null);

  const macSafari = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15';
  assert.equal(parseIosMajorMinor(macSafari, false), null);
  assert.equal(parseIosMajorMinor(macSafari, true), '26.0');

  const ios26Safari = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.2 Mobile/15E148 Safari/604.1';
  assert.equal(parseIosMajorMinor(ios26Safari), '26.2');

  const iosChrome = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.0.0 Mobile/15E148 Safari/604.1';
  assert.equal(parseIosMajorMinor(iosChrome), '18.6');
});

test('V1: flags sticky after fixed in markup/CSS, avoids false positives on sticky-before-fixed & @media override', () => {
  const badVue = `
    <div class="fixed left-0 top-0 w-full h-full">
      <header class="sticky top-0">Title</header>
    </div>`;
  assert.equal(scanContent(badVue, 'Modal.vue').filter((h) => h.id === 'V1').length, 1);

  const badCss = `.modal { position: fixed; inset: 0; } .modal header { position: sticky; top: 0; }`;
  assert.equal(scanContent(badCss, 'modal.css').filter((h) => h.id === 'V1').length, 1);

  // Sticky page header followed by fixed dropdown inside it -> NOT sticky inside fixed!
  const headerThenFixedDropdown = `
    <header class="sticky top-0">
      <div class="fixed top-12">Dropdown</div>
    </header>`;
  assert.equal(scanContent(headerThenFixedDropdown, 'Header.vue').filter((h) => h.id === 'V1').length, 0);

  // Responsive fixed -> sticky switch on same element via nested @media -> NOT sticky inside fixed!
  const mediaSwitch = `
    .box {
      position: fixed;
      @media (min-width: 992px) {
        position: sticky;
      }
    }`;
  assert.equal(scanContent(mediaSwitch, 'bg.scss').filter((h) => h.id === 'V1').length, 0);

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

test('W3: flags unpadded new Date("2026-3-5") in source AND built JS bundles (< 26.4), recommends numeric constructor', () => {
  const unpadded = `const d = new Date('2026-3-5');`;
  const srcHits = scanContent(unpadded, 'date.ts', { minSafariVersion: 1805 });
  assert.equal(srcHits.filter((h) => h.id === 'W3' && h.severity === 'error').length, 1);
  assert.match(srcHits[0].fix, /new Date\(year, monthIndex, day\)/);

  const builtHits = scanContent(`function x(){return new Date("2026-3-5")}`, 'dist/app.js', { minSafariVersion: 1805, built: true });
  assert.equal(builtHits.filter((h) => h.id === 'W3' && h.severity === 'error' && h.built).length, 1);

  assert.equal(scanContent(unpadded, 'date.ts', { minSafariVersion: 2604 }).filter((h) => h.id === 'W3').length, 0);
  assert.equal(scanContent(unpadded, 'date.ts', { minSafariVersion: 2600 }).filter((h) => h.id === 'W3').length, 1);
});

test('W4: flags noopener & noreferrer handle bugs, async()=>{, multiline params, TS return types, shorthand & .then(); skips nested handlers', () => {
  assert.equal(scanContent(`const w = window.open('', '_blank', 'noopener');`, 'a.ts').filter((h) => h.id === 'W4' && h.severity === 'error').length, 1);
  assert.equal(scanContent(`const w = window.open('', '_blank', 'noreferrer');`, 'a.ts').filter((h) => h.id === 'W4' && h.severity === 'error').length, 1);

  const variants = [
    `const f = async()=>{ const u = await fetchUrl(); window.open(u); };`,
    `const g = async (\n  id: string,\n  opt: boolean,\n): Promise<void> => {\n  const u = await fetchUrl(id);\n  await navigator.clipboard.writeText(u);\n};`,
    `export default { methods: { async copy(): Promise<void> { const u = await fetchUrl(); await navigator.clipboard.writeText(u); } } };`,
    `btn.onclick = () => fetchUrl().then(u => window.open(u));`,
  ];
  for (const v of variants) {
    assert.equal(scanContent(v, 'share.ts').filter((h) => h.id === 'W4').length, 1, v);
  }

  const okNestedHandler = `
    async function load() {
      const a = await api();
      btn.onclick = () => window.open(a.url);
    }
  `;
  assert.equal(scanContent(okNestedHandler, 'ok.ts').filter((h) => h.id === 'W4').length, 0);

  const safeSync = `
    btn.addEventListener('click', async () => {
      const popup = window.open('', '_blank');
      if (popup) popup.opener = null;
      const url = await fetchUrl();
      if (popup) popup.location.href = url;
    });
  `;
  assert.equal(scanContent(safeSync, 'safe.ts').filter((h) => h.id === 'W4').length, 0);
});

test('W6: ignores cookie deletion (1970 / max-age=0); flags long max-age, dynamic expires, and cookie-builder helper', () => {
  const deletions = `
    document.cookie = \`\${key}=; expires=Thu, 01 Jan 1970 00:00:00 UTC; path=/;\`;
    document.cookie = 'a=; max-age=0; path=/';
  `;
  assert.equal(scanContent(deletions, 'del.ts').filter((h) => h.id === 'W6').length, 0);

  const helperSetCookie = `
    export const setCookie = (k: string, v: string) => {
      let cookieString = \`\${k}=\${v}; path=/; \`;
      cookieString += \`expires=\${expirationDate.toUTCString()}; \`;
      document.cookie = cookieString;
    };
  `;
  assert.equal(scanContent(helperSetCookie, 'cookie.ts').filter((h) => h.id === 'W6').length, 1);

  const inlineLong = `
    document.cookie = 'pref=1; max-age=31536000; path=/';
    document.cookie = \`pref=1; max-age=\${60*60*24*365}; path=/\`;
  `;
  assert.equal(scanContent(inlineLong, 'cookie.ts').filter((h) => h.id === 'W6').length, 2);
});

test('M1–M5: catches @apply fixed h-screen & bound :class, avoids table-layout: fixed, catches innerWidth masking, 1fr & overflow-x', () => {
  const m1Fp = `table { table-layout: fixed; }\n.page { min-height: 100vh; }`;
  assert.equal(scanContent(m1Fp, 'table.css').filter((h) => h.id === 'M1').length, 0);

  const m1Apply = `<style scoped lang="scss">.sidebar { @apply invisible fixed top-0 right-0 h-screen w-full; }</style>`;
  assert.equal(scanContent(m1Apply, 'SlideDrawer.vue').filter((h) => h.id === 'M1').length, 1);

  const m1Bound = `<div :class="['fixed', 'h-screen']"></div>`;
  assert.equal(scanContent(m1Bound, 'Drawer.vue').filter((h) => h.id === 'M1').length, 1);

  const m2Mask = `const w0 = window.innerWidth;\nwindow.addEventListener('resize', () => collapseText());`;
  assert.equal(scanContent(m2Mask, 'text.ts').filter((h) => h.id === 'M2').length, 1);

  const m3Bad = `.page { overflow-x: hidden; } .bar { position: sticky; top: 0; }`;
  assert.equal(scanContent(m3Bad, 'page.css').filter((h) => h.id === 'M3').length, 1);

  const m4Bad = `<div class="grid grid-cols-[1fr_auto]"></div>`;
  assert.equal(scanContent(m4Bad, 'Tabs.vue').filter((h) => h.id === 'M4').length, 1);

  assert.equal(scanContent(`.outline { -webkit-text-stroke: 2px #000; }`, 't.css').filter((h) => h.id === 'M5').length, 1);
  assert.equal(scanContent(`// ios-safari-pitfalls-ignore\nconst d = new Date('2026-3-5');`, 'ok.ts').filter((h) => h.id === 'W3').length, 0);
});

test('V2: checkUrlReferrerPolicy enforces host guardrails and inspects Referrer-Policy header', async () => {
  assert.equal(isHostAllowed('localhost', {}).allowed, true);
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

    const ok = await checkUrlReferrerPolicy(`http://127.0.0.1:${port}/ok`);
    assert.equal(ok.findings.length, 0);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('CLI skips dot-dirs (.claude), scans --built for W3, and exits non-zero on [INCOMPLETE] scans', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ios-pitfalls-'));
  try {
    fs.mkdirSync(path.join(tmp, '.claude'));
    fs.mkdirSync(path.join(tmp, 'src'));
    fs.mkdirSync(path.join(tmp, 'dist'));
    fs.writeFileSync(path.join(tmp, '.claude', 'ignored.ts'), `const d = new Date('2026-3-5');\n`);
    fs.writeFileSync(path.join(tmp, 'src', 'ok.ts'), `const d = new Date(2026, 2, 5);\n`);
    fs.writeFileSync(path.join(tmp, 'dist', 'bundle.js'), `const x=new Date("2026-3-5");`);

    assert.equal(collectFiles(tmp, { built: false }).files.length, 1);

    // --built catches W3 unpadded date
    const builtOut = [];
    const builtCode = await runCli(
      [path.join(tmp, 'src'), '--built', path.join(tmp, 'dist'), '--min-safari', '18.5', '--json'],
      process.env,
      { log: (s) => builtOut.push(s) },
    );
    assert.equal(builtCode, 1);
    const parsedBuilt = JSON.parse(builtOut.join('\n'));
    assert.equal(parsedBuilt.findings.filter((f) => f.id === 'W3' && f.built).length, 1);

    // Oversized file triggers [INCOMPLETE], never prints [OK], and exits 1 (unless --fail-on never)
    fs.writeFileSync(path.join(tmp, 'src', 'big.ts'), 'x'.repeat(200));
    const incompleteText = [];
    const incompleteCode = await runCli(
      [path.join(tmp, 'src'), '--max-bytes', '100'],
      process.env,
      { log: (s) => incompleteText.push(s) },
    );
    assert.equal(incompleteCode, 1);
    const outStr = incompleteText.join('\n');
    assert.match(outStr, /\[INCOMPLETE\]/);
    assert.doesNotMatch(outStr, /\[OK\]/);

    const neverCode = await runCli(
      [path.join(tmp, 'src'), '--max-bytes', '100', '--fail-on', 'never'],
      process.env,
      { log: () => {} },
    );
    assert.equal(neverCode, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// [name, expected hits (0 = correct code that must stay quiet), source, file name, rule, options]
const CASES = [
  ['first await IS the clipboard call (correct code)',0,`const f = async () => { await navigator.clipboard.writeText('x'); };`,'a.ts','W4'],
  ['try/catch correct clipboard',0,`async function copy(t) {\n  try {\n    await navigator.clipboard.writeText(t);\n    toast('ok');\n  } catch {}\n}`,'a.ts','W4'],
  ['multiline nested handler (correct code)',0,`const load = async () => {\n const a = await api();\n btn.addEventListener('click', () => {\n  window.open(a.url);\n });\n};`,'a.ts','W4'],
  ['object callback prop (correct code)',0,`const load = async () => {\n const a = await api();\n dialog({ confirm: () => window.open(a.url) });\n};`,'a.ts','W4'],
  ['setTimeout after await (real trap)',1,`const load = async () => {\n const a = await api();\n setTimeout(() => {\n  window.open(a.url);\n }, 0);\n};`,'a.ts','W4'],
  ['destructured param',1,`async function open({ url }) { const u = await f(url); window.open(u); }`,'a.js','W4'],
  ['callback-type param',1,`const go = async (cb: () => void): Promise<void> => { await cb(); window.open(u); };`,'a.ts','W4'],
  ['object return type',1,`const go = async (): Promise<{ id: number }> => { await f(); window.open(u); };`,'a.ts','W4'],
  ['generic',1,`const go = async <T>(x: T): Promise<void> => { await f(); window.open(u); };`,'a.ts','W4'],
  ['open(await x)',1,`const go = async () => { window.open(await getUrl()); };`,'a.ts','W4'],
  ['expression arrow',1,`btn.onclick = async () => window.open(await getUrl());`,'a.ts','W4'],
  ['brace in string',1,`const go = async () => { const s = '}'; await f(s); window.open(u); };`,'a.ts','W4'],
  ['reassign noopener',1,`let popup;\npopup = window.open('', '_blank', 'noopener');`,'a.ts','W4'],
  ['this.popup noopener',1,`this.popup = window.open('', '_blank', 'noopener');`,'a.ts','W4'],
  ['fire-and-forget noopener (correct)',0,`window.open(url, '_blank', 'noopener');`,'a.ts','W4'],
  ['url regex hides rest of line',1,`const r = /https?:\\/\\//; const d = new Date('2026-3-5');`,'a.ts','W3'],
  ['backtick regex then commented code',0,"const r = /`/;\n// const d = new Date('2026-3-5');",'a.ts','W3'],
  ['template date',1,'const d = new Date(`${y}-${m}-${d0}`);','a.ts','W3'],
  ['padded template date (correct)',0,"const d = new Date(`${y}-${String(m).padStart(2,'0')}-${String(dd).padStart(2,'0')}T00:00:00`);",'a.ts','W3'],
  ['vue spec block prose',0,`<template><p/></template>\n<spec lang="md">\n- never write new Date('2026-3-5')\n</spec>\n`,'A.vue','W3'],
  ['min return/regex',1,`function a(x){return/(?<=a)b/.test(x)}`,'b.js','V5',{minSafariVersion:1603,built:true}],
  ['min arrow regex',1,`const a=x=>/(?<=a)b/.test(x)`,'b.js','V5',{minSafariVersion:1603,built:true}],
  ['named group is fine',0,`const a=/(?<year>\\d+)/`,'b.js','V5',{minSafariVersion:1603,built:true}],
  ['RegExp() no new',1,`const a=RegExp("(?<=a)b")`,'b.js','V5',{minSafariVersion:1603,built:true}],
  ['single slash string then ua regex',1,`const p = '/x'; const ios = /iPad|iPhone/.test(ua);`,'a.ts','W2'],
  ['lowercase includes',1,`const i = ua.toLowerCase().includes('iphone') || ua.includes('ipad');`,'a.ts','W2'],
  ['table-fixed + min-h-screen (correct)',0,`<div class="min-h-screen"><table class="table-fixed"></table></div>`,'A.vue','M1'],
  ['variant with >',1,`<div class="fixed h-screen [&>p]:mt-2"></div>`,'A.vue','M1'],
  ['page min-h-screen + fixed button elsewhere',0,`<div class="min-h-screen"><button class="fixed bottom-0"></button></div>`,'A.vue','M1'],
  ['max-h-screen is not h-screen? (still 100vh) ',1,`<div class="fixed max-h-screen"></div>`,'A.vue','M1'],
  ['cookie delete new Date(0)',0,'document.cookie = `a=; expires=${new Date(0).toUTCString()}; path=/`;','a.ts','W6'],
  ['max-age concat',1,`document.cookie = 'a=1; max-age=' + 60 * 60 * 24 * 365;`,'a.ts','W6'],
  ['vv non-null',1,`window.visualViewport!.addEventListener('resize', f);`,'a.ts','W1'],
  ['sticky sibling after fixed (correct)',0,`<div><div class="fixed top-0"></div><aside class="sticky top-0"></aside></div>`,'A.vue','V1'],
  ['sticky nested in fixed',1,`<div class="fixed inset-0"><img src="x"><header class="sticky top-0"/></div>`,'A.vue','V1'],
  ['css unrelated',0,`.back-to-top{position:fixed;bottom:0}\n.table th{position:sticky;top:0}`,'a.css','V1'],
  ['css descendant',1,`.modal{position:fixed;inset:0}\n.modal header{position:sticky;top:0}`,'a.css','V1'],
  ['css BEM',1,`.modal{position:fixed;inset:0}\n.modal__header{position:sticky;top:0}`,'a.css','V1'],
  ['scss nested',1,`.modal{position:fixed;\n .head{position:sticky}\n}`,'a.scss','V1'],
  ['no-semicolon after await',1,`const go = async () => {\n  const u = await f()\n  window.open(u)\n}`,'a.ts','W4'],
  ['no-semicolon sync before',0,`const f = x => x\nfunction go() {\n  window.open('/a')\n}`,'a.ts','W4'],
  ['sync open then await',0,`async function go() {\n  const p = window.open('', '_blank')\n  if (p) p.opener = null\n  const u = await f()\n  p.location.href = u\n}`,'a.ts','W4'],
  ['if await cond',1,`async function go() { if (await ok()) { window.open('/a'); } }`,'a.ts','W4'],
  ['await && open',1,`async function go() { (await ok()) && window.open('/a'); }`,'a.ts','W4'],
  ['await Promise.all([clip])',0,`async function go() { await Promise.all([navigator.clipboard.writeText('a'), log()]); }`,'a.ts','W4'],
  ['second clip after await',1,`async function go() { await save(); await navigator.clipboard.writeText('a'); }`,'a.ts','W4'],
  ['nested async await does not count',0,`function go() { const h = async () => { await f(); }; h(); window.open('/a'); }`,'a.ts','W4'],
  ['nested async in async',0,`async function go() { const h = async () => { await f(); }; window.open('/a'); }`,'a.ts','W4'],
  ['chained await newline',1,`async function go() {\n  const u = await api\n    .get('/x')\n    .json();\n  window.open(u);\n}`,'a.ts','W4'],
  ['try catch finally',1,`async function go() {\n  try {\n    await f();\n  } finally {\n    window.open('/a');\n  }\n}`,'a.ts','W4'],
  ['class private async',1,`class A { async #go(): Promise<void> { await f(); window.open('/a'); } }`,'a.ts','W4'],
  ['object method default arg call',1,`const o = { async go(a = mk()) { await f(); window.open('/a'); } };`,'a.ts','W4'],
  ['union return type',1,`async function go(a: string): Promise<string | null> { await f(); window.open('/a'); }`,'a.ts','W4'],
  ['switch inside',1,`async function go(k) { await f(); switch (k) { case 1: window.open('/a'); } }`,'a.ts','W4'],
  ['nextTick callback',1,`async function go() { await f(); nextTick(() => { window.open('/a'); }); }`,'a.ts','W4'],
  ['promise then multiline',1,`fetch('/x')\n  .then((r) => r.json())\n  .then((d) => {\n    window.open(d.url);\n  });`,'a.ts','W4'],
  ['then handler registers click',0,`fetch('/x').then((d) => { btn.addEventListener('click', () => { window.open(d.url); }); });`,'a.ts','W4'],
  ['jsx onClick after await',0,`async function Page() { const d = await get(); return <button onClick={() => window.open(d.url)}>Don't</button>; }`,'a.tsx','W4'],
  ['jsx async onClick',1,`function P() { return <p>Don't <button onClick={async () => { await f(); window.open('/a'); }}>x</button></p>; }`,'a.tsx','W4'],
  ['vue script',1,`<template>\n<p>Don't</p>\n</template>\n<script setup lang="ts">\nconst go = async (): Promise<void> => {\n  await f();\n  window.open('/a');\n};\n</script>\n`,'A.vue','W4'],
  ['string mention',0,`const s = "await x; window.open('/a')";`,'a.ts','W4'],
  ['comment mention',0,`async function go() { await f(); /* window.open('/a') */ }`,'a.ts','W4'],
  ['template literal expr',1,"async function go() { const s = `${await f()}`; window.open(s); }",'a.ts','W4'],
  ['noopener real url kept',1,`const w: Window | null = window.open(\n  url,\n  '_blank',\n  'noopener,noreferrer',\n);`,'a.ts','W4'],
  ['noopener in url only',0,`const w = window.open('/docs/noopener', '_blank');`,'a.ts','W4'],
  ['arrow implicit fire-forget',0,`const go = () => window.open(u, '_blank', 'noopener');`,'a.ts','W4'],
  ['comparison not assign',0,`if (w === window.open(u, '_blank', 'noopener')) {}`,'a.ts','W4'],
  ['division not regex',1,`const a = b / c; const d = new Date('2026-3-5'); const e = f / g;`,'a.ts','W3'],
  ['regex with quote',1,`const r = /['"]/; // it's\nconst d = new Date('2026-3-5');`,'a.ts','W3'],
  ['commented date',0,`// new Date('2026-3-5')\n/* new Date('2026-3-5') */`,'a.ts','W3'],
  ['padded helper',0,"const d = new Date(`${y}-${pad(m)}-${pad(d0)}`);",'a.ts','W3'],
  ['scss url keeps rest',1,`.a { background: url(https://x/y.png); position: fixed; height: 100vh; }`,'a.scss','M1'],
  ['scss media switch',0,`.b { position: fixed; @media (min-width: 9px) { position: sticky; } }`,'a.scss','V1'],
  ['scss & nested',1,`.b { position: fixed; &__head { position: sticky; } }`,'a.scss','V1'],
  ['modifier same element',0,`.b { position: fixed; &--pin { position: sticky; } }`,'a.scss','V1'],
  ['vue style + markup',1,`<template>\n<div class="ov"><header class="hd"></header></div>\n</template>\n<style>\n.ov{position:fixed}\n.hd{position:sticky;top:0}\n</style>\n`,'A.vue','V1'],
  ['jsx className',1,`<div className="fixed inset-0"><header className={cx('sticky', a && 'b')} /></div>`,'a.tsx','V1'],
  ['md:sticky in fixed',1,`<div class="fixed"><p class="md:sticky"></p></div>`,'A.vue','V1'],
  ['non-sticky token',0,`<div class="fixed"><p class="non-sticky"></p></div>`,'A.vue','V1'],
  ['br does not nest',0,`<div class="fixed"><br></div><p class="sticky"></p>`,'A.html','V1'],
  ['attr with gt',1,`<div class="fixed" v-if="a > b"><p class="sticky"></p></div>`,'A.vue','V1'],
  ['m3 nested',1,`<div class="overflow-x-hidden"><p class="sticky"></p></div>`,'A.vue','M3'],
  ['m3 sibling',0,`<div class="overflow-x-hidden"></div><p class="sticky"></p>`,'A.vue','M3'],
  ['m1 panel in fixed',1,`<div class="fixed"><div class="h-screen"></div></div>`,'A.vue','M1'],
  ['m1 page height only',0,`<div class="h-screen"></div>`,'A.vue','M1'],
  ['m1 object class',1,`<div :class="{ fixed: open, 'h-screen': open }"></div>`,'A.vue','M1'],
  ['cookie delete maxage 0 tpl',0,"document.cookie = `a=; Max-Age=0; path=/`;",'a.ts','W6'],
  ['suppress',0,`// ios-safari-pitfalls-ignore\nconst d = new Date('2026-3-5');`,'a.ts','W3'],
  ['for await loop body',1,`async function run(stream) { for await (const url of stream) { window.open(url); } }`,'a.ts','W4'],
  ['then generic arrow',1,`fetchUrl().then(async <T>(u: T) => { window.open(String(u)); });`,'a.ts','W4'],
  ['nested generic function',1,`async function run<T extends Map<string, number>>(x: T) { const u = await f(); window.open(u); }`,'a.ts','W4'],
  ['css escaped quote before rules',1,`.icon::before { content: "\\""; } .modal { position: fixed; } .modal .hd { position: sticky; top: 0; }`,'a.css','V1'],
  ['css unrelated hyphenated block',0,`.header { position: fixed; } .header-banner { position: sticky; top: 0; }`,'a.css','V1'],
  ['vue template prose lookbehind',0,`<template><p>Avoid (?<=...) lookbehind in Safari 16.3</p></template>`,'Docs.vue','V5',{ minSafariVersion: 1603 }],
  ['js prose string lookbehind',0,`const tip = 'Avoid (?<=...) lookbehind in Safari 16.3';`,'tip.ts','V5',{ minSafariVersion: 1603 }],
  ['source RegExp() without new',1,`const r = RegExp('(?<=a)b');`,'r.ts','V5',{ minSafariVersion: 1603 }],
  ['vue template url iphone ipad',0,`<template><a href="/compare-iphone-ipad/">Compare</a></template>`,'Nav.vue','W2'],
  ['js url string iphone ipad',0,`const link = 'https://example.com/compare-iphone-ipad/';`,'nav.ts','W2'],
  ['vue template prose iPhone OS',0,`<template><p>CPU iPhone OS 18_6</p></template>`,'Help.vue','V3'],
  ['vue single-line custom block',0,`<docs>new Date("2026-3-5")</docs>\n<template><div /></template>`,'A.vue','W3'],
  ['tsx generic component tag',1,`export const X = () => <Modal<Item> className="fixed"><header className="sticky" /></Modal>;`,'A.tsx','V1'],
];

for (const [name, expected, source, file, rule, options] of CASES) {
  test(`${rule} ${expected === 0 ? 'stays quiet' : 'is reported'}: ${name}`, () => {
    const hits = scanContent(source, file, options).filter((h) => h.id === rule);
    if (expected === 0) assert.deepEqual(hits, []);
    else assert.ok(hits.length >= 1, 'expected at least one finding');
  });
}

test('every "Wrong" example in the catalog is reported and every "Safe" example stays quiet', () => {
  const catalog = fs.readFileSync(fileURLToPath(new URL('../references/pitfall-catalog.md', import.meta.url)), 'utf8');
  const extOf = { html: 'vue', css: 'css', js: 'js', ts: 'ts' };
  const seen = { Wrong: 0, Safe: 0 };
  for (const section of catalog.split(/^### /m).slice(1)) {
    const rule = section.slice(0, 2);
    const blockRe = /\*\*(Wrong|Safe)[^\n]*\n\s*```(\w+)\n([\s\S]*?)```/g;
    for (const [, kind, lang, source] of section.matchAll(blockRe)) {
      const hits = scanContent(source, `example.${extOf[lang]}`, { minSafariVersion: 1603 }).filter((h) => h.id === rule);
      seen[kind] += 1;
      if (kind === 'Wrong') assert.ok(hits.length >= 1, `${rule} Wrong example is not reported:\n${source}`);
      else assert.deepEqual(hits, [], `${rule} Safe example is reported:\n${source}`);
    }
  }
  assert.ok(seen.Wrong >= 5 && seen.Safe >= 8, JSON.stringify(seen));
});

test('V2: origin-when-cross-origin keeps same-origin paths, last known policy wins, and invalid/empty policy is an error', async () => {
  const check = async (policy) => {
    const fetchImpl = async () => ({ status: 200, headers: new Headers({ 'referrer-policy': policy }) });
    const { findings } = await checkUrlReferrerPolicy('http://localhost/', { env: {}, fetchImpl });
    return findings;
  };
  assert.equal((await check('origin-when-cross-origin')).length, 0);
  assert.equal((await check('no-referrer, strict-origin-when-cross-origin')).length, 0);
  assert.equal((await check('strict-origin-when-cross-origin, origin')).length, 1);

  const typoHits = await check('strict-origin-when-cross');
  assert.equal(typoHits.length, 1);
  assert.equal(typoHits[0].severity, 'error');

  const emptyHits = await check('   ');
  assert.equal(emptyHits.length, 1);
  assert.equal(emptyHits[0].severity, 'error');
});

test('V2: a redirect to a host that is not allowed is refused before it is requested', async () => {
  const requested = [];
  const fetchImpl = async (url) => {
    requested.push(url);
    return { status: 302, headers: new Headers({ location: 'https://example.com/' }) };
  };
  await assert.rejects(checkUrlReferrerPolicy('http://localhost/', { env: {}, fetchImpl }), /Refusing non-local host/);
  assert.deepEqual(requested, ['http://localhost/']);
});

test('CLI: an empty target is incomplete, and directories skipped by default are listed', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ios-pitfalls-'));
  try {
    const run = async (args) => {
      const out = [];
      const code = await runCli(args, {}, { log: (s) => out.push(s) });
      return { code, text: out.join('\n') };
    };
    const empty = await run(['--built', tmp]);
    assert.equal(empty.code, 1);
    assert.match(empty.text, /\[INCOMPLETE\] No scannable files/);
    assert.doesNotMatch(empty.text, /\[OK\]/);

    fs.mkdirSync(path.join(tmp, 'build'));
    fs.writeFileSync(path.join(tmp, 'build', 'a.ts'), 'export {};');
    fs.writeFileSync(path.join(tmp, 'ok.ts'), 'export {};');
    const noted = await run([tmp]);
    assert.equal(noted.code, 0);
    assert.match(noted.text, /\[NOTE\] Not scanned by default: .*build/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
