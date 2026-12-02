#!/usr/bin/env node
/**
 * Zero-dependency guardrail scanner for silent iOS Safari & WebKit pitfalls.
 *
 * Scans source files, emitted production CSS/JS bundles (--built), and optionally
 * verifies HTTP Referrer-Policy headers on localhost or allowlisted hosts (--check-url).
 *
 * Node.js 18+ required.
 */

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

const SOURCE_EXTS = new Set([
  '.html', '.htm', '.vue', '.svelte', '.astro',
  '.css', '.scss', '.sass', '.less',
  '.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx',
]);

const BUILT_EXTS = new Set(['.css', '.js', '.mjs', '.cjs', '.html']);

const CSS_LIKE_EXTS = new Set(['.css', '.scss', '.sass', '.less', '.vue', '.svelte', '.astro', '.html', '.htm']);
const JS_LIKE_EXTS = new Set(['.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.vue', '.svelte', '.astro', '.html', '.htm']);
const MARKUP_EXTS = new Set(['.html', '.htm', '.vue', '.svelte', '.astro', '.jsx', '.tsx']);
const HTML_TEMPLATE_EXTS = new Set(['.html', '.htm', '.vue', '.svelte', '.astro']);

const DEFAULT_IGNORE_DIRS = new Set([
  'node_modules', 'dist', 'build', 'coverage', 'vendor', 'target', 'repro',
]);

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

export function parseSafariVersion(raw) {
  const match = String(raw || '').trim().match(/^(\d+)(?:\.(\d+))?$/);
  if (!match) {
    throw new Error(`Invalid --min-safari version "${raw}". Expected format like "16.3" or "16.4".`);
  }
  return Number(match[1]) * 100 + Number(match[2] || 0);
}

/**
 * Reference V3 parser exported for verification:
 * Gates on iOS/iPadOS first so Android WebView (Version/4.0) and macOS Safari are never misclassified.
 */
export function parseIosMajorMinor(ua, isIpadDesktop = false) {
  const str = String(ua || '');
  const isIosUa = /\b(?:iPhone|iPad|iPod)\b/.test(str);
  const isIpadDesktopUa = Boolean(isIpadDesktop && /\bMacintosh\b/.test(str));
  if (!isIosUa && !isIpadDesktopUa) return null;

  const safariVer = str.match(/\bVersion\/(\d+\.\d+)/);
  if (safariVer && /Safari\//.test(str) && !/(CriOS|FxiOS|EdgiOS|OPiOS)/.test(str)) {
    return safariVer[1];
  }
  const osVer = str.match(/\bOS (\d+)_(\d+)/);
  return osVer ? `${osVer[1]}.${osVer[2]}` : null;
}

export function isHostAllowed(hostname, env = process.env) {
  const normalized = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const denyList = (env.DENY_HOSTS || '')
    .split(',')
    .map((s) => s.trim().toLowerCase().replace(/^\[|\]$/g, ''))
    .filter(Boolean);
  if (denyList.includes(normalized)) {
    return { allowed: false, reason: `Host "${hostname}" is blocked by DENY_HOSTS.` };
  }
  if (LOCAL_HOSTS.has(hostname.toLowerCase()) || LOCAL_HOSTS.has(normalized)) {
    return { allowed: true };
  }
  const allowList = (env.ALLOWED_HOSTS || '')
    .split(',')
    .map((s) => s.trim().toLowerCase().replace(/^\[|\]$/g, ''))
    .filter(Boolean);
  if (allowList.includes(normalized)) {
    return { allowed: true };
  }
  return {
    allowed: false,
    reason: `Refusing non-local host "${hostname}". Set ALLOWED_HOSTS="${normalized}" to allow explicitly.`,
  };
}

