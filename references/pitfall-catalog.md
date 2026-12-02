# iOS Safari & WebKit Silent Pitfalls — Detailed Catalog

Each entry documents a pattern that looks standard, passes linters, and silently fails or diverges on iOS/WebKit. Every entry records **Affected versions**, **Fixed in**, and **Verification** so stale guidance is easy to spot.

- **`V1`–`V5`**: Version-pinned Safari/WebKit regressions, freezes, or syntax cutoffs.
- **`W1`–`W6`**: Safari/WebKit-specific behaviors that diverge from Chromium (affecting Safari, Chrome, Edge, Firefox, and in-app WebViews on iOS outside narrow regional exceptions).
- **`M1`–`M5`**: Cross-browser and mobile traps (also reproducible in Chromium, most disruptive on mobile/iOS).

---

## Version-Pinned Safari / WebKit Traps (`V1`–`V5`)

### V1. `position: sticky` inside `position: fixed` overlays fails to paint

- **Affected versions:** iOS 26.
- **Fixed in:** Verified normal on iOS 27 (no single confirmed public WebKit Bugzilla ID).
- **Verification:** Real-device reproduction on iOS 26 & iOS 27.
- **Symptom:** Scroll the underlying document deeply, then open a `position: fixed` modal/sheet whose header bar uses `position: sticky; top: 0`. The header and close button disappear visually, yet tapping where they should be still works—and `getBoundingClientRect()` / `elementFromPoint()` both report normal visible coordinates.
- **Why standard diagnostics miss it:** The bug is in compositing/painting, not layout geometry. Automated DOM overflow/occlusion probes and Playwright WebKit cannot observe it.
- **Wrong:**
  ```html
  <div class="fixed inset-0 flex flex-col">
    <header class="sticky top-0 z-10">Modal Header</header>
    <main class="flex-1 overflow-y-auto">...</main>
  </div>
  ```
- **Safe:** When the scroll container is `<main>`, `<header>` never needed `sticky`—use `relative shrink-0`:
  ```html
  <div class="fixed inset-0 flex flex-col">
    <header class="relative z-10 shrink-0">Modal Header</header>
    <main class="flex-1 overflow-y-auto">...</main>
  </div>
  ```
- **Repro:** `repro/v1-fixed-sticky-ios26.html`.

---

### V2. Cross-site navigation leaks previous page's `Referrer-Policy`

