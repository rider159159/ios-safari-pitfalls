# iOS Safari & WebKit Silent Pitfalls (Agent Skill)

**English** | [繁體中文](./README.zh-TW.md) | [简体中文](./README.zh-CN.md) | [日本語](./README.ja.md) | [한국어](./README.ko.md) | [Español](./README.es.md) | [Français](./README.fr.md)

> Write-time guardrails for **standard CSS, JavaScript, build-output, and HTTP patterns that pass Chrome, linters, and desktop emulators yet silently break or throw on iOS Safari / WebKit**. Tested with Claude Code and designed for any AI coding tool supporting `SKILL.md`.

---

## Why This Skill Exists

Most mobile/Safari skills are broad design-polish checklists or post-hoc QA encyclopedias. Meanwhile, the costliest iOS bugs in production come from **ordinary, standards-looking code** that humans and AI agents write with full confidence—only for it to fail silently on iPhones and iPads:

1. **Chrome, linters, and desktop emulators stay green:** `new Date('2026-03-15 12:00:00')`, `await` before `navigator.clipboard.writeText()`, bare `grid-template-columns: 1fr`, `overflow-x: hidden` above `position: sticky`, or omitting `Referrer-Policy` all pass Chrome and standard lint checks.
2. **Build tools silently rewrite safe source CSS:** Even if you write `@media (min-width: 768px)`, Tailwind CSS v4 / PostCSS compiles it to `@media (width >= 768px)`—silently disabling every breakpoint on Safari <= 16.3. Reading source files misses it completely; you must scan the **built bundle**.
3. **Version-specific regressions evade DOM probes and emulators:** On iOS 26, `sticky` inside `fixed` overlays can stop painting while `getBoundingClientRect()` and `elementFromPoint()` still report normal coordinates; WebKit 26.x process swaps can inherit the prior site's `Referrer-Policy` (WebKit Bug `309645`); and Safari 26+ freezes the UA OS token (`18_6` / `18_7`).
4. **Browser brand is the wrong axis on iOS:** Aside from narrow regional exceptions (such as the EU), iOS Chrome, Edge, Firefox, and in-app WebViews all run **WebKit**—track issues by **iOS / WebKit version**, not browser name.

This skill packages **16 production-verified silent traps (strictly separated into version-pinned, all-WebKit, and cross-mobile)**, a **verification blind-spot matrix**, **interactive minimal HTML repro pages**, and a **zero-dependency Node.js 18+ guardrail scanner** with a `node:test` regression suite.

---

## Covered Silent Traps (16 Rules)

| Group | ID | Trap | Scope |
| --- | --- | --- | --- |
| **Version-Pinned** | `V1` | `sticky` inside `fixed` overlay fails to paint (DOM geometry still reports visible) | iOS 26 (fixed in 27) |
| | `V2` | Cross-site navigation leaks prior `Referrer-Policy` (WebKit Bug `309645`) | WebKit 26.x |
| | `V3` | Safari UA freezes OS version (`18_6` / `18_7`); must read `Version/` first | iOS 26+ Safari |
| | `V4` | Built CSS `@media (width >= ...)` drops all breakpoints | Safari <= 16.3 |
| | `V5` | Regex lookbehind `(?<=...)` / `(?<!...)` crashes bundle at parse time | Safari <= 16.3 |
| **All-WebKit** | `W1` | Grid `1fr` expands to content width, causing page horizontal scroll | WebKit |
| | `W2` | Keyboard shrinks `visualViewport` only (`interactive-widget` unsupported on stable iOS) | iOS WebKit |
| | `W3` | iPadOS desktop-mode UA reports `Macintosh` (breaks detection & RUM probes) | iPadOS 13+ |
| | `W4` | `new Date()` rejects space-separated timestamps & non-colon offsets (`+0800`) | All WebKit |
| | `W5` | `await` before `clipboard.writeText()` / `window.open()` drops user activation | All WebKit |
| | `W6` | Clicking `<button>`, `<a>`, or checkboxes does not move focus (`activeElement` -> `BODY`) | Safari (macOS/iOS) |
| | `W7` | WebKit ITP caps JS `document.cookie` & script-writable storage to 7 days (24h w/ link decoration) | All WebKit |
| **Cross-Mobile** | `M1` | `100vh` uses collapsed-bar height + modal `flex` shrink-to-fit & `transform` traps | Mobile (worst on iOS) |
| | `M2` | Scrolling collapses URL bar and fires height-only `window.resize` | Mobile |
| | `M3` | `overflow-x: hidden` implicitly sets `overflow-y: auto` and kills `position: sticky` | Mobile / WebKit |
| | `M4` | `-webkit-text-stroke` eats strokes without `paint-order`; swipe-back `bfcache` skips `load` | Mobile / iOS |

