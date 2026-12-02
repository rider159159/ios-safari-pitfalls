# Verification Blind-Spot Matrix & Telemetry Discipline

Most iOS Safari regressions ship to production not because teams skipped testing, but because the testing tool they used **cannot observe that class of failure**.

## 1. What Each Method Catches vs. Misses

| Method | Best For | Guaranteed Blind Spots |
| --- | --- | --- |
| **Chrome DevTools mobile emulation** | Basic responsive breakpoints, general DOM structure | No WebKit engine; no dynamic URL bar (`M1`, `M2`); no iOS software keyboard (`W2`); no WebKit Date/activation/focus/ITP behavior (`W4`–`W7`); no iOS-version regressions (`V1`–`V5`). |
| **Playwright WebKit** | Deterministic WebKit layout/JS differences: `W1` Grid `1fr` overflow, `W4` `Invalid Date`, `W6` button focus, `M3` `overflow-x: hidden` vs `clip`, `M1` flex-shrink width | Desktop WebKit build != branded iOS Safari; no collapsing iOS URL bar; no real software keyboard; does not reproduce iOS-version-specific compositing bugs (`V1`) or cross-site process-swap header bugs (`V2`). |
| **Built-bundle static audit** (`scripts/check-ios-traps.mjs --built`) | Catching compiled CSS `@media (width >= ...)` (`V4`), un-transpiled lookbehinds (`V5`), missing `Referrer-Policy` headers (`V2`), and high-signal source patterns (`W1`–`W7`, `M1`–`M4`) | Heuristic only; cannot confirm visual rendering, stacking contexts, or hardware-specific paint defects. |
| **Production DOM geometry probes** (RUM sampling overflow / occluded controls) | Silent layout breakage that throws zero JS errors (horizontal overflow, off-screen buttons, clipped sheets across real copy lengths) | **Paint-only bugs (`V1`)**: when layout coordinates and `elementFromPoint()` succeed but the compositor skips painting, geometry probes report everything healthy. |
| **Server / edge access logs sliced by WebKit version** | Request-level anomalies invisible in client QA—especially `V2` (`Referer` stripped to origin-only) and `V3` (UA version anomalies) | Pure UI/visual bugs that generate no distinct network signal. |
| **Real iOS hardware** | Final truth for compositing (`V1`), dynamic chrome (`M1`/`M2`), keyboard (`W2`), swipe-back `bfcache` (`M4`), and touch gestures | Cannot practically test every historical and beta iOS minor version at once. |

## 2. Production Telemetry & Sampling Rules

1. **Never pre-filter RUM/layout probes by an iOS version allowlist:**
   - Pre-filtering to "known buggy versions" guarantees you miss the next OS release's regressions (e.g., iOS 26 when your filter only watched iOS 17–18).
   - Sample across mobile/tablet traffic uniformly and **slice by parsed Safari/iOS version post-hoc** (using `V3`'s `Version/`-first parser).
2. **Include iPadOS desktop mode in mobile/Apple sampling (`W3`):**
   - A probe matching only `/iPhone|iPad/` silently drops iPadOS 13+ Safari traffic (`Macintosh` + `maxTouchPoints > 1`).
3. **Compare apples-to-apples log windows when verifying `V2` (`Referrer-Policy`):**
   - Always keep the exact same query filter and exclude pre-deploy open tabs when measuring before/after origin-only `Referer` rates.
4. **Pin dynamic text before reproducing layout bugs (`W1`):**
   - When copy comes from a CMS or backend API, freeze fixture text lengths during verification so shorter production strings do not falsely make a `1fr` overflow disappear.

## 3. Minimal Real-Device Test Fleet Policy

- Choose physical test models from **actual traffic distribution** (not whatever phone happens to be on a desk).
- Keep **at least one physical iPhone per active major iOS/Safari version** in your supported window (plus one iPad in default desktop mode).
- Test **iOS public betas** before GA release—version-pinned regressions (`V1`, `V2`, `V3`, iOS 26.0 fixed/sticky shifts) show up in beta months before they hit production traffic.
- When real-device verification on a specific iOS version is unavailable for a risky change (e.g., `sticky` inside `fixed`, keyboard overlays), **explicitly record which OS version was NOT tested** in the PR/MR description instead of claiming "Safari tested."
