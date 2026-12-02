---
name: ios-safari-pitfalls
description: Write-time guardrails for standard CSS, JS, build-output, and HTTP patterns that pass Chrome, linters, and desktop emulators yet silently fail or throw on iOS Safari and WebKit. Use when writing or reviewing fixed/sticky overlays, 100vh/dvh viewports, CSS Grid 1fr, overflow-x, visualViewport/keyboard handling, Date parsing, async clipboard/window.open, button focus/blur dropdowns, User-Agent/iPad detection, Referrer-Policy headers, Tailwind/PostCSS built CSS, or investigating iOS-only production regressions.
---

# iOS Safari & WebKit Silent Pitfalls

Standard CSS, JavaScript, and HTTP code that works in Chromium and passes linters can still fail silently—or throw parse-time errors—on iOS. On iOS, the vast majority of browsers (Safari, Chrome, Edge, Firefox, and in-app WebViews, aside from narrow regional exceptions such as the EU) use **WebKit**; track bugs by **iOS / WebKit version**, not browser brand.

**Precedence:** If the repository already has its own project-specific iOS/WebKit skill, treat the project's rules as authoritative and use this skill to fill gaps.

Do not label every pitfall as a version bug. Separate **version-pinned traps (`V`)**, **all-WebKit traps (`W`)**, and **cross-mobile traps most visible on iOS (`M`)**.

## 1. Version-Pinned Traps (Specific Safari / WebKit Versions)

- **`V1` `sticky` inside `fixed` overlays fails to paint (iOS 26; fixed in iOS 27):** After deep background scroll, a `position: sticky` header/close bar inside a `position: fixed` modal can stop painting while `getBoundingClientRect()` and `elementFromPoint()` still report normal geometry and hit-testing (empirical observation; no single public Bugzilla ID confirmed). Use `position: relative` (`flex-shrink: 0` inside a flex column) whenever an inner body container does the scrolling. *(Related iOS 26.0 fixed/sticky shift & dialog backdrop regressions—WebKit Bugs `297779` & `300965`—were patched in iOS 26.1.)*
- **`V2` Cross-site navigation leaks prior `Referrer-Policy` (WebKit 26.x):** When a page omits an explicit `Referrer-Policy`, WebKit 26.x process swaps can inherit the previous site's policy (WebKit Bug `309645`), stripping same-origin API `Referer` headers to origin-only and triggering Referer-based security/anti-abuse false positives. Explicitly send `Referrer-Policy: strict-origin-when-cross-origin` on HTML document responses **and** pass `referrerPolicy: 'strict-origin-when-cross-origin'` on same-origin `fetch()` calls.
- **`V3` Safari UA freezes the OS version starting at iOS 26:** Reading `OS (\d+)_(\d+)` from `navigator.userAgent` misclassifies iOS 26+ Safari as iOS 18.x (e.g., `18_6` in Safari 26.0 docs, `18_7` in the wild—never hardcode one frozen version). Prefer feature detection; when version parsing is genuinely required (analytics, log slicing, targeted guards), read `Version/(\d+\.\d+)` first for Safari and fall back to `OS (\d+)_(\d+)` for iOS Chrome / in-app browsers that omit `Version/`.
- **`V4` Built CSS `@media (width >= ...)` drops all breakpoints (Safari <= 16.3):** Even if source CSS writes `@media (min-width: 768px)`, Tailwind CSS v4 / PostCSS compiles it to Media Queries Level 4 range syntax (`width >= 768px`, supported from Safari 16.4+). Always inspect the **emitted production CSS bundle**—either accept the Safari 16.4+ cutoff explicitly or downgrade range syntax in PostCSS if older iPads/Macs are in scope.
- **`V5` Regex lookbehind `(?<=...)` / `(?<!...)` crashes script parsing (Safari <= 16.3):** A regex literal with lookbehind throws a parse-time `SyntaxError` on Safari <= 16.3 even in an unexecuted branch, and standard transpilers rarely rewrite it. If Safari <= 16.3 is in scope, use capturing groups or string operations and scan built JS bundles (including third-party deps).

## 2. All-WebKit Traps (Passes Chromium, Silently Fails or Diverges in WebKit)