function indexToLine(content, index) {
  let line = 1;
  for (let i = 0; i < index && i < content.length; i += 1) {
    if (content.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

function isSuppressedAtLine(lines, lineNum) {
  const marker = 'ios-safari-pitfalls-ignore';
  const current = lines[lineNum - 1] || '';
  const prev = lines[lineNum - 2] || '';
  return current.includes(marker) || prev.includes(marker);
}

/**
 * Single-pass string-aware comment masker for JS/TS/CSS/SCSS blocks.
 * Preserves quoted strings (so "image/*" or "https://..." is never corrupted)
 * while replacing real comments with spaces and preserving exact line numbers.
 */
function maskCodeComments(src, allowLineComments = true) {
  const len = src.length;
  const out = new Array(len);
  let i = 0;
  let quote = 0; // 0 = none, 34 = ", 39 = ', 96 = `

  while (i < len) {
    const ch = src.charCodeAt(i);
    if (quote !== 0) {
      out[i] = src[i];
      if (ch === 92 && i + 1 < len) { // backslash escape
        i += 1;
        out[i] = src[i];
      } else if (ch === quote) {
        quote = 0;
      } else if (ch === 10 && quote !== 96) {
        // Unterminated single/double quote cannot span lines in CSS/JS
        quote = 0;
      }
      i += 1;
      continue;
    }

    // Start of string literal
    if (ch === 34 || ch === 39 || ch === 96) {
      quote = ch;
      out[i] = src[i];
      i += 1;
      continue;
    }

    // Block comment /* ... */
    if (ch === 47 && i + 1 < len && src.charCodeAt(i + 1) === 42) {
      out[i] = ' ';
      out[i + 1] = ' ';
      i += 2;
      while (i < len) {
        if (src.charCodeAt(i) === 42 && i + 1 < len && src.charCodeAt(i + 1) === 47) {
          out[i] = ' ';
          out[i + 1] = ' ';
          i += 2;
          break;
        }
        out[i] = src.charCodeAt(i) === 10 ? '\n' : ' ';
        i += 1;
      }
      continue;
    }

    // Line comment // ...
    if (allowLineComments && ch === 47 && i + 1 < len && src.charCodeAt(i + 1) === 47) {
      while (i < len && src.charCodeAt(i) !== 10) {
        out[i] = ' ';
        i += 1;
      }
      continue;
    }

    out[i] = src[i];
    i += 1;
  }

  return out.join('');
}

/**
 * Masks comments safely across HTML/Vue/Svelte/Astro and JS/TS/CSS/SCSS files.
 * In HTML-template files, only masks HTML comments in markup and applies
 * string-aware JS/CSS comment masking strictly inside <script> and <style> blocks,
 * preventing attributes like accept="image/*" from corrupting subsequent code.
 */
export function maskComments(content, ext) {
  if (HTML_TEMPLATE_EXTS.has(ext)) {
    // 1. Mask HTML comments everywhere outside script/style (and preserve newlines)
    let out = content.replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, ' '));
    // 2. Mask JS/CSS comments strictly inside <script> and <style> blocks
    out = out.replace(/(<(script|style)\b[^>]*>)([\s\S]*?)(<\/\2>)/gi, (_, open, tag, body, close) => {
      const allowLine = tag.toLowerCase() === 'script' || /lang\s*=\s*["'](?:scss|sass|less)["']/i.test(open);
      return open + maskCodeComments(body, allowLine) + close;
    });
    return out;
  }
  const allowLine = JS_LIKE_EXTS.has(ext) || ext === '.scss' || ext === '.less';
  return maskCodeComments(content, allowLine);
}

function makeFinding({ id, severity, file, line, message, fix, built = false }) {
  return { id, severity, file, line, built, message, fix };
}

function hasUnwrappedFr(valueStr) {
  const withoutSafeMinmax = valueStr.replace(/minmax\(\s*0(?:px|%|rem|em)?\s*,\s*[^)]+\)/gi, 'SAFE_TRACK');
  return /(?:^|[\s,_(/])\d*\.?\d+fr(?=$|[\s,_)/;])/i.test(withoutSafeMinmax);
}

function findMatchingBrace(str, openBraceIdx) {
  let depth = 0;
  for (let i = openBraceIdx; i < str.length; i += 1) {
    const ch = str[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function findMatchingParen(str, openParenIdx) {
  let depth = 0;
  for (let i = openParenIdx; i < str.length; i += 1) {
    const ch = str[i];
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * Checks whether a CSS position: sticky match is directly inside an @media block
 * (e.g., responsive switch from fixed -> sticky on the same element), which is NOT
 * sticky-inside-fixed nesting.
 */
function isStickyDirectlyInMediaOverride(masked, stickyIdx) {
  let depth = 0;
  for (let i = stickyIdx - 1; i >= 0; i -= 1) {
    const ch = masked[i];
    if (ch === '}') depth += 1;
    else if (ch === '{') {
      if (depth === 0) {
        const beforeBrace = masked.slice(Math.max(0, i - 160), i);
        // Look at the selector/at-rule right before this opening brace
        const lastHeader = beforeBrace.split(/[;{}]/).pop() || '';
        return /@media\b/i.test(lastHeader);
      }
      depth -= 1;
    }
  }
  return false;
}

/**
 * Scans JS/TS content for:
 * 1. Assigned window.open(..., 'noopener' | 'noreferrer') which always returns null per HTML spec.
 * 2. await before navigator.clipboard.writeText() or window.open() in async functions,
 *    arrows (including async()=> and multiline params), TS return-typed arrows/methods,
 *    or Vue/class method shorthand (excluding nested event handler assignments).
 * 3. .then(...) callbacks calling window.open() or navigator.clipboard.writeText().
 */
function findAsyncActivationTraps(masked, lines, file) {
  if (!masked.includes('window.open') && !masked.includes('clipboard.writeText')) {
    return [];
  }
  const findings = [];

  // 1. Broken pattern: capturing handle of window.open(..., 'noopener' | 'noreferrer')
  const noopenerAssignRe = /\b(?:const|let|var)\s+\w+\s*=\s*window\.open\s*\([^;\n]{0,200}['"][^'"\n]{0,80}\b(?:noopener|noreferrer)\b[^'"\n]{0,80}['"]\s*\)/g;
  let nm;
  while ((nm = noopenerAssignRe.exec(masked)) !== null) {
    const line = indexToLine(masked, nm.index);
    if (isSuppressedAtLine(lines, line)) continue;
    findings.push(makeFinding({
      id: 'W4',
      severity: 'error',
      file,
      line,
      message: 'window.open() with "noopener" or "noreferrer" always returns null per HTML spec; subsequent popup.location navigation will never run.',
      fix: 'Call const popup = window.open("", "_blank"); without "noopener"/"noreferrer", then immediately set if (popup) popup.opener = null.',
    }));
  }

  // 2. Async blocks: async function, async()=>{, multiline params, TS return types, method shorthand
  const asyncHeaderRe = /\basync(?:\s+function\b[^{;]{0,220}|\s+\w+\s*\([^)]{0,240}\)(?:\s*:\s*[^{=;]{1,120})?|\s*\([^)]{0,240}\)(?:\s*:\s*[^={;]{1,120})?\s*=>|\s+\w+\s*=>)\s*\{/g;
  let match;
  while ((match = asyncHeaderRe.exec(masked)) !== null) {
    const startBrace = match.index + match[0].length - 1;
    const endBrace = findMatchingBrace(masked, startBrace);
    if (endBrace === -1) continue;

    const body = masked.slice(startBrace + 1, endBrace);
    const awaitMatch = /\bawait\b/.exec(body);
    if (!awaitMatch) continue;

    const afterAwaitOffset = startBrace + 1 + awaitMatch.index + awaitMatch[0].length;
    const afterAwait = body.slice(awaitMatch.index + awaitMatch[0].length);
    const restrictedRe = /\b(?:navigator\.clipboard\.writeText|window\.open)\s*\(/g;
    let callMatch;
    while ((callMatch = restrictedRe.exec(afterAwait)) !== null) {
      // Skip if this call sits inside a nested event listener/handler registered after await
      const lineStart = afterAwait.lastIndexOf('\n', callMatch.index) + 1;
      const prefixOnLine = afterAwait.slice(lineStart, callMatch.index);
      if (/(?:\.on\w+\s*=|addEventListener\s*\([^)]*,)\s*(?:async\s*)?(?:\([^)]*\)|\w+)?\s*(?:=>|function\b)/.test(prefixOnLine)) {
        continue;
      }

      const absIdx = afterAwaitOffset + callMatch.index;
      const line = indexToLine(masked, absIdx);
      if (isSuppressedAtLine(lines, line)) continue;
      const api = callMatch[0].includes('clipboard') ? 'navigator.clipboard.writeText()' : 'window.open()';
      findings.push(makeFinding({
        id: 'W4',
        severity: 'warn',
        file,
        line,
        message: `${api} called after await inside async block; Safari/WebKit drops user activation once the gesture window expires or on older iOS.`,
        fix: api.includes('clipboard')
          ? 'Call navigator.clipboard.write([new ClipboardItem({ "text/plain": blobPromise })]) synchronously inside the click handler.'
          : 'Call const popup = window.open("", "_blank"); if (popup) popup.opener = null; synchronously before await, then assign popup.location.href.',
      }));
    }
  }

  // 3. Promise .then(...) invoking window.open or navigator.clipboard.writeText
  const thenRe = /\.then\s*\(/g;
  let tm;
  while ((tm = thenRe.exec(masked)) !== null) {
    const openParen = tm.index + tm[0].length - 1;
    const closeParen = findMatchingParen(masked, openParen);
    if (closeParen === -1) continue;
    const thenBody = masked.slice(openParen + 1, closeParen);
    const restrictedRe = /\b(?:navigator\.clipboard\.writeText|window\.open)\s*\(/g;
    let cm;
    while ((cm = restrictedRe.exec(thenBody)) !== null) {
      const absIdx = openParen + 1 + cm.index;
      const line = indexToLine(masked, absIdx);
      if (isSuppressedAtLine(lines, line)) continue;
      const api = cm[0].includes('clipboard') ? 'navigator.clipboard.writeText()' : 'window.open()';
      findings.push(makeFinding({
        id: 'W4',
        severity: 'warn',
        file,
        line,
        message: `${api} called inside .then() callback; Safari/WebKit may drop user activation across async promise chains.`,
        fix: api.includes('clipboard')
          ? 'Pass the Promise directly into new ClipboardItem({ "text/plain": blobPromise }) inside a synchronous navigator.clipboard.write() call.'
          : 'Open const popup = window.open("", "_blank"); if (popup) popup.opener = null; synchronously before the Promise chain, then set popup.location.href.',
      }));
    }
  }

  return findings;
}

/**
 * Detects regex lookbehind (?<= or (?<! in JS/TS/built JS without firing on
 * ordinary prose or HTML markup.
 */
function findLookbehindTraps(masked, lines, file, built) {
  if (!masked.includes('(?<=') && !masked.includes('(?<!')) {
    return [];
  }
  const findings = [];
  const regexLiteralRe = /(?:^|[=(,:!&|?\[{;\s])\/(?![*/])(?:\\.|[^/\\\n]){0,200}\(\?<[=!](?:\\.|[^/\\\n]){0,200}\/[dgimsuvy]*/gm;
  let m;
  while ((m = regexLiteralRe.exec(masked)) !== null) {
    const line = indexToLine(masked, m.index);
    if (isSuppressedAtLine(lines, line)) continue;
    findings.push(makeFinding({
      id: 'V5',
      severity: 'error',
      file,
      line,
      built,
      message: 'Regex lookbehind ((?<= / (?<!) causes a parse-time SyntaxError on Safari <= 16.3.',
      fix: 'Rewrite using capturing groups or string operations if Safari <= 16.3 is in scope, or confirm Safari 16.4+ baseline (--min-safari 16.4).',
    }));
  }
  const regExpCtorRe = /\bnew\s+RegExp\s*\(\s*(['"`])(?:\\.|(?!\1)[^\\\n]){0,200}\(\?<[=!]/g;
  while ((m = regExpCtorRe.exec(masked)) !== null) {
    const line = indexToLine(masked, m.index);
    if (isSuppressedAtLine(lines, line)) continue;
    findings.push(makeFinding({
      id: 'V5',
      severity: 'error',
      file,
      line,
      built,
      message: 'Dynamic RegExp with lookbehind ((?<= / (?<!) throws SyntaxError on Safari <= 16.3.',
      fix: 'Rewrite without lookbehind or guard with try/catch fallback when Safari <= 16.3 is supported.',
    }));
  }
  return findings;
}

function findUnpaddedDateTraps(masked, lines, file, built) {
  if (!masked.includes('Date')) return [];
  const findings = [];
  const unpaddedDateRe = /\b(?:new\s+Date|Date\.parse)\s*\(\s*(['"`])(\d{4}-(?:\d-\d{1,2}|\d{2}-\d)(?:[T\s][^'"`]*)?)\1\s*\)/g;
  let m;
  while ((m = unpaddedDateRe.exec(masked)) !== null) {
    const line = indexToLine(masked, m.index);
    if (isSuppressedAtLine(lines, line)) continue;
    findings.push(makeFinding({
      id: 'W3',
      severity: 'error',
      file,
      line,
      built,
      message: `Unpadded date string "${m[2]}" parses as local midnight in Chrome/V8 but returns Invalid Date in WebKit <= 18.5 (verified 17.0–18.5; fixed in WebKit 26.0).`,
      fix: 'Use numeric new Date(year, monthIndex, day) (preserves local midnight) or explicit local timestamp "YYYY-MM-DDT00:00:00". Do NOT zero-pad to date-only "YYYY-MM-DD", which shifts to UTC midnight.',
    }));
  }
  return findings;
}

function firstFixedOverlayIndex(masked, isMarkup) {
  const candidates = [];
  const cssFixed = /\bposition\s*:\s*fixed\b/.exec(masked);
  if (cssFixed) candidates.push(cssFixed.index);
  const applyFixed = /@apply\b[^;\n]{0,300}\bfixed\b/.exec(masked);
  if (applyFixed) candidates.push(applyFixed.index);
  if (isMarkup) {
    const classFixed = /(?::?class|className)\s*=\s*(?:"[^">]{0,500}\bfixed\b[^">]{0,500}"|'[^'>]{0,500}\bfixed\b[^'>]{0,500}'|\{[^}>]{0,300}['"][^'"]{0,120}\bfixed\b[^'"]{0,120}['"][^}>]{0,300}\})/.exec(masked);
    if (classFixed) candidates.push(classFixed.index);
  }
  return candidates.length > 0 ? Math.min(...candidates) : -1;
}

function isCookieDeletion(expr) {
  return /\b1970\b/.test(expr) || /\bmax-age\s*=\s*(?:0|-)\b/i.test(expr) || /\bexpires\s*=\s*0\b/i.test(expr);
}

export function scanContent(content, filePath, options = {}) {
  const {
    minSafariVersion = 1604, // 16.4
    built = false,
  } = options;

  const ext = path.extname(filePath).toLowerCase();
  const lines = content.split('\n');
  const masked = built ? content : maskComments(content, ext);
  const findings = [];

  const checkLegacy163 = minSafariVersion < 1604;
  const checkPre26 = minSafariVersion < 2600;

  // V4: @media range syntax in CSS or built CSS
  if (checkLegacy163 && (CSS_LIKE_EXTS.has(ext) || (built && ext === '.css'))) {
    const mediaRangeRe = /@media\b[^{;]*\(\s*(?:(?:width|height|inline-size|block-size|aspect-ratio)\s*(?:>=|<=|>|<)|[\d.]+\s*(?:px|em|rem|vw|vh)\s*(?:>=|<=|>|<)\s*(?:width|height|inline-size|block-size))/gi;
    let m;
    while ((m = mediaRangeRe.exec(masked)) !== null) {
      const line = indexToLine(masked, m.index);
      if (isSuppressedAtLine(lines, line)) continue;
      findings.push(makeFinding({
        id: 'V4',
        severity: 'error',
        file: filePath,
        line,
        built,
        message: 'CSS Media Queries Level 4 range syntax (@media (width >= ...)) is ignored completely by Safari <= 16.3.',
        fix: 'Confirm Safari 16.4+ baseline (--min-safari 16.4; required by Tailwind CSS v4 across multiple features) or downgrade CSS syntax if targeting <= 16.3.',
      }));
    }
  }

  // V5: Regex lookbehind in JS/TS or built JS
  if (checkLegacy163 && (JS_LIKE_EXTS.has(ext) || (built && ['.js', '.mjs', '.cjs'].includes(ext)))) {
    findings.push(...findLookbehindTraps(masked, lines, filePath, built));
  }

  // W3: Unpadded new Date('2026-3-5') in BOTH source JS/TS and built JS bundles
  if (checkPre26 && (JS_LIKE_EXTS.has(ext) || (built && ['.js', '.mjs', '.cjs'].includes(ext)))) {
    findings.push(...findUnpaddedDateTraps(masked, lines, filePath, built));
  }

  if (built) {
    return findings;
  }

  // V1: sticky inside fixed overlay (avoid false positives when sticky precedes fixed in markup or is an @media override on same selector)
  if ((MARKUP_EXTS.has(ext) || CSS_LIKE_EXTS.has(ext)) && masked.includes('sticky')) {
    const firstFixedIdx = firstFixedOverlayIndex(masked, MARKUP_EXTS.has(ext));
    if (firstFixedIdx !== -1) {
      const stickyRe = /\bposition\s*:\s*sticky\b|@apply\b[^;\n]{0,300}\bsticky\b|(?::?class|className)\s*=\s*["'][^"'>]{0,500}\bsticky\b[^"'>]{0,500}["']/g;
      let m;
      while ((m = stickyRe.exec(masked)) !== null) {
        // In markup, a sticky header appearing BEFORE any fixed dropdown cannot be inside that fixed container
        if (MARKUP_EXTS.has(ext) && m.index < firstFixedIdx) continue;
        // In CSS/SCSS, @media (...) { position: sticky; } inside a fixed rule switches the same element responsively
        if (m[0].startsWith('position') && isStickyDirectlyInMediaOverride(masked, m.index)) continue;
        const line = indexToLine(masked, m.index);
        if (isSuppressedAtLine(lines, line)) continue;
        findings.push(makeFinding({
          id: 'V1',
          severity: 'warn',
          file: filePath,
          line,
          message: 'sticky element appears after fixed positioning; iOS 26 WebKit can fail to paint sticky inside fixed overlays after deep scroll (DOM geometry checks still report visible).',
          fix: 'If an inner body container scrolls, replace sticky with relative (and shrink-0 in flex-col). Otherwise verify on real iOS 26 after deep background scroll.',
        }));
      }
    }
  }

  // V3: UA parsing matching OS X_Y without Version/ check
  if (JS_LIKE_EXTS.has(ext)) {
    const uaOsRe = /(?:CPU\s*(?:\(\?:)?iPhone\s*\)?\s*OS|\\bOS\s+|OS\s*\(\\d\+\)_|OS\s+\(\\d\+\)_)/g;
    if (!/\bVersion\\\//.test(masked) && !/Version\//.test(masked)) {
      let m;
      while ((m = uaOsRe.exec(masked)) !== null) {
        const line = indexToLine(masked, m.index);
        if (isSuppressedAtLine(lines, line)) continue;
        findings.push(makeFinding({
          id: 'V3',
          severity: 'warn',
          file: filePath,
          line,
          message: 'iOS UA version parsing relies on OS token without checking Version/; Safari on iOS 26+ freezes OS to 18_x.',
          fix: 'Gate on iOS device first (so Android WebView and macOS Safari are excluded), then read Version/(\\d+\\.\\d+) for Safari and fall back to OS token.',
        }));
      }
    }
  }

  // W1: interactive-widget meta (warn: supported in Safari 27.3 beta, not stable) & visualViewport resize without scroll
  if (MARKUP_EXTS.has(ext)) {
    const iwRe = /<meta\b[^>]*name\s*=\s*["']viewport["'][^>]*interactive-widget\s*=/gi;
    let m;
    while ((m = iwRe.exec(masked)) !== null) {
      const line = indexToLine(masked, m.index);
      if (isSuppressedAtLine(lines, line)) continue;
      findings.push(makeFinding({
        id: 'W1',
        severity: 'warn',
        file: filePath,
        line,
        message: 'viewport interactive-widget is not yet supported in stable iOS Safari (supported in Safari 27.3 beta; WebKit Bug 259770).',
        fix: 'Pair with a window.visualViewport fallback (listening to both resize and scroll, ignoring scale !== 1 and small deltas) for stable iOS releases.',
      }));
    }
  }

  if (JS_LIKE_EXTS.has(ext) && /\bvisualViewport\b/.test(masked)) {
    const aliasMatch = masked.match(/\b(?:const|let|var)\s+(\w+)\s*=\s*(?:window\.)?visualViewport\b/);
    const vvIdent = aliasMatch ? `(?:visualViewport|${aliasMatch[1]})` : 'visualViewport';
    const vvResizeRe = new RegExp(`\\b${vvIdent}\\??\\.addEventListener\\s*\\(\\s*['"]resize['"]`, 'g');
    const vvScrollRe = new RegExp(`\\b${vvIdent}\\??\\.(?:addEventListener\\s*\\(\\s*['"]scroll['"]|onscroll\\b)`);
    const hasVvScroll = vvScrollRe.test(masked) || /for\s*\([^)]*['"]scroll['"][^)]*\)/.test(masked);
    if (!hasVvScroll) {
      let m;
      while ((m = vvResizeRe.exec(masked)) !== null) {
        const line = indexToLine(masked, m.index);
        if (isSuppressedAtLine(lines, line)) continue;
        findings.push(makeFinding({
          id: 'W1',
          severity: 'warn',
          file: filePath,
          line,
          message: 'visualViewport listens to resize without scroll; iOS Safari sometimes emits only scroll when the virtual keyboard moves.',
          fix: 'Attach the handler to both visualViewport resize and scroll events, and ignore scale !== 1 (pinch-zoom).',
        }));
      }
    }
  }

  // W2: iPhone + iPad UA check (any order, regex or .includes) missing maxTouchPoints
  if (JS_LIKE_EXTS.has(ext) && /iphone/i.test(masked) && /ipad/i.test(masked) && !/\bmaxTouchPoints\b/.test(masked)) {
    const iosRegexRe = /\/(?![*/])(?:\\.|[^/\n]){1,120}\//g;
    let m;
    while ((m = iosRegexRe.exec(masked)) !== null) {
      const lit = m[0];
      if (/iphone/i.test(lit) && /ipad/i.test(lit)) {
        const line = indexToLine(masked, m.index);
        if (isSuppressedAtLine(lines, line)) continue;
        findings.push(makeFinding({
          id: 'W2',
          severity: 'warn',
          file: filePath,
          line,
          message: 'iOS UA regex matches iPhone/iPad without checking maxTouchPoints; iPadOS 13+ desktop mode reports Macintosh.',
          fix: 'Include (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) so iPadOS traffic and telemetry are not missed.',
        }));
      }
    }
    const includesIphoneRe = /\.(?:includes|indexOf)\s*\(\s*['"]iPhone['"]\s*\)/g;
    if (/\.(?:includes|indexOf)\s*\(\s*['"]iPad['"]\s*\)/.test(masked)) {
      while ((m = includesIphoneRe.exec(masked)) !== null) {
        const line = indexToLine(masked, m.index);
        if (isSuppressedAtLine(lines, line)) continue;
        findings.push(makeFinding({
          id: 'W2',
          severity: 'warn',
          file: filePath,
          line,
          message: 'iOS UA string check tests iPhone/iPad without checking maxTouchPoints; iPadOS 13+ desktop mode reports Macintosh.',
          fix: 'Include (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) so iPadOS traffic and telemetry are not missed.',
        }));
      }
    }
  }

  // W4: Broken window.open(..., 'noopener'|'noreferrer') handle + async user activation traps
  if (JS_LIKE_EXTS.has(ext)) {
    findings.push(...findAsyncActivationTraps(masked, lines, filePath));
  }

  // W6: document.cookie with >7d max-age, dynamic max-age/expires, or cookie-builder variable (excluding cookie deletions like 1970 / max-age=0)
  if (JS_LIKE_EXTS.has(ext) && masked.includes('document.cookie')) {
    const cookieAssignRe = /\bdocument\.cookie\s*=\s*([^\n]+)/g;
    let m;
    while ((m = cookieAssignRe.exec(masked)) !== null) {
      const rhs = m[1].trim();
      if (isCookieDeletion(rhs)) continue;

      const line = indexToLine(masked, m.index);
      if (isSuppressedAtLine(lines, line)) continue;

      const maxAgeLit = rhs.match(/\bmax-age\s*=\s*(\d+)/i);
      if (maxAgeLit) {
        const seconds = Number(maxAgeLit[1]);
        if (seconds > 604800) {
          findings.push(makeFinding({
            id: 'W6',
            severity: 'warn',
            file: filePath,
            line,
            message: `document.cookie sets max-age=${seconds}s (> 7 days); WebKit ITP caps JS-set cookies to a maximum of 7 days (24h after cross-site link decoration).`,
            fix: 'Issue long-lived cookies via first-party HTTP Set-Cookie response headers instead of document.cookie.',
          }));
        }
        continue;
      }

      if (/\bmax-age\s*=\s*\$\{|\bexpires\s*=/i.test(rhs)) {
        findings.push(makeFinding({
          id: 'W6',
          severity: 'warn',
          file: filePath,
          line,
          message: 'document.cookie sets dynamic max-age or expires; WebKit ITP caps JS-set cookies to 7 days max (24h with cross-site link decoration).',
          fix: 'If > 7 days persistence is required, issue the cookie via first-party HTTP Set-Cookie instead of document.cookie.',
        }));
        continue;
      }

      // Variable assignment pattern: e.g. cookieString += `expires=...`; document.cookie = cookieString;
      const varMatch = rhs.match(/^(\w+)\b/);
      if (varMatch) {
        const varName = varMatch[1];
        const lookback = masked.slice(Math.max(0, m.index - 600), m.index);
        const varBuilderRe = new RegExp(`\\b${varName}\\s*(?:\\+=|=)[^\\n]{0,220}(?:\\bexpires\\s*=|\\bmax-age\\s*=)`, 'i');
        const builderMatch = lookback.match(varBuilderRe);
        if (builderMatch && !isCookieDeletion(builderMatch[0])) {
          findings.push(makeFinding({
            id: 'W6',
            severity: 'warn',
            file: filePath,
            line,
            message: `document.cookie assigns "${varName}" containing expires/max-age; WebKit ITP caps JS-set cookies to 7 days max (24h with cross-site link decoration).`,
            fix: 'If > 7 days persistence is required, issue the cookie via first-party HTTP Set-Cookie instead of document.cookie.',
          }));
        }
      }
    }
  }

  // M1: 100vh / h-screen paired with real fixed positioning (@apply, CSS, static/bound class) or vertical-center translate
  if ((CSS_LIKE_EXTS.has(ext) || MARKUP_EXTS.has(ext)) && (masked.includes('100vh') || masked.includes('h-screen'))) {
    const hasOverlayOrCenterTransform = firstFixedOverlayIndex(masked, MARKUP_EXTS.has(ext)) !== -1
      || /\btranslateY\s*\(\s*-50%|\btranslate\s*\([^)]{0,40},-50%|-translate-y-1\/2/.test(masked);
    if (hasOverlayOrCenterTransform) {
      const vhRe = /(?:(?:height|min-height|max-height)\s*:\s*100vh\b|@apply\b[^;\n]{0,300}\b(?:min-)?h-screen\b|(?::?class|className)\s*=\s*(?:"[^">]{0,500}\b(?:min-)?h-screen\b[^">]{0,500}"|'[^'>]{0,500}\b(?:min-)?h-screen\b[^'>]{0,500}'|\{[^}>]{0,300}['"][^'"]{0,120}\b(?:min-)?h-screen\b[^'"]{0,120}['"][^}>]{0,300}\}))/gi;
      let m;
      while ((m = vhRe.exec(masked)) !== null) {
        const line = indexToLine(masked, m.index);
        if (isSuppressedAtLine(lines, line)) continue;
        findings.push(makeFinding({
          id: 'M1',
          severity: 'warn',
          file: filePath,
          line,
          message: '100vh / h-screen in a fixed or centered overlay reflects collapsed-toolbar height and clips headers/CTAs on iOS Safari.',
          fix: 'Use position: fixed; inset: 0 for backdrops and dvh/svh for panel heights (with explicit width: 100% on flex-centered panels).',
        }));
      }
    }
  }

  // M2: window.addEventListener('resize', ...) inspecting callback body (not masked by unrelated file-level innerWidth)
  if (JS_LIKE_EXTS.has(ext) && masked.includes('resize')) {
    const resizeCallRe = /\bwindow\.addEventListener\s*\(\s*['"]resize['"]\s*,/g;
    let m;
    while ((m = resizeCallRe.exec(masked)) !== null) {
      const openParen = masked.indexOf('(', m.index);
      const closeParen = openParen !== -1 ? findMatchingParen(masked, openParen) : -1;
      const callSlice = closeParen !== -1 ? masked.slice(openParen, closeParen + 1) : masked.slice(m.index, m.index + 200);
      const isInlineCallback = /=>|\bfunction\b/.test(callSlice);
      const guarded = isInlineCallback
        ? /\b(?:innerWidth|clientWidth|matchMedia|visualViewport)\b/.test(callSlice)
        : /\b(?:innerWidth|clientWidth|matchMedia|visualViewport)\b/.test(masked);
      if (guarded) continue;
      const line = indexToLine(masked, m.index);
      if (isSuppressedAtLine(lines, line)) continue;
      findings.push(makeFinding({
        id: 'M2',
        severity: 'warn',
        file: filePath,
        line,
        message: 'window resize listener has no innerWidth guard; scrolling collapses the mobile URL bar and fires height-only resize ticks.',
        fix: 'For width-driven logic (truncation/collapse), ignore height-only resize by comparing window.innerWidth; keep height updates if the component genuinely depends on height.',
      }));
    }
  }

  // M3: overflow-x: hidden co-located with sticky (affects both Chromium and WebKit)
  if ((CSS_LIKE_EXTS.has(ext) || MARKUP_EXTS.has(ext)) && masked.includes('sticky') && masked.includes('overflow-x')) {
    const hasSticky = /\bposition\s*:\s*sticky\b|@apply\b[^;\n]{0,300}\bsticky\b|(?::?class|className)\s*=\s*["'][^"'>]{0,500}\bsticky\b/.test(masked);
    if (hasSticky) {
      const overflowXHiddenRe = /\boverflow-x\s*:\s*hidden\b|@apply\b[^;\n]{0,300}\boverflow-x-hidden\b|(?::?class|className)\s*=\s*["'][^"'>]{0,500}\boverflow-x-hidden\b[^"'>]{0,500}["']/gi;
      let m;
      while ((m = overflowXHiddenRe.exec(masked)) !== null) {
        const line = indexToLine(masked, m.index);
        if (isSuppressedAtLine(lines, line)) continue;
        findings.push(makeFinding({
          id: 'M3',
          severity: 'warn',
          file: filePath,
          line,
          message: 'overflow-x: hidden co-located with sticky; if it wraps a sticky descendant, overflow-y implicitly becomes auto and disables sticky in both Chromium and WebKit.',
          fix: 'Fix the overflowing child (minmax(0, 1fr) / min-width: 0) or replace with overflow-x: clip (Safari 16.0+).',
        }));
      }
    }
  }

  // M4: Bare 1fr in CSS grid-template-columns or Tailwind grid-cols-[...] (affects both Chromium and WebKit)
  if ((CSS_LIKE_EXTS.has(ext) || MARKUP_EXTS.has(ext)) && (masked.includes('grid-template-columns') || masked.includes('grid-cols-['))) {
    const gridPropRe = /grid-template-columns\s*:\s*([^;{}]+)/gi;
    let m;
    while ((m = gridPropRe.exec(masked)) !== null) {
      if (!hasUnwrappedFr(m[1])) continue;
      const line = indexToLine(masked, m.index);
      if (isSuppressedAtLine(lines, line)) continue;
      findings.push(makeFinding({
        id: 'M4',
        severity: 'warn',
        file: filePath,
        line,
        message: 'Bare fr track in grid-template-columns expands to intrinsic content width (in both Chromium and WebKit), causing horizontal overflow on narrow screens.',
        fix: 'Wrap fr tracks in minmax(0, 1fr) and ensure flex/grid children set min-width: 0.',
      }));
    }

    const twGridRe = /\bgrid-cols-\[([^\]]+)\]/g;
    while ((m = twGridRe.exec(masked)) !== null) {
      if (!hasUnwrappedFr(m[1])) continue;
      const line = indexToLine(masked, m.index);
      if (isSuppressedAtLine(lines, line)) continue;
      findings.push(makeFinding({
        id: 'M4',
        severity: 'warn',
        file: filePath,
        line,
        message: 'Tailwind arbitrary grid-cols-[...fr...] uses bare fr; long unwrapped strings can overflow narrow mobile viewports in Chromium and WebKit.',
        fix: 'Replace bare 1fr with minmax(0,1fr) (e.g., grid-cols-[minmax(0,1fr)_auto]).',
      }));
    }
  }

  // M5: -webkit-text-stroke without paint-order; unload listener harming bfcache
  if (CSS_LIKE_EXTS.has(ext) && /-webkit-text-stroke\b/i.test(masked) && !/\bpaint-order\b/i.test(masked)) {
    const strokeRe = /-webkit-text-stroke\b/gi;
    let m;
    while ((m = strokeRe.exec(masked)) !== null) {
      const line = indexToLine(masked, m.index);
      if (isSuppressedAtLine(lines, line)) continue;
      findings.push(makeFinding({
        id: 'M5',
        severity: 'warn',
        file: filePath,
        line,
        message: '-webkit-text-stroke paints centered on glyph paths and eats thin strokes where paint-order is missing.',
        fix: 'Add paint-order: stroke fill (supported since iOS Safari 11) or use a multi-directional text-shadow ring for identical cross-engine bounding boxes.',
      }));
    }
  }

  if (JS_LIKE_EXTS.has(ext) && masked.includes('unload')) {
    const unloadRe = /\baddEventListener\s*\(\s*['"]unload['"]/g;
    let m;
    while ((m = unloadRe.exec(masked)) !== null) {
      const line = indexToLine(masked, m.index);
      if (isSuppressedAtLine(lines, line)) continue;
      findings.push(makeFinding({
        id: 'M5',
        severity: 'warn',
        file: filePath,
        line,
        message: 'unload event listener is unreliable on iOS Safari and conflicts with bfcache lifecycle.',
        fix: 'Use pagehide for teardown and pageshow (checking event.persisted) to reset UI/connections after swipe-back.',
      }));
    }
  }

  const seen = new Set();
  return findings.filter((f) => {
    const key = `${f.id}:${f.file}:${f.line}:${f.built}:${f.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function collectFiles(targetPath, { built = false, maxFiles = 5000, maxBytes = 2_000_000 } = {}) {
  const allowedExts = built ? BUILT_EXTS : SOURCE_EXTS;
  const resolved = path.resolve(targetPath);
  const files = [];
  const skipped = { large: 0, limit: 0, error: 0 };

  if (!fs.existsSync(resolved)) {
    throw new Error(`Target path does not exist: ${targetPath}`);
  }

  const stat = fs.statSync(resolved);
  if (stat.isFile()) {
    if (allowedExts.has(path.extname(resolved).toLowerCase())) {
      if (stat.size <= maxBytes) files.push(resolved);
      else skipped.large += 1;
    }
    return { files, skipped };
  }

  function walk(dir) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      skipped.error += 1;
      return;
    }
    for (const entry of entries) {
      if (files.length >= maxFiles) {
        skipped.limit += 1;
        return;
      }
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === '.git') continue;
        if (!built) {
          if (DEFAULT_IGNORE_DIRS.has(entry.name)) continue;
          if (entry.name.startsWith('.') && entry.name !== '.well-known') continue;
        }
        walk(full);
      } else if (entry.isFile()) {
        if (!allowedExts.has(path.extname(entry.name).toLowerCase())) continue;
        try {
          const st = fs.statSync(full);
          if (st.size > maxBytes) {
            skipped.large += 1;
            continue;
          }
          files.push(full);
        } catch {
          skipped.error += 1;
        }
      }
    }
  }

  walk(resolved);
  return { files, skipped };
}

export async function checkUrlReferrerPolicy(rawUrl, { env = process.env, fetchImpl = fetch, timeoutMs = 10_000 } = {}) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid --check-url "${rawUrl}".`);
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error(`Unsupported protocol "${parsed.protocol}" for --check-url.`);
  }
  const guard = isHostAllowed(parsed.hostname, env);
  if (!guard.allowed) {
    throw new Error(guard.reason);
  }

  const res = await fetchImpl(parsed.toString(), {
    method: 'GET',
    redirect: 'follow',
    signal: AbortSignal.timeout(timeoutMs),
  });

  const policy = res.headers.get('referrer-policy');
  const findings = [];
  if (!policy) {
    findings.push(makeFinding({
      id: 'V2',
      severity: 'error',
      file: parsed.toString(),
      line: 0,
      message: 'HTTP response is missing explicit Referrer-Policy header; WebKit 26.x can inherit a stricter policy from the previous cross-site page (WebKit Bug 309645; fixed in Safari 27).',
      fix: 'Send "Referrer-Policy: strict-origin-when-cross-origin" on HTML document responses and pass referrerPolicy explicitly on same-origin fetch().',
    }));
  } else {
    const normalized = policy.trim().toLowerCase();
    const restrictive = new Set(['no-referrer', 'origin', 'origin-when-cross-origin', 'strict-origin']);
    if (restrictive.has(normalized)) {
      findings.push(makeFinding({
        id: 'V2',
        severity: 'warn',
        file: parsed.toString(),
        line: 0,
        message: `Referrer-Policy is "${policy.trim()}", which strips paths from same-origin Referer headers (verify this does not break Referer-based security checks).`,
        fix: 'Use "strict-origin-when-cross-origin" if same-origin API requests require full-path Referer.',
      }));
    }
  }
  return { url: parsed.toString(), status: res.status, referrerPolicy: policy, findings };
}

export function parseArgs(argv) {
  const args = {
    targets: [],
    built: [],
    checkUrls: [],
    minSafari: '16.4',
    json: false,
    failOn: 'error',
    maxFiles: 5000,
    maxBytes: 2_000_000,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const tok = argv[i];
    if (tok === '--help' || tok === '-h') args.help = true;
    else if (tok === '--json') args.json = true;
    else if (tok === '--built') args.built.push(argv[++i]);
    else if (tok === '--check-url') args.checkUrls.push(argv[++i]);
    else if (tok === '--min-safari') args.minSafari = argv[++i];
    else if (tok === '--fail-on') args.failOn = argv[++i];
    else if (tok === '--max-files') args.maxFiles = Number(argv[++i]);
    else if (tok === '--max-bytes') args.maxBytes = Number(argv[++i]);
    else if (tok.startsWith('-')) throw new Error(`Unknown option: ${tok}`);
    else args.targets.push(tok);
  }

  if (!['error', 'warn', 'never'].includes(args.failOn)) {
    throw new Error(`Invalid --fail-on "${args.failOn}". Use error, warn, or never.`);
  }
  if (!args.help && args.targets.length === 0 && args.built.length === 0 && args.checkUrls.length === 0) {
    args.targets.push('.');
  }
  return args;
}

function printHelp() {
  console.log(`Usage: node <skill-dir>/scripts/check-ios-traps.mjs [paths...] [options]

Options:
  --built <dir>          Scan emitted production CSS/JS bundles for V4 (@media range), V5 (lookbehind), & W3 (unpadded Date)
  --min-safari <X.Y>     Minimum supported Safari version (default: 16.4; < 16.4 enables V4/V5 errors)
  --check-url <url>      Verify HTTP Referrer-Policy header (V2). Localhost-only unless ALLOWED_HOSTS is set
  --fail-on <level>      Exit 1 on: error (default; also fails on incomplete scan), warn, or never
  --json                 Output machine-readable JSON report
  --max-files <n>        Max files scanned per target (default: 5000)
  --max-bytes <n>        Max bytes per file (default: 2000000)
  -h, --help             Show this help`);
}

export async function runCli(argv = process.argv.slice(2), env = process.env, { log = console.log } = {}) {
  const args = parseArgs(argv);
  if (args.help) {
    printHelp();
    return 0;
  }

  const minSafariVersion = parseSafariVersion(args.minSafari);
  const allFindings = [];
  let scannedFiles = 0;
  const totalSkipped = { large: 0, limit: 0, error: 0 };

  for (const target of args.targets) {
    const { files, skipped } = collectFiles(target, { built: false, maxFiles: args.maxFiles, maxBytes: args.maxBytes });
    totalSkipped.large += skipped.large;
    totalSkipped.limit += skipped.limit;
    totalSkipped.error += skipped.error;
    for (const file of files) {
      scannedFiles += 1;
      const content = fs.readFileSync(file, 'utf8');
      const rel = path.relative(process.cwd(), file) || file;
      allFindings.push(...scanContent(content, rel, { minSafariVersion, built: false }));
    }
  }

  for (const builtTarget of args.built) {
    const { files, skipped } = collectFiles(builtTarget, { built: true, maxFiles: args.maxFiles, maxBytes: args.maxBytes });
    totalSkipped.large += skipped.large;
    totalSkipped.limit += skipped.limit;
    totalSkipped.error += skipped.error;
    for (const file of files) {
      scannedFiles += 1;
      const content = fs.readFileSync(file, 'utf8');
      const rel = path.relative(process.cwd(), file) || file;
      allFindings.push(...scanContent(content, rel, { minSafariVersion, built: true }));
    }
  }

  const urlChecks = [];
  for (const url of args.checkUrls) {
    const result = await checkUrlReferrerPolicy(url, { env });
    urlChecks.push({ url: result.url, status: result.status, referrerPolicy: result.referrerPolicy });
    allFindings.push(...result.findings);
  }

  const counts = { error: 0, warn: 0 };
  for (const f of allFindings) counts[f.severity] = (counts[f.severity] || 0) + 1;
  const incomplete = totalSkipped.large > 0 || totalSkipped.limit > 0 || totalSkipped.error > 0;

  if (args.json) {
    log(JSON.stringify({
      minSafari: args.minSafari,
      scannedFiles,
      incomplete,
      skipped: totalSkipped,
      urlChecks,
      counts,
      findings: allFindings,
    }, null, 2));
  } else {
    log(`iOS Safari Silent Pitfalls scan | min-safari=${args.minSafari} | files=${scannedFiles} | urls=${urlChecks.length}`);
    for (const u of urlChecks) {
      log(`  [URL] ${u.url} -> HTTP ${u.status} | Referrer-Policy: ${u.referrerPolicy || '(missing)'}`);
    }
    if (incomplete) {
      log(`  [INCOMPLETE] Scan skipped files (max-files-hit=${totalSkipped.limit}, oversized=${totalSkipped.large}, read-errors=${totalSkipped.error}). Exiting non-zero unless --fail-on never.`);
    }
    if (allFindings.length === 0) {
      if (incomplete) {
        log('  [WARN] 0 findings in scanned subset, but some files were skipped.');
      } else {
        log('  [OK] No guarded silent traps detected.');
      }
    } else {
      for (const f of allFindings) {
        const loc = f.line > 0 ? `${f.file}:${f.line}` : f.file;
        const tag = f.built ? `${f.id}/built` : f.id;
        log(`  [${f.severity.toUpperCase()}] (${tag}) ${loc}`);
        log(`    ${f.message}`);
        log(`    Fix: ${f.fix}`);
      }
    }
    log(`Summary: ${counts.error} error(s), ${counts.warn} warning(s)${incomplete ? ' [INCOMPLETE]' : ''}`);
  }

  if (args.failOn === 'never') return 0;
  if (incomplete) return 1;
  if (args.failOn === 'error' && counts.error > 0) return 1;
  if (args.failOn === 'warn' && (counts.error > 0 || counts.warn > 0)) return 1;
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  runCli().then((code) => {
    process.exitCode = code;
  }).catch((err) => {
    console.error(`Error: ${err.message}`);
    process.exitCode = 2;
  });
}
