---
name: ios-safari-pitfalls
description: Write-time guardrails for standard CSS, JS, build-output, and HTTP patterns that pass Chrome, linters, and desktop emulators yet silently fail or diverge on iOS Safari and WebKit. Use when writing or reviewing fixed/sticky overlays, 100vh/dvh viewports, CSS Grid 1fr, overflow-x, visualViewport/keyboard handling, Date parsing, async clipboard/window.open, button focus/blur dropdowns, User-Agent/iPad detection, Referrer-Policy headers, Tailwind/PostCSS built CSS, or investigating iOS-only production regressions.
---

# iOS Safari & WebKit Silent Pitfalls

Standard CSS, JavaScript, and HTTP code that passes Chromium and linters can still fail silently—or throw parse-time errors—on iOS. On iOS, the vast majority of browsers (Safari, Chrome, Edge, Firefox, and in-app WebViews, aside from narrow regional exceptions such as the EU) use **WebKit**; track engine bugs by **iOS / WebKit version**, not browser brand.

**Precedence:** If the repository already has its own project-specific iOS/WebKit skill, treat the project's rules as authoritative and use this skill to fill gaps.

**Tooling boundary (new syntax & Web APIs vs. silent behavior traps):** Do **not** rely on a hand-maintained list for missing newer JS/CSS syntax or Web APIs (e.g., `Set.prototype.union` / RegExp `v` flag [iOS 17], CSS nesting [17.2], `Object.groupBy` / `Promise.withResolvers` [17.4], `text-wrap: balance` [17.5], `anchor-name` [26], `requestIdleCallback` [unsupported]). Enforce those with automated compatibility tools pinned to an **explicit** `browserslist` (without one, `eslint-plugin-compat` checks browserslist's defaults, not your real minimum iOS): `eslint-plugin-compat` (Web APIs), `es-check` (emitted JS syntax), and Stylelint compatibility plugins (CSS)—manually verifying prototype methods like `Set.union()` that static plugins may miss. This skill owns what compatibility linters cannot catch: **valid syntax whose runtime or rendering behavior diverges on iOS/WebKit**.

Group traps honestly by actual blast radius: **version-pinned (`V`)**, **Safari/WebKit-specific (`W`)**, and **cross-browser/mobile (`M`, also hits Chrome, most disruptive on mobile/iOS)**.

## 1. Version-Pinned Safari / WebKit Traps (`V1`–`V5`)

- **`V1` `sticky` inside `fixed` overlays fails to paint (iOS 26; verified normal on iOS 27):** After deep background scroll, a `position: sticky` header/close bar inside a `position: fixed` modal can stop painting while `getBoundingClientRect()` and `elementFromPoint()` still report normal geometry and hit-testing (real-device observation; no single confirmed public Bugzilla ID). Use `position: relative` (`flex-shrink: 0` inside a flex column) whenever an inner body container does the scrolling.
- **`V2` Cross-site navigation leaks prior `Referrer-Policy` (WebKit 26.x; fixed in Safari 27 release notes):** When a page omits an explicit `Referrer-Policy`, WebKit 26.x process swaps can inherit the previous site's policy (WebKit Bug `309645`), stripping same-origin API `Referer` headers to origin-only and triggering Referer-based security/anti-abuse false positives. Explicitly send `Referrer-Policy: strict-origin-when-cross-origin` on HTML document responses **and** pass `referrerPolicy: 'strict-origin-when-cross-origin'` on same-origin `fetch()` calls.
- **`V3` Safari UA freezes the OS version starting at iOS 26:** Reading `OS (\d+)_(\d+)` from `navigator.userAgent` misclassifies iOS 26+ Safari as iOS 18.x (e.g., `18_6` in Safari 26.0 docs, `18_7` in production logs—never hardcode one frozen string). Prefer feature detection; when iOS version parsing is genuinely required, **verify the UA is an iOS device first** (otherwise Android WebView `Version/4.0` or macOS Safari `Version/26.0` is misclassified as iOS), then read `Version/(\d+\.\d+)` for Safari and fall back to `OS (\d+)_(\d+)` for iOS third-party/in-app browsers that omit `Version/`.
- **`V4` Built CSS `@media (width >= ...)` drops all breakpoints (Safari <= 16.3; supported 16.4+):** Even when source CSS writes `@media (min-width: 768px)`, PostCSS / Tailwind CSS v4 compiles it to Media Queries Level 4 range syntax (`width >= 768px`). Always inspect the **emitted production CSS bundle**. Note: Tailwind CSS v4 officially requires Safari 16.4+ across multiple CSS features (`@property`, color functions, etc.)—downgrading media queries alone will not make a Tailwind v4 app work on Safari <= 16.3.
- **`V5` Regex lookbehind `(?<=...)` / `(?<!...)` crashes script parsing (Safari <= 16.3; supported 16.4+):** A regex literal with lookbehind throws a parse-time `SyntaxError` on Safari <= 16.3 even in an unexecuted branch, and standard transpilers rarely rewrite it. If Safari <= 16.3 is in scope, use capturing groups or string operations and scan built JS bundles (including third-party deps).

## 2. Safari / WebKit-Specific Behaviors (`W1`–`W6`)

- **`W1` Virtual keyboard shrinks `visualViewport` only (`interactive-widget` unsupported in stable iOS Safari; supported in Safari 27.3 beta):** Stable iOS Safari does not resize the layout viewport for `<meta name="viewport" content="..., interactive-widget=resizes-content">` (WebKit Bug `259770`). Listen to **both** `visualViewport.resize` **and** `visualViewport.scroll` (iOS sometimes emits only `scroll`); ignore pinch-zoom (`visualViewport.scale !== 1`) and sub-threshold deltas (`< 80px`–`100px`); reset offsets to `0` before closing sheets; shrink outer height for cross-origin iframes; re-anchor scrollable message lists to bottom only if already pinned to bottom.
- **`W2` iPadOS desktop-mode UA reports `Macintosh` (iPadOS 13+):** Safari on iPad defaults to a macOS desktop UA. Match iPadOS on the client with `/Macintosh/.test(ua) && navigator.maxTouchPoints > 1`, and use the same detector in RUM/layout probes so iPad traffic is not silently excluded.
- **`W3` Unpadded `new Date('2026-3-5')` is unreliable before WebKit 26.4:** Chrome/V8 reads it as **local midnight**. WebKit 17.0–18.5 returns `Invalid Date`; two builds labelled 26.0 disagree (one reads it as **UTC midnight**, one matches Chrome); 26.4–27.2 match Chrome (16.x and 18.6 were not tested). **Do NOT fix it by zero-padding to date-only `'2026-03-05'`**—that parses as **UTC midnight** in every engine (March 4 in the Americas, 08:00 in UTC+8). Use numeric `new Date(y, m - 1, d)`, or an explicit timestamp (`'2026-03-05T00:00:00'` / `'2026-03-05T00:00:00+08:00'`).
- **`W4` Async user activation loss for `navigator.clipboard` and `window.open()`:** While modern WebKit preserves transient activation briefly (WebKit source allows ~5s for clipboard writes and up to ~10s propagation across `fetch`), longer async chains, timers, or older iOS versions still drop activation (`NotAllowedError` / blocked popup). For clipboard writes from async data, call `navigator.clipboard.write([new ClipboardItem({ 'text/plain': blobPromise })])` **synchronously** inside the click handler. For async popups, open **without** `'noopener'` or `'noreferrer'` (`const popup = window.open('', '_blank')`—both features force `window.open()` to return `null` per HTML spec and break navigation!), immediately sever opener with `if (popup) popup.opener = null`, then assign `popup.location.href = url` (closing `popup` on error).
- **`W5` Clicking `<button>`, `<a>`, or checkboxes does not move focus to it in Safari:** The button never becomes `document.activeElement` and `relatedTarget` is `null` (documented by MDN for Safari; whether iOS also blurs the previous `<input>` was not verified on a device), breaking dropdowns/comboboxes relying on `focusout`/`relatedTarget` or `:focus-within`. Close popovers on outside `pointerdown` (or `mousedown` `preventDefault()` on option lists) rather than button focus.
- **`W6` WebKit ITP caps JS-set cookies and script-writable storage (two separate rules):**
  - **JS-set cookies (`document.cookie`)**: hard **7-day maximum lifetime** from write time—clamped to **24 hours** when arriving via cross-site link decoration from an ITP-classified tracking domain.
  - **Other script-writable storage (`localStorage`, `IndexedDB`, Service Worker caches)**: purged after **7 days of Safari use** without user interaction on the site (Home Screen web apps / PWAs maintain separate storage partitions).
  Issue persistent auth/preference cookies via first-party HTTP `Set-Cookie` headers and treat client storage as reconstructible cache.

## 3. Cross-Browser & Mobile Traps (`M1`–`M5`, Also Hit Chrome — Most Disruptive on Mobile/iOS)

- **`M1` `100vh` equals collapsed-toolbar height + modal `flex`/`transform` traps:** `100vh` matches the *large* viewport (address bar hidden), clipping modal headers/footers when the URL bar is expanded. Use `position: fixed; inset: 0;` for backdrops and `dvh`/`svh` for panel height. Avoid `transform` on the backdrop itself, and give flex-centered modal boxes an explicit width (`width: 100%; max-width: ...`) so flex shrink-to-fit does not collapse narrow content.
- **`M2` Scrolling collapses the mobile URL bar and fires height-only `window.resize`:** For **width-driven** recalculations (e.g., text truncation / expand-collapse / responsive column counts), guard `resize` handlers by checking whether `window.innerWidth` changed (or use `ResizeObserver` on element width). **Do not apply blindly** to height-dependent UI such as custom scrollbars or viewport-height containers.
- **`M3` `overflow-x: hidden` silently kills `position: sticky` (Chromium & WebKit):** Setting `overflow-x: hidden` implicitly computes `overflow-y: auto` (creating a scroll container) and disables `position: sticky` descendants. Fix the overflowing child first; when clipping is required, use `overflow-x: clip` (Safari 16.0+).
- **`M4` Bare Grid `1fr` expands to intrinsic content width (Chromium & WebKit):** Long unwrapped strings inside `grid-template-columns: ... 1fr` push containers wider than the viewport on both Chromium and WebKit, most visibly on narrow mobile screens with dynamic API/CMS copy. Use `minmax(0, 1fr)` on tracks and `min-width: 0` on flex/grid children; pin fixture copy lengths before testing.
- **`M5` `-webkit-text-stroke` without `paint-order` + swipe-back `bfcache` skips `load`:** `-webkit-text-stroke` strokes centered on glyph paths and eats thin strokes unless paired with `paint-order: stroke fill` (supported since iOS Safari 11 per MDN) or replaced with a 16-direction `text-shadow` ring for identical cross-engine bounding boxes. Reset disabled buttons, spinners, and sockets inside `window.addEventListener('pageshow', (e) => { if (e.persisted) ... })` and avoid `unload` listeners.

For affected/fixed versions, verification method, wrong-vs-right code, and caveats for all 16 traps, load [references/pitfall-catalog.md](./references/pitfall-catalog.md).

## 4. Verification Blind-Spot Matrix

No single tool catches every iOS/WebKit failure. Check which layer can actually observe a trap before declaring a fix verified:

| Verification Method | Catches | Blind Spots |
| --- | --- | --- |
| Chrome mobile emulation | Basic responsive layout, `M3`, `M4` | All Safari/WebKit-specific traps (`V1`–`V5`, `W1`–`W6`), dynamic URL bar (`M1`/`M2`) |
| Linux Playwright WebKit | `M3` sticky clip, `M4` grid overflow, `M1` flex-shrink width, `W3` **only on WebKit 17.0–18.5 builds** | Dynamic URL bar (`M1`/`M2`), iOS virtual keyboard (`W1`), iOS-version painting bugs (`V1`), **does NOT reproduce `W5` button focus, `W4` popup blocking (it never blocks popups), or `W3` on recent WebKit** |
| Production DOM geometry probes | Unlogged overflow / occluded buttons | `V1` (layout & hit-test pass while compositor paint is missing) |
| Version-segmented server access logs | `V2` Referer drops, `V3` UA anomalies | Client-only visual defects with no request signal |
| Real iOS devices | Everything above | Cannot cover every OS minor version simultaneously |

**Sampling rule:** Never pre-filter RUM/layout probes to a fixed list of iOS versions—sample broadly (including iPad `Macintosh` + `maxTouchPoints > 1`) and slice by version post-hoc so new OS regressions surface immediately. Load [references/verification-blind-spots.md](./references/verification-blind-spots.md) when planning QA, telemetry, or post-incident verification.

## 5. Automated Guardrail Scan & Minimal Repro Labs

Run the bundled zero-dependency scanner **using the installed skill path** (adjust to `.claude/skills/ios-safari-pitfalls` if installed project-locally):

```bash
SKILL_DIR="$HOME/.claude/skills/ios-safari-pitfalls"

# Scan source code (default min Safari 16.4; lower to 16.3 to enforce V4/V5)
node "$SKILL_DIR/scripts/check-ios-traps.mjs" ./src --min-safari 16.3

# Also inspect emitted production CSS/JS bundles for V4 (@media range), V5 (lookbehind), and W3 (unpadded Date)
node "$SKILL_DIR/scripts/check-ios-traps.mjs" ./src --built ./dist --min-safari 16.3

# Verify an explicit Referrer-Policy header on a local dev server (localhost-only by default)
node "$SKILL_DIR/scripts/check-ios-traps.mjs" ./src --check-url http://localhost:3000/

# Run built-in regression tests
node --test "$SKILL_DIR/scripts/check-ios-traps.test.mjs"
```

If any files are skipped (`--max-files`, `--max-bytes`, or read errors), the scanner prints `[INCOMPLETE]` and exits non-zero (unless `--fail-on never`). The same happens when a target has no scannable files (wrong path, or `--built` before building). `[NOTE]` lists folders skipped by default.

The scanner matches patterns; it does not parse or run code. `[OK]` means no known pattern matched, **not** that the code is safe: it cannot see nesting across components or CSS files, and it has no check for `W5`. Treat a finding as a prompt to look, not as proof.

To reproduce `V1`, `M1`, `M4`, `W3`, `W4`, and `W5` on a real iPhone or macOS Safari, serve `$SKILL_DIR/repro` locally (`python3 -m http.server 8080 -d "$SKILL_DIR/repro"`). **Note:** Clipboard tests in `w3-w4-w5-js-traps.html` require a secure context (**HTTPS** or `localhost`); plain LAN `http://<ip>` disables `navigator.clipboard` regardless of Safari gesture rules.