---

## Structure

```text
ios-safari-pitfalls/
├── SKILL.md                                  # Core write-time guardrails & blind-spot matrix
├── README.md                                 # English (this file)
├── README.zh-TW.md                           # 繁體中文
├── README.zh-CN.md                           # 简体中文
├── README.ja.md                              # 日本語
├── README.ko.md                              # 한국어
├── README.es.md                              # Español
├── README.fr.md                              # Français
├── LICENSE                                   # MIT License
├── references/
│   ├── pitfall-catalog.md                    # Deep-dive catalog (wrong/right code, citations, caveats)
│   └── verification-blind-spots.md           # Tool blind-spot matrix, unbiased RUM sampling & device fleet
├── repro/
│   ├── index.html                            # Interactive repro hub + live UA/viewport probe
│   ├── v1-fixed-sticky-ios26.html            # V1: sticky inside fixed + DOM geometry lie detector
│   ├── w1-grid-1fr-overflow.html             # W1: grid 1fr vs minmax(0, 1fr) live overflow meter
│   ├── m1-100vh-modal-and-flex-shrink.html   # M1: 100vh clipping & flex shrink-to-fit trap
│   └── w4-w5-w6-js-traps.html                # W4/W5/W6: Date, async clipboard/open & button focus tester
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

```bash
# Scan source code (default min Safari 16.4; use 16.3 or lower to enforce V4/V5)
node scripts/check-ios-traps.mjs ./src --min-safari 16.3

# Scan source AND emitted production CSS/JS bundles (--built)
node scripts/check-ios-traps.mjs ./src --built ./dist --min-safari 16.3

# Verify explicit Referrer-Policy header on localhost (or explicitly ALLOWED_HOSTS)
node scripts/check-ios-traps.mjs ./src --check-url http://localhost:3000/

# Run built-in regression test suite
node --test scripts/check-ios-traps.test.mjs
```

Example output:

```text
iOS Safari Silent Pitfalls scan | min-safari=16.3 | files=12 | urls=1
  [URL] http://localhost:3000/ -> HTTP 200 | Referrer-Policy: (missing)
  [ERROR] (V4/built) dist/app.css:1
    CSS Media Queries Level 4 range syntax (@media (width >= ...)) is ignored completely by Safari <= 16.3.
    Fix: Configure PostCSS/LightningCSS range downgrade for Safari <= 16.3, or confirm Safari 16.4+ baseline (--min-safari 16.4).
  [ERROR] (W4) src/utils/date.ts:14
    Date string "2026-03-15 12:00:00" works in V8/Chrome but returns Invalid Date in Safari/WebKit.
    Fix: Use strict ISO 8601 with "T" separator and colon timezone offset (e.g. "2026-03-15T12:00:00+08:00" or "Z").
  [ERROR] (V2) http://localhost:3000/
    HTTP response is missing explicit Referrer-Policy header; WebKit 26.x can inherit a stricter policy from the previous cross-site page (WebKit Bug 309645).
    Fix: Send "Referrer-Policy: strict-origin-when-cross-origin" on HTML document responses and pass referrerPolicy explicitly on same-origin fetch().
Summary: 3 error(s), 0 warning(s)
```

### 3. Open the Minimal Repro Lab on a real iPhone

```bash
python3 -m http.server 8080 -d repro
# Then open http://<your-lan-ip>:8080/ on iPhone Safari / Chrome
```

---

## License

[MIT](./LICENSE)
