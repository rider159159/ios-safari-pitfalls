# iOS Safari & WebKit Silent Pitfalls (Agent Skill)

**English** | [繁體中文](./README.zh-TW.md) | [简体中文](./README.zh-CN.md) | [日本語](./README.ja.md) | [한국어](./README.ko.md) | [Español](./README.es.md) | [Français](./README.fr.md)

> Write-time guardrails for **standard CSS, JavaScript, build-output, and HTTP patterns that pass Chrome, linters, and desktop emulators yet silently fail or diverge on iOS Safari / WebKit**. Tested with Claude Code and designed for any AI coding tool supporting `SKILL.md`.

---

## Why This Skill Exists

Most mobile/Safari skills are broad design-polish checklists or post-hoc QA encyclopedias. Meanwhile, the costliest iOS bugs in production come from **ordinary, standards-looking code** that humans and AI agents write with full confidence—only for it to fail silently on iPhones and iPads:

1. **Valid syntax, different behavior:** `new Date('2026-3-5')` (fails in WebKit <= 18.5, passes Chrome; and naively zero-padding to `'2026-03-05'` shifts from local midnight to UTC midnight), omitting `Referrer-Policy` on WebKit 26.x, clicking `<button>` without focus transfer on Safari, ITP 7-day/24h caps, or passing `'noopener'`/`'noreferrer'` to `window.open()` when you still need to navigate the handle all pass standard linters.
2. **Build tools silently rewrite safe source CSS:** Even if you write `@media (min-width: 768px)`, PostCSS / Tailwind CSS v4 compiles it to `@media (width >= 768px)`—ignored by Safari <= 16.3. Reading source files misses it completely; you must scan the **built bundle**.
3. **Version-specific regressions evade DOM probes and emulators:** On iOS 26, `sticky` inside `fixed` overlays can stop painting while `getBoundingClientRect()` and `elementFromPoint()` still report normal coordinates; WebKit 26.x process swaps can inherit the prior site's `Referrer-Policy` (WebKit Bug `309645`, fixed in Safari 27); and Safari 26+ freezes the UA OS token (`18_6` / `18_7`).
4. **Clear boundary with compatibility linters:** For newer JS/CSS syntax and missing Web APIs (`Set.union`, RegExp `v`, CSS nesting, `Object.groupBy`, `Promise.withResolvers`, `text-wrap: balance`, `anchor-name`, `requestIdleCallback`), use `eslint-plugin-compat`, `es-check`, and Stylelint compatibility plugins backed by `browserslist`. This skill focuses on what those tools cannot catch: **legal syntax that behaves or renders differently on iOS/WebKit**.
5. **Browser brand is the wrong axis on iOS:** Aside from narrow regional exceptions (such as the EU), iOS Chrome, Edge, Firefox, and in-app WebViews all run **WebKit**—track engine issues by **iOS / WebKit version**, not browser name.

---

## Covered Silent Traps (16 Rules)

| Group | ID | Trap | Scope |
| --- | --- | --- | --- |
| **Version-Pinned** | `V1` | `sticky` inside `fixed` overlay fails to paint (DOM geometry still reports visible) | iOS 26 (normal on 27) |
| | `V2` | Cross-site navigation leaks prior `Referrer-Policy` (WebKit Bug `309645`) | WebKit 26.x (fixed Safari 27) |
| | `V3` | Safari UA freezes OS version (`18_6` / `18_7`); gate on iOS first, then read `Version/` | iOS 26+ Safari |
| | `V4` | Built CSS `@media (width >= ...)` drops breakpoints (note: Tailwind v4 requires 16.4+) | Safari <= 16.3 |
| | `V5` | Regex lookbehind `(?<=...)` / `(?<!...)` crashes bundle at parse time | Safari <= 16.3 |
| **Safari / WebKit** | `W1` | Keyboard shrinks `visualViewport` only (`interactive-widget` unsupported in stable iOS; 27.3 beta) | iOS WebKit |
| | `W2` | iPadOS desktop-mode UA reports `Macintosh` (breaks detection & RUM probes) | iPadOS 13+ |
| | `W3` | Unpadded `new Date('2026-3-5')` returns `Invalid Date` (use `new Date(y, m - 1, d)`, not UTC `'YYYY-MM-DD'`) | WebKit <= 18.5 (fixed 26.0) |
| | `W4` | Async `clipboard` / `window.open()` activation expiry + `window.open(..., 'noopener'\|'noreferrer')` returns `null` | Safari / WebKit |
| | `W5` | Clicking `<button>`, `<a>`, or checkboxes does not move focus (`activeElement` -> `BODY`) | Safari (macOS/iOS) |
| | `W6` | WebKit ITP caps `document.cookie` (7d max / 24h link decoration) & storage (7 days of Safari use) | All WebKit |
| **Cross-Browser / Mobile** | `M1` | `100vh` uses collapsed-bar height + modal `flex` shrink-to-fit & `transform` traps | Mobile (worst on iOS) |
| | `M2` | Scrolling collapses URL bar and fires height-only `window.resize` (guard width-driven logic only) | Mobile |
| | `M3` | `overflow-x: hidden` implicitly sets `overflow-y: auto` and kills `position: sticky` | Chromium & WebKit |
| | `M4` | Grid bare `1fr` expands to intrinsic content width, causing horizontal page scroll | Chromium & WebKit |
| | `M5` | `-webkit-text-stroke` eats strokes without `paint-order`; swipe-back `bfcache` skips `load` | Mobile / iOS |

