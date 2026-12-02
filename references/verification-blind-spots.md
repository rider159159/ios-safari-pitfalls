# Verification Blind-Spot Matrix & Telemetry Discipline

Most iOS Safari regressions ship to production not because teams skipped testing, but because the testing tool they used **cannot observe that class of failure**.

## 1. What Each Method Catches vs. Misses

| Method | Best For | Guaranteed Blind Spots |
| --- | --- | --- |
| **Chrome DevTools mobile emulation** | Basic responsive breakpoints, cross-browser layout traps (`M3`, `M4`) | No WebKit engine; no dynamic URL bar (`M1`, `M2`); no iOS software keyboard (`W1`); no WebKit Date/activation/focus/ITP behavior (`W3`–`W6`); no iOS-version regressions (`V1`–`V5`). |
| **Linux Playwright WebKit** | Deterministic layout/CSS checks (`M3` sticky clip, `M4` grid `1fr` overflow, `M1` flex-shrink width), and `W3` (`new Date('2026-3-5')`) **only when pinned to WebKit 17.0–18.5** | Desktop Linux WebKit build != branded iOS Safari; no collapsing iOS URL bar (`M1`/`M2`); no real software keyboard (`W1`); does not reproduce iOS-version compositing bugs (`V1`), cross-site process-swap header bugs (`V2`), **`W5` macOS/iOS button-click focus**, `W4` popup blocking (Playwright never blocks popups), or **`W3` on recent WebKit**. |
| **Compatibility toolchain** (`eslint-plugin-compat`, `es-check`, Stylelint compat + `browserslist`) | Catching unsupported newer JS/CSS syntax and Web APIs (`Set.union`, RegExp `v`, CSS nesting, `Object.groupBy`, `anchor-name`, `requestIdleCallback`) | Static plugins can miss newer prototype methods (e.g., `Set.prototype.union`); cannot catch valid syntax with divergent WebKit behavior (`V1`–`V3`, `W1`–`W6`, `M1`–`M5`). |
| **Guardrail scan** (`check-ios-traps.mjs`) | Source paths: known trap patterns. `--built`: only compiled `@media (width >= ...)` (`V4`), lookbehinds (`V5`), and literal unpadded dates (`W3`). `--check-url`: missing `Referrer-Policy` (`V2`) | Pattern matching only: no rendering, no nesting across components or CSS files, no `W5` check. `[OK]` is not proof. Incomplete or empty scans exit non-zero. |
| **Production DOM geometry probes** (RUM sampling overflow / occluded controls) | Silent layout breakage that throws zero JS errors (horizontal overflow, off-screen buttons, clipped sheets across real copy lengths) | **Paint-only bugs (`V1`)**: when layout coordinates and `elementFromPoint()` succeed but the compositor skips painting, geometry probes report everything healthy. |
| **Server / edge access logs sliced by WebKit version** | Request-level anomalies invisible in client QA—especially `V2` (`Referer` stripped to origin-only) and `V3` (UA version anomalies) | Pure UI/visual bugs that generate no distinct network signal. |
| **Real iOS hardware** | Final truth for compositing (`V1`), dynamic chrome (`M1`/`M2`), keyboard (`W1`), Safari button focus (`W5`), swipe-back `bfcache` (`M5`), and touch gestures | Cannot practically test every historical and beta iOS minor version at once. *(Note: serve `repro/` over **HTTPS** when testing Clipboard API on a real iPhone over LAN.)* |

## 2. Production Telemetry & Sampling Rules

1. **Never pre-filter RUM/layout probes by an iOS version allowlist:**
   - Pre-filtering to "known buggy versions" guarantees you miss the next OS release's regressions (e.g., iOS 26 when your filter only watched iOS 17–18).
   - Sample across mobile/tablet traffic uniformly and **slice by parsed Safari/iOS version post-hoc** (using `V3`'s iOS-gated, `Version/`-first parser).
2. **Include iPadOS desktop mode in mobile/Apple sampling (`W2`):**
   - A probe matching only `/iPhone|iPad/` silently drops iPadOS 13+ Safari traffic (`Macintosh` + `maxTouchPoints > 1`).
3. **Compare apples-to-apples log windows when verifying `V2` (`Referrer-Policy`):**
   - Always keep the exact same query filter and exclude pre-deploy open tabs when measuring before/after origin-only `Referer` rates.
4. **Pin dynamic text before reproducing layout bugs (`M4`):**
   - When copy comes from a CMS or backend API, freeze fixture text lengths during verification so shorter production strings do not falsely make a `1fr` overflow disappear.

## 3. Minimal Real-Device Test Fleet Policy

- Choose physical test models from **actual traffic distribution** (not whatever phone happens to be on a desk).
- Keep **at least one physical iPhone per active major iOS/Safari version** in your supported window (plus one iPad in default desktop mode).
- Test **iOS public betas** before GA release—version-pinned regressions (`V1`, `V2`, `V3`) show up in beta months before they hit production traffic.
- When real-device verification on a specific iOS version is unavailable for a risky change (e.g., `sticky` inside `fixed`, keyboard overlays, Safari button-focus dropdowns), **explicitly record which OS version was NOT tested** in the PR/MR description instead of claiming "Safari tested."
