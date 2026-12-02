# iOS Safari & WebKit Silent Pitfalls — Detailed Catalog

Each entry documents a pattern that looks standard, passes Chromium/linters, and silently fails or throws on iOS/WebKit. Entries are grouped strictly by blast radius:

- **`V1`–`V5`**: Version-pinned regressions, freezes, or syntax cutoffs.
- **`W1`–`W7`**: All-WebKit engine/platform behaviors (affecting Safari, Chrome, Edge, Firefox, and in-app WebViews on iOS outside narrow regional exceptions).
- **`M1`–`M4`**: Cross-mobile behaviors that hit hardest on iOS Safari.

---

## Version-Pinned Traps (`V1`–`V5`)

### V1. `position: sticky` inside `position: fixed` overlays fails to paint (iOS 26)

- **Scope:** iOS 26 (verified normal on iOS 27).
- **Evidence:** Real-device reproduction on iOS 26 (no single confirmed public WebKit Bugzilla ID; related iOS 26.0 fixed/sticky scroll-shift and dialog backdrop regressions were tracked in [WebKit Bug 297779](https://bugs.webkit.org/show_bug.cgi?id=297779) and [Bug 300965](https://bugs.webkit.org/show_bug.cgi?id=300965) and patched in iOS 26.1).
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

### V2. Cross-site navigation leaks previous page's `Referrer-Policy` (WebKit 26.x)

- **Scope:** WebKit 26.x.
- **Evidence:** Production access logs + [WebKit Bug 309645](https://bugs.webkit.org/show_bug.cgi?id=309645) (status RESOLVED FIXED in `309382@main`, though production logs on later 26.x builds still showed residual occurrences, so explicit headers remain necessary).
- **Symptom:** A user lands on your site from an external site that served a stricter `Referrer-Policy` (e.g., `origin`). When your page sends same-origin API requests, the `Referer` header is stripped to origin-only (`https://example.com/`) instead of the full URL. Any server-side or edge protection relying on full same-origin `Referer` misclassifies real visitors.
- **Cause:** Cross-site navigation swaps WebKit processes and can inherit the previous document's `Referrer-Policy` if the landing document does not explicitly declare one.
- **Safe:**
  1. Send `Referrer-Policy: strict-origin-when-cross-origin` on all HTML document responses (matches modern browser default; zero side effects on other engines).
  2. Pass `referrerPolicy: 'strict-origin-when-cross-origin'` explicitly on same-origin `fetch()` calls.
  3. Verify via server/edge access logs segmented by WebKit version rather than manual spot checks.

---

### V3. Safari UA freezes OS version starting at iOS 26

- **Scope:** iOS 26+ Safari.
- **Evidence:** [WebKit Features in Safari 26.0](https://webkit.org/blog/17333/webkit-features-in-safari-26-0/) documents freezing the OS token in the UA string (showing `18_6` as an example); production logs also exhibit `18_7`. **Never hardcode a single frozen version string.**
- **Symptom:** Parsing `OS (\d+)_(\d+)` buckets iOS 26+ Safari users as iOS 18.x. Meanwhile, iOS Chrome (`CriOS`), LINE, and Google App do **not** emit a `Version/X.Y` token.
- **Safe:** Prefer feature detection first. When version parsing is genuinely required (telemetry, log slicing, temporary OS workarounds):
  ```ts
  export function parseIosMajorMinor(ua: string): string | null {
    // 1. Safari emits Version/X.Y which reflects real Safari/iOS 26+ versions
    const safariVer = ua.match(/\bVersion\/(\d+\.\d+)/);
    if (safariVer && /Safari\//.test(ua) && !/(CriOS|FxiOS|EdgiOS|OPiOS)/.test(ua)) {
      return safariVer[1];
    }
    // 2. Third-party & in-app iOS browsers lack Version/; fall back to OS token
    const osVer = ua.match(/\bOS (\d+)_(\d+)/);
    return osVer ? `${osVer[1]}.${osVer[2]}` : null;
  }
  ```

---

### V4. Built CSS `@media (width >= ...)` drops all breakpoints (Safari <= 16.3)

- **Scope:** Safari & iOS Safari 16.3 and earlier (Media Queries Level 4 range syntax shipped in **Safari 16.4**, March 2023; verified on MDN / Can I Use).
- **Trap:** Writing `@media (min-width: 768px)` in source CSS does **not** protect legacy Safari if Tailwind CSS v4 or a PostCSS plugin rewrites media queries into `@media (width >= 768px)` in the output bundle. Legacy iPads and Macs silently ignore every breakpoint and render mobile layout at desktop widths; legacy iPhones happen to look normal because they are already at mobile width.
- **Safe:**
  - Inspect the **compiled CSS output**, not source files (`node scripts/check-ios-traps.mjs --built ./dist --min-safari 16.3`).
  - Either explicitly document Safari 16.4+ as your supported baseline, or enable range-syntax downgrade in PostCSS/LightningCSS when Safari <= 16.3 is required.

---

### V5. Regex lookbehind `(?<=...)` / `(?<!...)` crashes bundle at parse time (Safari <= 16.3)

- **Scope:** Safari & iOS Safari 16.3 and earlier (supported starting in **Safari 16.4**, verified on MDN / Can I Use).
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

## All-WebKit Traps (`W1`–`W7`)

### W1. Grid `1fr` expands to intrinsic content width, causing horizontal scroll

- **Scope:** WebKit (most visible on narrow iOS viewports with dynamic API/CMS text).
- **Symptom:** A tab bar or card row using `grid-template-columns: 1fr 1fr` stretches wider than the viewport when a label is long, making the entire page scroll horizontally on iPhone while Chromium keeps the layout contained.
- **Why:** `1fr` is shorthand for `minmax(auto, 1fr)`; WebKit honors the `auto` minimum content size of unwrapped children.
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
- **Repro:** `repro/w1-grid-1fr-overflow.html`.

---

### W2. Virtual keyboard shrinks `visualViewport` only (`interactive-widget` unsupported on stable iOS)

- **Scope:** iOS Safari/WebKit (and partially Android Chrome depending on `interactive-widget`).
- **Evidence:** MDN / Can I Use confirm `interactive-widget=resizes-content` is **not supported in stable iOS Safari** ([WebKit Bug 259770](https://bugs.webkit.org/show_bug.cgi?id=259770) remains experimental/preview).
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

### W3. iPadOS desktop-mode UA reports `Macintosh`

- **Scope:** iPadOS 13+.
- **Symptom:** Matching `/iPhone|iPad/` misses iPad Safari in default desktop mode (`Macintosh; Intel Mac OS X ...`), creating blind spots in device branching and RUM/layout sampling.
- **Safe:**
  ```ts
  export function isIosOrIpadOs(ua = navigator.userAgent, maxTouchPoints = navigator.maxTouchPoints): boolean {
    return /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && maxTouchPoints > 1);
  }
  ```

---

### W4. `new Date()` rejects space-separated timestamps and non-colon timezone offsets

- **Scope:** All Safari / WebKit (JSC strictly enforces ISO 8601 where V8 is lenient).
- **Symptom:** Backend/SQL timestamps such as `'2026-03-15 12:00:00'` or `'2026-03-15T12:00:00+0800'` parse cleanly in Chrome and Node.js, but silently evaluate to `Invalid Date` (`NaN`) in Safari/iOS—displaying `NaN` countdowns or silently breaking date comparisons.
- **Wrong:**
  ```js
  new Date('2026-03-15 12:00:00');        // Invalid Date in WebKit
  new Date('2026-03-15T12:00:00+0800');   // Invalid Date in WebKit
  ```
- **Safe:**
  ```js
  export function parseBackendDate(input) {
    const normalized = input
      .trim()
      .replace(/^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})/, '$1T$2')
      .replace(/([+-]\d{2})(\d{2})$/, '$1:$2');
    return new Date(normalized);
  }
  ```
- **Repro:** `repro/w4-w5-w6-js-traps.html`.

---

### W5. `await` before `navigator.clipboard.writeText()` or `window.open()` drops user activation

- **Scope:** All Safari / WebKit (strict transient user activation).
- **Symptom:** Code that awaits a `fetch()` before calling `navigator.clipboard.writeText()` or `window.open()` often works in Chrome (~5s transient activation window) but throws `NotAllowedError` or returns `null` (blocked popup) in Safari/iOS.
- **Wrong:**
  ```js
  button.addEventListener('click', async () => {
    const url = await fetchShareUrl();
    await navigator.clipboard.writeText(url); // NotAllowedError in Safari
    window.open(url, '_blank');               // Blocked (returns null) in Safari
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
- **Safe (`window.open`):** Open synchronously, navigate after resolve, close on failure:
  ```js
  button.addEventListener('click', async () => {
    const popup = window.open('', '_blank', 'noopener');
    try {
      const url = await fetchTargetUrl();
      if (popup) popup.location.href = url;
    } catch {
      popup?.close();
    }
  });
  ```
- **Repro:** `repro/w4-w5-w6-js-traps.html`.

---

### W6. Clicking `<button>`, `<a>`, or `<input type="checkbox">` does not move focus in Safari

- **Scope:** Safari on macOS and iOS (intentional WebKit behavior matching native Apple UI semantics).
- **Symptom:** Clicking a `<button>` inside a dropdown blurs the active `<input>` and drops `document.activeElement` to `document.body` (`FocusEvent.relatedTarget` is `null`). Comboboxes/menus that close on `focusout` unless focus moves inside the container close before the click fires—or cancel selection.
- **Safe:**
  - Close popovers via outside `pointerdown` (`!container.contains(e.target)`), not `focusout` alone.
  - For search/autocomplete suggestion lists, call `event.preventDefault()` on `mousedown` on the list container so clicking an option does not prematurely blur the input.
- **Repro:** `repro/w4-w5-w6-js-traps.html`.

---

### W7. WebKit ITP caps JS-set cookies and script-writable storage to 7 days (or 24 hours)

- **Scope:** All Safari / iOS WebKit (Intelligent Tracking Prevention, WebKit blog 2019–2020+).
- **Symptom:** Setting `document.cookie = 'pref=1; max-age=31536000; path=/'` persists for a year in Chrome, but WebKit silently clamps any cookie written by `document.cookie` to **7 days** (or **24 hours** when arriving via decorated cross-site links). All script-writable storage (`localStorage`, `IndexedDB`, Cache API) is purged after 7 days of site inactivity without user interaction.
- **Safe:** Issue persistent auth/session/preference cookies from a first-party HTTP `Set-Cookie` response header (without third-party CNAME cloaking), and treat `localStorage`/`IndexedDB` as a volatile cache backed by server state.

---

## Cross-Mobile Traps Most Pronounced on iOS Safari (`M1`–`M4`)

### M1. `100vh` ignores dynamic browser chrome + modal `flex` shrink & `transform` traps

- **Scope:** All mobile browsers with dynamic toolbars; most disruptive on iOS Safari.
- **Cause:** `100vh` is defined as the **large viewport height** (URL bar collapsed), not the currently visible height. When the URL bar is expanded, `100vh` + `top: 50%; transform: translateY(-50%)` pushes the modal top above the viewport and hides bottom buttons under the toolbar.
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

### M2. Scrolling collapses the URL bar and fires `window.resize`

- **Scope:** Mobile browsers with dynamic chrome (iOS Safari, Android Chrome).
- **Symptom:** A user expands a "Show more" text block and begins scrolling; the URL bar retracts, firing `window.resize`, and a naive resize listener recalculates truncation and re-collapses the content.
- **Safe:** Ignore height-only resize events:
  ```ts
  let lastWidth = window.innerWidth;
  window.addEventListener('resize', () => {
    if (window.innerWidth === lastWidth) return;
    lastWidth = window.innerWidth;
    recalculateLayout();
  });
  ```

---

### M3. `overflow-x: hidden` silently disables `position: sticky`

- **Scope:** CSS spec + WebKit/Chromium (especially common when patching `W1` horizontal overflow on iOS).
- **Cause:** Setting `overflow-x: hidden` forces `overflow-y` to compute to `auto`, turning the wrapper into a scroll container and breaking every `position: sticky` descendant inside it.
- **Safe:** Fix the actual overflowing child (`minmax(0, 1fr)`, `min-width: 0`) first. If clipping is still needed, use `overflow-x: clip` (supported since Safari 16.0), which clips visually without creating a scroll container.

---

### M4. `-webkit-text-stroke` without `paint-order` + swipe-back `bfcache` freeze

- **Text outline:** `-webkit-text-stroke` strokes centered on the glyph path; without `paint-order: stroke fill`, thick outlines cut into thin strokes (especially noticeable on CJK fonts). Where consistent cross-engine bounding boxes matter, use a 16-direction `text-shadow` outline instead.
- **Swipe-back `bfcache`:** iOS Safari aggressively restores pages from `bfcache` on edge-swipe back without re-firing `DOMContentLoaded` or `load`, leaving disabled submit buttons, open loading overlays, or closed sockets stuck. Reset transient state inside:
  ```ts
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) resetTransientUiAndConnections();
  });
  ```
  Avoid `unload` listeners, which either fail to run reliably on iOS or degrade `bfcache` behavior.