- **`W1` Grid `1fr` expands to content width, causing page horizontal scroll:** Long unwrapped strings (often dynamic API/CMS copy) inside `grid-template-columns: ... 1fr` push the document wider than the viewport in WebKit. Write `minmax(0, 1fr)` on tracks and `min-width: 0` on flex/grid children; pin test fixture copy before verifying.
- **`W2` Virtual keyboard shrinks `visualViewport` only (`interactive-widget` unsupported on stable iOS):** `<meta name="viewport" content="..., interactive-widget=resizes-content">` is not supported in stable iOS Safari (WebKit Bug `259770` remains experimental). Listen to **both** `visualViewport.resize` **and** `visualViewport.scroll` (iOS sometimes emits only `scroll`); ignore pinch-zoom (`visualViewport.scale !== 1`) and sub-threshold deltas (`< 80px`–`100px`); reset offsets to `0` before closing sheets; shrink outer height for cross-origin iframes; re-anchor scrollable message lists to bottom only if already pinned to bottom.
- **`W3` iPadOS desktop-mode UA reports `Macintosh`:** Since iPadOS 13, Safari on iPad sends a macOS User-Agent. Match iPadOS with `Macintosh` in UA **plus** `navigator.maxTouchPoints > 1`, and use the same detector in telemetry/layout probes so iPad traffic is not silently excluded.
- **`W4` `new Date()` rejects space-separated timestamps and non-colon offsets:** Strings like `'2026-03-15 12:00:00'` or `'2026-03-15T12:00:00+0800'` parse in V8/Chrome/Node but return `Invalid Date` (`NaN`) in WebKit. Normalize to strict ISO 8601 (`YYYY-MM-DDTHH:mm:ss+HH:MM` or `Z`), pass numeric `new Date(y, m - 1, d, ...)`, or use an explicit-format date parser.
- **`W5` `await` before `navigator.clipboard.writeText()` or `window.open()` drops user activation:** Crossing an async boundary invalidates Safari's transient gesture, causing `NotAllowedError` or silent popup blocking (`null`). Call `navigator.clipboard.write([new ClipboardItem({ 'text/plain': blobPromise })])` **synchronously** inside the click handler, and call `const w = window.open('', '_blank')` synchronously before awaiting the target URL (closing `w` on error).
- **`W6` Clicking `<button>`, `<a>`, or checkboxes does not move focus in Safari:** Clicking a button blurs the previous `<input>` and leaves `document.activeElement` on `document.body`, breaking dropdowns/comboboxes that stay open via `focusout`/`relatedTarget` or `:focus-within`. Close popovers on outside `pointerdown` (or `mousedown` `preventDefault()` on option rows) rather than relying on button focus.
- **`W7` WebKit ITP caps JS cookies (`document.cookie`) and script-writable storage to 7 days (24h with link decoration):** Long `max-age` values set via `document.cookie` are silently clamped to 7 days, and `localStorage`/`IndexedDB` are purged after 7 days without user interaction. Persist long-lived auth/session cookies via first-party HTTP `Set-Cookie` headers and treat client storage as reconstructible cache.

## 3. Cross-Mobile Traps Most Pronounced on iOS Safari

- **`M1` `100vh` equals collapsed-toolbar height + modal `flex`/`transform` traps:** `100vh` matches the *large* viewport (address bar hidden), clipping modal headers/footers when the URL bar is expanded. Use `position: fixed; inset: 0;` for backdrops and `dvh`/`svh` for panel height. Avoid `transform` on the backdrop itself, and give flex-centered modal boxes an explicit width (`width: 100%; max-width: ...`) so flex shrink-to-fit does not collapse narrow content.
- **`M2` Scrolling collapses the URL bar and fires `window.resize`:** Height-only `resize` events during scroll inadvertently re-collapse expanded text or reset UI state. Guard `resize` listeners by checking whether `window.innerWidth` changed (or use `ResizeObserver` on element width).
- **`M3` `overflow-x: hidden` silently kills `position: sticky`:** Setting `overflow-x: hidden` to hide horizontal overflow implicitly computes `overflow-y: auto` (creating a scroll container) and disables every `position: sticky` descendant. Fix the overflowing child first; when clipping is required, use `overflow-x: clip` (Safari 16.0+).
- **`M4` `-webkit-text-stroke` eats strokes without `paint-order`; swipe-back `bfcache` skips `load`:** Use multi-directional `text-shadow` (e.g., 16 directions) instead of `-webkit-text-stroke` where `paint-order` fallback matters; reset disabled buttons, spinners, and sockets inside `window.addEventListener('pageshow', (e) => { if (e.persisted) ... })` and avoid `unload` listeners.

For wrong-vs-right code snippets, citations, and caveats for all 16 traps, load [references/pitfall-catalog.md](./references/pitfall-catalog.md).

## 4. Verification Blind-Spot Matrix

No single tool catches every iOS/WebKit failure. Check which layer can actually observe the trap before declaring a fix verified:

| Verification Method | Catches | Blind Spots |
| --- | --- | --- |
| Chrome mobile emulation | Basic responsive layout | Almost all `V1`–`V5`, `W1`–`W7`, `M1`–`M2` traps |
| Playwright WebKit | `W1` grid overflow, `W4` Date, `W6` focus, `M3` sticky clip | Dynamic URL bar (`M1`/`M2`), iOS virtual keyboard (`W2`), iOS-version painting bugs (`V1`) |
| Production DOM geometry probes | Unlogged overflow / occluded buttons | `V1` (layout & hit-test pass while paint is missing) |
| Version-segmented server access logs | `V2` Referer drops, `V3` UA anomalies | Client-only visual defects with no request signal |
| Real iOS devices | Everything above | Cannot cover every OS minor version simultaneously |

**Sampling rule:** Never pre-filter RUM/layout probes to a fixed list of iOS versions—sample broadly (including iPad `Macintosh` + `maxTouchPoints > 1`) and slice by version post-hoc so new OS regressions surface immediately. Load [references/verification-blind-spots.md](./references/verification-blind-spots.md) when planning QA, telemetry, or post-incident verification.

## 5. Automated Guardrail Scan & Minimal Repro Labs

Run the bundled zero-dependency scanner on source code, built bundles (`--built`), and optionally a local/allowlisted HTTP endpoint (`--check-url`):

```bash
# Scan source files (default min Safari 16.4; lower to 16.0 to enforce V4/V5)
node scripts/check-ios-traps.mjs ./src --min-safari 16.0

# Also inspect emitted production CSS/JS bundles for compiled @media range syntax & lookbehinds
node scripts/check-ios-traps.mjs ./src --built ./dist --min-safari 16.3

# Verify an explicit Referrer-Policy header on a local dev server (localhost-only by default)
node scripts/check-ios-traps.mjs ./src --check-url http://localhost:3000/

# Run built-in regression tests
node --test scripts/check-ios-traps.test.mjs
```

To reproduce `V1`, `W1`, `M1`, `W4`, `W5`, and `W6` directly on an iPhone or Safari WebKit, serve `repro/` locally (e.g., `npx serve repro` or `python3 -m http.server -d repro`) and open `repro/index.html`.