- **Affected versions:** WebKit 26.x.
- **Fixed in:** [WebKit Bug 309645](https://bugs.webkit.org/show_bug.cgi?id=309645) (`309382@main`) and listed in Safari 27 release notes; production logs on later 26.x builds still showed residual occurrences, so explicit headers remain necessary.
- **Verification:** Production access logs + WebKit Bugzilla & Safari 27 release notes.
- **Symptom:** A user lands on your site from an external site that served a stricter `Referrer-Policy` (e.g., `origin`). When your page sends same-origin API requests, the `Referer` header is stripped to origin-only (`https://example.com/`) instead of the full URL. Any server-side or edge protection relying on full same-origin `Referer` misclassifies real visitors.
- **Safe:**
  1. Send `Referrer-Policy: strict-origin-when-cross-origin` on all HTML document responses (matches modern browser default; zero side effects on other engines).
  2. Pass `referrerPolicy: 'strict-origin-when-cross-origin'` explicitly on same-origin `fetch()` calls.
  3. Verify via server/edge access logs segmented by WebKit version rather than manual spot checks.

---

### V3. Safari UA freezes OS version starting at iOS 26

- **Affected versions:** iOS 26+ Safari.
- **Fixed in:** Intentional privacy/freeze change (not a bug to be reverted).
- **Verification:** [WebKit Features in Safari 26.0](https://webkit.org/blog/17333/webkit-features-in-safari-26-0/) (shows `18_6` example) + production logs (also shows `18_7`) + unit tests against Android WebView and macOS Safari UAs.
- **Symptom:** Parsing `OS (\d+)_(\d+)` buckets iOS 26+ Safari users as iOS 18.x. Meanwhile, iOS Chrome (`CriOS`), LINE, and Google App do **not** emit a `Version/X.Y` token.
- **Pitfall in naive `Version/` parsing:** Reading `Version/` without first verifying the UA is an iOS device misidentifies **Android WebView** (`Version/4.0`) as `iOS 4.0` and **macOS Safari** (`Version/26.0`) as `iOS 26.0`.
- **Safe:** Prefer feature detection first. When iOS version parsing is genuinely required:
  ```ts
  export function parseIosMajorMinor(ua: string, isIpadDesktop = false): string | null {
    // 1. Gate on actual iOS/iPadOS first (never misclassify Android WebView or macOS Safari)
    const isIosUa = /\b(?:iPhone|iPad|iPod)\b/.test(ua);
    const isIpadDesktopUa = isIpadDesktop && /\bMacintosh\b/.test(ua);
    if (!isIosUa && !isIpadDesktopUa) return null;

    // 2. Safari emits Version/X.Y which reflects real Safari/iOS 26+ versions
    const safariVer = ua.match(/\bVersion\/(\d+\.\d+)/);
    if (safariVer && /Safari\//.test(ua) && !/(CriOS|FxiOS|EdgiOS|OPiOS)/.test(ua)) {
      return safariVer[1];
    }

    // 3. Third-party & in-app iOS browsers lack Version/; fall back to OS token
    const osVer = ua.match(/\bOS (\d+)_(\d+)/);
    return osVer ? `${osVer[1]}.${osVer[2]}` : null;
  }
  ```
  *(On the client, pass `isIpadDesktop = navigator.maxTouchPoints > 1`. On the server from raw UA alone, iPadOS desktop-mode UAs are indistinguishable from macOS Safari.)*

---

### V4. Built CSS `@media (width >= ...)` drops all breakpoints

- **Affected versions:** Safari & iOS Safari <= 16.3.
- **Fixed in:** Safari / iOS Safari 16.4 (March 2023).
- **Verification:** MDN / Can I Use + built production CSS inspection.
- **Trap:** Writing `@media (min-width: 768px)` in source CSS does **not** protect legacy Safari if Tailwind CSS v4 or a PostCSS plugin rewrites media queries into `@media (width >= 768px)` in the output bundle. Legacy iPads and Macs silently ignore every breakpoint and render mobile layout at desktop widths; legacy iPhones happen to look normal because they are already at mobile width.
- **Important Tailwind v4 caveat:** Tailwind CSS v4 officially requires **Safari 16.4+** across multiple CSS features (`@property`, modern color functions, etc.). Downgrading media query range syntax alone will **not** rescue Safari <= 16.3 on Tailwind v4—either accept Safari 16.4+ as your documented baseline or stay on a toolchain targeting older Safari.

---

### V5. Regex lookbehind `(?<=...)` / `(?<!...)` crashes bundle at parse time

- **Affected versions:** Safari & iOS Safari <= 16.3.
- **Fixed in:** Safari / iOS Safari 16.4 (March 2023).
- **Verification:** MDN / Can I Use.
- **Symptom:** Any regex literal containing `(?<=...)` or `(?<!...)` throws `SyntaxError: Invalid regular expression: invalid group specifier name` when the script/chunk is parsed—even if the branch is never executed. Standard bundlers (`esbuild`, `swc`, `@babel/preset-env`) generally do **not** transpile regex lookbehinds.
- **Wrong (when Safari <= 16.3 is in scope):**
  ```js
  const handles = text.match(/(?<=@)\w+/g);
  ```
- **Safe:**
  ```js
  const handles = [...text.matchAll(/@(\w+)/g)].map((m) => m[1]);
  ```

---

## Safari / WebKit-Specific Behaviors (`W1`–`W6`)

### W1. Virtual keyboard shrinks `visualViewport` only (`interactive-widget` unsupported in stable iOS)

- **Affected versions:** Stable iOS Safari (all releases prior to 27.3).
- **Fixed in:** `interactive-widget` supported in **Safari 27.3 beta** ([WebKit Bug 259770](https://bugs.webkit.org/show_bug.cgi?id=259770)); not yet in stable iOS releases.
- **Verification:** MDN / Can I Use / Safari 27.3 beta release notes + mobile testing.
- **Symptom:** Bottom-fixed toolbars, floating surveys, or inputs inside cross-origin iframes get covered by the software keyboard; or scroll-hide widgets mistake keyboard appearance for scrolling.
- **Safe pattern:**
  ```ts
  const KEYBOARD_THRESHOLD_PX = 80; // or 100px for coarse open/close detection

  function bindKeyboardAvoidance(onOffset: (coveredPx: number) => void) {
    const vv = window.visualViewport;
    if (!vv) return () => {};

    const update = () => {
      // Ignore pinch-zoom gestures
      if (vv.scale !== 1) return;
      const covered = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
      onOffset(covered >= KEYBOARD_THRESHOLD_PX ? covered : 0);
    };

    // Listen to BOTH resize and scroll: iOS sometimes emits only scroll
    vv.addEventListener('resize', update);
    vv.addEventListener('scroll', update);
    return () => {
      vv.removeEventListener('resize', update);
      vv.removeEventListener('scroll', update);
      onOffset(0); // Reset offset before tearing down / closing sheet
    };
  }
  ```
- **Extra edge cases:**
  - **Cross-origin iframe inputs:** Shrink the outer iframe's height by `covered` (ignoring `< 80px` and `scale !== 1`); the iframe cannot read the parent's `visualViewport`.
  - **Chat/message panes:** Only re-scroll to bottom when the keyboard opens if the user was *already* pinned near the bottom.

---

### W2. iPadOS desktop-mode UA reports `Macintosh`

- **Affected versions:** iPadOS 13+.
- **Fixed in:** Intentional Apple behavior.
- **Verification:** Apple documentation + production telemetry code review.
- **Symptom:** Matching `/iPhone|iPad/` misses iPad Safari in default desktop mode (`Macintosh; Intel Mac OS X ...`), creating blind spots in device branching and RUM/layout sampling.
- **Safe:**
  ```ts
  export function isIosOrIpadOs(ua = navigator.userAgent, maxTouchPoints = navigator.maxTouchPoints): boolean {
    return /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && maxTouchPoints > 1);
  }
  ```

---

### W3. Unpadded `new Date('2026-3-5')` returns `Invalid Date` (and why zero-padding date-only strings shifts timezones)

- **Affected versions:** `Invalid Date` on WebKit `17.0`, `17.4`, `18.2`, `18.4`, `18.5`; **UTC midnight** on one build labelled `26.0` (Playwright r2203). 16.x and 18.6 were not tested.
- **Fixed in:** Matches Chrome on a later `26.0` build (Playwright r2215) and on `26.4`, `26.5`, `26.6`, `27.2`. Which build shipped as iOS 26.0 is unknown, so treat **26.4** as the first safe version.
- **Verification:** Run in Chromium 156 and the Linux Playwright WebKit builds above, with the timezone set to `Asia/Taipei` and `America/New_York`. `new Date(2026, 2, 5)` and `'2026-03-05T00:00:00'` gave local midnight in the six builds checked (17.0, 17.4, 18.4, 18.5, 26.0, 27.2) and Chromium.
- **Symptom:** Unpadded date strings such as `'2026-3-5'` (single-digit month or day) are **local midnight** in Chromium/V8, but `Invalid Date` (`NaN`) or a shifted time in older WebKit. Real code usually builds them from a template: `` new Date(`${y}-${m}-${d}`) `` breaks whenever `m` or `d` is below 10.
- **Critical timezone trap in the naive fix:** Do **NOT** fix `'2026-3-5'` by zero-padding it to date-only `'2026-03-05'`! Per ECMAScript, date-only ISO strings (`YYYY-MM-DD`) parse as **UTC midnight** (`2026-03-05T00:00:00.000Z`), NOT local midnight—shifting by +8h in UTC+8 and turning March 5 into **March 4** in Western Hemisphere timezones!
- **Note on space-separated & `+0800` dates:** `'2026-03-15 12:00:00'` and `'2026-03-15T12:00:00+0800'` already parse cleanly across all tested WebKit builds `17.0`–`27.2` (pre-17 WebKit was not tested).
- **Wrong:**
  ```js
  new Date('2026-3-5');    // Invalid Date in WebKit 17.0–18.5; UTC midnight in one 26.0 build; local midnight in Chrome
  new Date(`${y}-${m}-${d}`); // Same problem when m < 10 or d < 10
  new Date('2026-03-05');  // Parses as UTC midnight — shifts local date/time!
  ```
- **Safe (preserves local midnight across all engines):**
  ```js
  // Preferred: numeric constructor always uses local midnight
  export function parseLocalYmd(y, m, d) {
    return new Date(Number(y), Number(m) - 1, Number(d));
  }

  // Or explicit local timestamp with time component (ISO without 'Z' is local time)
  const localMidnight = new Date('2026-03-05T00:00:00');
  ```
- **Repro:** `repro/w3-w4-w5-js-traps.html`.

---

### W4. Async user activation loss for `navigator.clipboard` and `window.open()`

- **Affected versions:** Safari / WebKit (strictest on older iOS; modern WebKit still expires activation after short windows).
- **Fixed in:** Ongoing security model. Per WebKit source, modern WebKit keeps transient activation for ~5s on clipboard writes and propagates activation across `fetch` for up to ~10s, so fast fetches may succeed on current Safari—while slower APIs, `setTimeout`/chained promises, or older iOS versions still fail with `NotAllowedError` or blocked popups.
- **Verification:** WebKit source inspection + empirical `window.open` testing on Chromium 156 & WebKit 27.2.
- **Wrong (broken workaround — do NOT pass `'noopener'` or `'noreferrer'` when you need to navigate the handle):**
  ```js
  // BROKEN in BOTH Chrome and Safari: 'noopener' and 'noreferrer' force window.open() to return null!
  const popup = window.open('', '_blank', 'noopener');
  const url = await fetchTargetUrl();
  if (popup) popup.location.href = url; // NEVER RUNS — user is stranded on about:blank!
  ```
- **Safe (`window.open`):** Open synchronously **without** `'noopener'` / `'noreferrer'`, immediately null out `popup.opener`, then navigate:
  ```js
  button.addEventListener('click', async () => {
    const popup = window.open('', '_blank');
    if (popup) popup.opener = null;
    try {
      const url = await fetchTargetUrl();
      if (popup) popup.location.href = url;
    } catch {
      popup?.close();
    }
  });
  ```
- **Safe (Clipboard):** Call `navigator.clipboard.write()` synchronously and pass the Promise into `ClipboardItem`:
  ```js
  button.addEventListener('click', () => {
    const textBlobPromise = fetchShareUrl().then(
      (url) => new Blob([url], { type: 'text/plain' }),
    );
    navigator.clipboard.write([new ClipboardItem({ 'text/plain': textBlobPromise })]);
  });
  ```
- **Repro:** `repro/w3-w4-w5-js-traps.html` *(requires HTTPS or `localhost` for Clipboard API)*.

---

### W5. Clicking `<button>`, `<a>`, or `<input type="checkbox">` does not move focus in Safari

- **Affected versions:** Safari, by design. MDN does not separate macOS from iOS.
- **Fixed in:** Intentional WebKit/Apple native UI convention.
- **Verification:** MDN & WebKit documentation; not verified on a real iPhone (whether tapping also blurs the previous `<input>` there is unconfirmed). **Important:** Linux Playwright WebKit does **not** reproduce this behavior (it focuses the button like Chromium)—verify dropdown/combobox behavior on real macOS/iOS Safari.
- **Symptom:** Clicking a `<button>` inside a dropdown blurs the active `<input>` and drops `document.activeElement` to `document.body` (`FocusEvent.relatedTarget` is `null`). Comboboxes/menus that close on `focusout` unless focus moves inside the container close before the click fires—or cancel selection.
- **Safe:**
  - Close popovers via outside `pointerdown` (`!container.contains(e.target)`), not `focusout` alone.
  - For search/autocomplete suggestion lists, call `event.preventDefault()` on `mousedown` on the list container so clicking an option does not prematurely blur the input.
- **Repro:** `repro/w3-w4-w5-js-traps.html`.

---

### W6. WebKit ITP caps JS-set cookies and script-writable storage (two distinct rules)

- **Affected versions:** All Safari / iOS WebKit since ITP 2.1 / 2.3 (2019–present).
- **Fixed in:** Intentional privacy policy.
- **Verification:** WebKit Intelligent Tracking Prevention documentation.
- **Two separate caps (do not conflate them):**
  1. **JS-set cookies (`document.cookie`)**: Capped to a **maximum 7-day expiry** from the moment `document.cookie` writes the cookie—and clamped to **24 hours** when the user arrives via cross-site link decoration from a domain classified by ITP as having tracking capabilities.
  2. **Other script-writable storage (`localStorage`, `IndexedDB`, Service Worker caches)**: Evicted after **7 days of Safari use** without a user interaction on the site. Installed Home Screen web apps (PWAs) maintain separate storage partitions from Safari browser tabs.
- **Safe:** Issue persistent auth/session/preference cookies from a first-party HTTP `Set-Cookie` response header (without third-party CNAME cloaking), and treat `localStorage`/`IndexedDB` as a volatile cache backed by server state.

---

## Cross-Browser & Mobile Traps (`M1`–`M5`)

### M1. `100vh` ignores dynamic browser chrome + modal `flex` shrink & `transform` traps

- **Affected versions:** All mobile browsers with dynamic toolbars; most disruptive on iOS Safari.
- **Fixed in:** Solved by CSS Values 4 dynamic viewport units (`dvh` / `svh`, Safari 15.4+).
- **Verification:** Real mobile device screenshots & QA; flex-shrink verified empirically in Chromium & WebKit.
- **Cause:** `100vh` equals the **large viewport height** (URL bar collapsed), not the currently visible height. When the URL bar is expanded, `100vh` + `top: 50%; transform: translateY(-50%)` pushes the modal top above the viewport and hides bottom buttons under the toolbar.
- **Two secondary traps during the fix:**
  1. Do **not** leave `transform` on the modal backdrop itself (creates a containing block and complicates fixed/layer behavior).
  2. When switching a backdrop to `display: flex; align-items: center; justify-content: center;`, a modal box with only `max-width: 520px` and **no explicit `width`** shrinks to intrinsic text width (e.g., 520px collapses to ~200px). Always pair `max-width` with `width: 100%` (or `width: min(100% - 2rem, 520px)`).
- **Safe:**
  ```css
  .modal-backdrop {
    position: fixed;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 1rem;
  }
  .modal-panel {
    width: 100%;
    max-width: 520px;
    max-height: 90dvh;
    display: flex;
    flex-direction: column;
  }
  ```
- **Repro:** `repro/m1-100vh-modal-and-flex-shrink.html`.

---

### M2. Scrolling collapses the mobile URL bar and fires height-only `window.resize`

- **Affected versions:** Mobile browsers with dynamic chrome (iOS Safari, Android Chrome).
- **Fixed in:** Platform behavior.
- **Verification:** Production code/commit history + real-device mobile scroll behavior.
- **Symptom:** A user expands a "Show more" text block and begins scrolling; the URL bar retracts, firing `window.resize`, and a naive resize listener recalculates truncation and re-collapses the content.
- **Scope caveat (do NOT apply blindly):** Only ignore height-only resize ticks in **width-driven** layout logic (truncation, collapse/expand, column counts). Components whose visibility or layout genuinely depends on viewport/container **height** (such as custom scrollbars or viewport-height containers) **need** height resize updates.
- **Safe (for width-driven logic):**
  ```ts
  let lastWidth = window.innerWidth;
  window.addEventListener('resize', () => {
    if (window.innerWidth === lastWidth) return;
    lastWidth = window.innerWidth;
    recalculateWidthDrivenLayout();
  });
  ```

---

### M3. `overflow-x: hidden` silently disables `position: sticky`

- **Affected versions:** **Both Chromium and WebKit** (CSS Overflow spec behavior).
- **Fixed in:** Use `overflow-x: clip` (supported in Safari 16.0+, Chrome 90+, Firefox 81+).
- **Verification:** Empirically verified in Playwright Chromium (`stickyHiddenTop: -500` vs `stickyClipTop: 0`) and WebKit.
- **Cause:** Setting `overflow-x: hidden` forces `overflow-y` to compute to `auto`, turning the wrapper into a scroll container and breaking every `position: sticky` descendant inside it.
- **Safe:** Fix the actual overflowing child (`minmax(0, 1fr)`, `min-width: 0`) first. If clipping is still needed, use `overflow-x: clip`, which clips visually without creating a scroll container.

---

### M4. Bare Grid `1fr` expands to intrinsic content width, causing horizontal overflow

- **Affected versions:** **Both Chromium and WebKit** (CSS Grid spec behavior; most disruptive on narrow mobile viewports with dynamic API/CMS text).
- **Fixed in:** Design pattern (always write `minmax(0, 1fr)`).
- **Verification:** Empirically verified in Chromium 156 (390px viewport pushed to 783px) and WebKit.
- **Why:** `1fr` is shorthand for `minmax(auto, 1fr)`, which respects the `auto` minimum content size of unwrapped children.
- **Wrong:**
  ```css
  .tabs { display: grid; grid-template-columns: 1fr 1fr; }
  ```
- **Safe:**
  ```css
  .tabs { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); }
  .tabs > * { min-width: 0; }
  ```
- **Testing note:** Pin fixture copy before testing—backend strings vary in length and can hide overflow on one run and break on the next.
- **Repro:** `repro/m4-grid-1fr-overflow.html`.

---

### M5. `-webkit-text-stroke` without `paint-order` + swipe-back `bfcache` freeze

- **Affected versions:** Legacy engines lacking `paint-order` (note: `paint-order` has been supported since **iOS Safari 11** per MDN); all iOS Safari versions for `bfcache`.
- **Fixed in:** `paint-order: stroke fill` (iOS Safari 11+); `pageshow` (`event.persisted`) for `bfcache`.
- **Verification:** MDN BCD (`paint-order`) + cross-engine bounding-box measurement (`text-shadow`) + WebKit `bfcache` docs.
- **Text outline:** `-webkit-text-stroke` strokes centered on the glyph path; without `paint-order: stroke fill`, thick outlines cut into thin strokes (especially noticeable on CJK fonts). Either declare `paint-order: stroke fill` or use a 16-direction `text-shadow` outline where identical cross-engine bounding boxes matter.
- **Swipe-back `bfcache`:** iOS Safari aggressively restores pages from `bfcache` on edge-swipe back without re-firing `DOMContentLoaded` or `load`, leaving disabled submit buttons, open loading overlays, or closed sockets stuck. Reset transient state inside:
  ```ts
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) resetTransientUiAndConnections();
  });
  ```
  Avoid `unload` listeners, which fail to run reliably on iOS and degrade `bfcache`.