---

## Structure

```text
ios-safari-pitfalls/
├── SKILL.md                                  # Core write-time guardrails, tooling boundary & blind-spot matrix
├── README.md                                 # English (this file)
├── README.zh-TW.md                           # 繁體中文
├── README.zh-CN.md                           # 简体中文
├── README.ja.md                              # 日本語
├── README.ko.md                              # 한국어
├── README.es.md                              # Español
├── README.fr.md                              # Français
├── LICENSE                                   # MIT License
├── references/
│   ├── pitfall-catalog.md                    # Deep-dive catalog (affected/fixed versions, verification, code)
│   └── verification-blind-spots.md           # Tool blind-spot matrix, unbiased RUM sampling & device fleet
├── repro/
│   ├── index.html                            # Interactive repro hub + live iOS-gated UA & viewport probe
│   ├── v1-fixed-sticky-ios26.html            # V1: sticky inside fixed + DOM geometry lie detector
│   ├── m4-grid-1fr-overflow.html             # M4: grid 1fr vs minmax(0, 1fr) live overflow meter
│   ├── m1-100vh-modal-and-flex-shrink.html   # M1: 100vh clipping & flex shrink-to-fit trap
│   └── w3-w4-w5-js-traps.html                # W3/W4/W5: Date('2026-3-5'), clipboard/window.open & button focus
└── scripts/
    ├── check-ios-traps.mjs                   # Zero-dependency Node.js 18+ source + built-bundle + header scanner
    └── check-ios-traps.test.mjs              # Built-in node:test regression suite
```

---

## Installation & Quick Start

### 1. Copy the skill into your agent's skills directory

- **Claude Code (project-level):** `.claude/skills/ios-safari-pitfalls/`
- **Claude Code (user-level):** `~/.claude/skills/ios-safari-pitfalls/`
- **Other `SKILL.md`-compatible tools:** place in your tool's configured skills directory.

> If your repository already has a project-specific iOS/WebKit skill, project rules take precedence—this skill fills gaps without overriding local conventions.

### 2. Run the zero-dependency guardrail scanner

Run the script from its installed skill directory so it works from any target project:

```bash
SKILL_DIR="$HOME/.claude/skills/ios-safari-pitfalls"

# Scan source code (default min Safari 16.4; use 16.3 or lower to enforce V4/V5)
node "$SKILL_DIR/scripts/check-ios-traps.mjs" ./src --min-safari 16.3

# Scan source AND emitted production CSS/JS bundles (--built)
node "$SKILL_DIR/scripts/check-ios-traps.mjs" ./src --built ./dist --min-safari 16.3

# Verify explicit Referrer-Policy header on localhost (or explicitly ALLOWED_HOSTS)
node "$SKILL_DIR/scripts/check-ios-traps.mjs" ./src --check-url http://localhost:3000/

# Run built-in regression test suite
node --test "$SKILL_DIR/scripts/check-ios-traps.test.mjs"
```

Example output:

```text
iOS Safari Silent Pitfalls scan | min-safari=16.3 | files=12 | urls=1
  [URL] http://localhost:3000/ -> HTTP 200 | Referrer-Policy: (missing)
  [ERROR] (V4/built) dist/app.css:1
    CSS Media Queries Level 4 range syntax (@media (width >= ...)) is ignored completely by Safari <= 16.3.
    Fix: Confirm Safari 16.4+ baseline (--min-safari 16.4; required by Tailwind CSS v4 across multiple features) or downgrade CSS syntax if targeting <= 16.3.
  [ERROR] (W3) src/utils/date.ts:14
    Unpadded date string "2026-3-5" parses as local midnight in Chrome/V8 but returns Invalid Date in WebKit <= 18.5 (verified 17.0–18.5; fixed in WebKit 26.0).
    Fix: Use numeric new Date(year, monthIndex, day) (preserves local midnight) or explicit local timestamp "YYYY-MM-DDT00:00:00". Do NOT zero-pad to date-only "YYYY-MM-DD", which shifts to UTC midnight.
  [ERROR] (V2) http://localhost:3000/
    HTTP response is missing explicit Referrer-Policy header; WebKit 26.x can inherit a stricter policy from the previous cross-site page (WebKit Bug 309645; fixed in Safari 27).
    Fix: Send "Referrer-Policy: strict-origin-when-cross-origin" on HTML document responses and pass referrerPolicy explicitly on same-origin fetch().
Summary: 3 error(s), 0 warning(s)
```

*(Dot-directories such as `.claude` are skipped automatically during source scans; `--built` scans `V4`, `V5`, and `W3`; if any files are skipped due to `--max-files`, `--max-bytes`, or read errors, the scanner prints `[INCOMPLETE]` and exits non-zero unless `--fail-on never`.)*

### 3. Open the Minimal Repro Lab on a real iPhone

```bash
python3 -m http.server 8080 -d "$HOME/.claude/skills/ios-safari-pitfalls/repro"
# Open http://<your-lan-ip>:8080/ on iPhone Safari / Chrome
# Note: Clipboard tests in w3-w4-w5-js-traps.html require HTTPS (or localhost)
```

---

## License

[MIT](./LICENSE)
