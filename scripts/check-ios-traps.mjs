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

const REGEX_PREV_WORDS = new Set([
  'return', 'typeof', 'case', 'in', 'of', 'delete', 'void', 'throw', 'new', 'else', 'do', 'await', 'yield',
]);

function skipSpaceBack(code, from) {
  let i = from;
  while (i >= 0 && /\s/.test(code[i])) i -= 1;
  return i;
}

function wordEndingAt(code, end) {
  let start = end;
  while (start >= 0 && /[\w$]/.test(code[start])) start -= 1;
  return { word: code.slice(start + 1, end + 1), start: start + 1 };
}

/**
 * Masks source without changing its length or line breaks. Returns two views:
 * - masked: comments blanked, strings and regex literals kept
 * - code:   comments, string text, and regex literals blanked (safe for bracket matching)
 */
function maskSource(src, { js, lineComments, jsx = false }) {
  const masked = src.split('');
  const code = src.split('');
  const blank = (arr, from, to) => {
    for (let k = from; k < to; k += 1) if (src[k] !== '\n') arr[k] = ' ';
  };
  const readTemplate = (from) => {
    let k = from;
    while (k < src.length) {
      if (src[k] === '\\') k += 2;
      else if (src[k] === '`') return { end: k + 1, open: false };
      else if (src[k] === '$' && src[k + 1] === '{') return { end: k + 2, open: true };
      else k += 1;
    }
    return { end: src.length, open: false };
  };
  const readRegex = (from) => {
    let inClass = false;
    for (let k = from + 1; k < src.length && src[k] !== '\n'; k += 1) {
      if (src[k] === '\\') k += 1;
      else if (src[k] === '[') inClass = true;
      else if (src[k] === ']') inClass = false;
      else if (src[k] === '/' && !inClass) return k + 1;
    }
    return -1;
  };
  const regexCanStart = (last) => {
    if (last < 0) return true;
    const ch = src[last];
    if ('(,=:[!&|?{;+-*%~^'.includes(ch)) return true;
    if (ch === '>' && src[last - 1] === '=') return true;
    return /[\w$]/.test(ch) && REGEX_PREV_WORDS.has(wordEndingAt(src, last).word);
  };

  const templateStack = [];
  const regexes = [];
  let braceDepth = 0;
  let last = -1; // last significant character outside comments
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    const next = src[i + 1];

    if (ch === '/' && next === '*') {
      const close = src.indexOf('*/', i + 2);
      const end = close === -1 ? src.length : close + 2;
      blank(masked, i, end);
      blank(code, i, end);
      i = end;
    } else if (lineComments && ch === '/' && next === '/' && (js || src[i - 1] !== ':')) {
      const newline = src.indexOf('\n', i);
      const end = newline === -1 ? src.length : newline;
      blank(masked, i, end);
      blank(code, i, end);
      i = end;
    } else if (jsx && ch === "'" && /[A-Za-z]/.test(src[i - 1] || '') && !REGEX_PREV_WORDS.has(wordEndingAt(src, i - 1).word)) {
      last = i; // apostrophe in JSX text ("Don't"), not a string
      i += 1;
    } else if (ch === '"' || ch === "'") {
      let end = i + 1;
      while (end < src.length && src[end] !== ch && src[end] !== '\n') end += src[end] === '\\' ? 2 : 1;
      if (src[end] === ch) end += 1;
      end = Math.min(end, src.length);
      blank(code, i, end);
      last = end - 1;
      i = end;
    } else if (js && (ch === '`' || (ch === '}' && templateStack.length > 0 && templateStack[templateStack.length - 1] === braceDepth))) {
      if (ch === '}') templateStack.pop();
      const { end, open } = readTemplate(i + 1);
      blank(code, i, end);
      if (open) templateStack.push(braceDepth);
      last = open ? end - 1 : i;
      i = end;
    } else if (js && ch === '/' && regexCanStart(last)) {
      const end = readRegex(i);
      if (end === -1) {
        last = i;
        i += 1;
      } else {
        regexes.push({ index: i, text: src.slice(i, end) });
        blank(code, i, end);
        last = i;
        i = end;
      }
    } else {
      if (ch === '{') braceDepth += 1;
      else if (ch === '}') braceDepth -= 1;
      if (!/\s/.test(ch)) last = i;
      i += 1;
    }
  }
  return { masked: masked.join(''), code: code.join(''), regexes };
}

const toBlank = (text) => text.replace(/[^\n]/g, ' ');

/** Blanks top-level Vue blocks other than template/script/style (docs, i18n, ...), including single-line blocks. */
function blankVueCustomBlocks(source) {
  // Only run on actual SFCs that declare at least one standard Vue block; bare HTML snippets have no custom blocks.
  if (!/^<(?:template|script|style)\b/im.test(source)) return source;
  const openRe = /^<([a-z][\w-]*)\b[^>]*>/gim;
  const unclosed = new Set();
  let out = '';
  let pos = 0;
  let m;
  while ((m = openRe.exec(source)) !== null) {
    const tag = m[1].toLowerCase();
    if (unclosed.has(tag)) continue;
    const afterOpen = m.index + m[0].length;
    const closeTag = `</${m[1]}`;
    let close = source.indexOf(`\n${closeTag}`, afterOpen - 1);
    let endOfClose = close === -1 ? -1 : source.indexOf('>', close + 1);
    if (close === -1) {
      const lineEnd = source.indexOf('\n', afterOpen);
      const sameLineClose = source.indexOf(closeTag, afterOpen);
      if (sameLineClose !== -1 && (lineEnd === -1 || sameLineClose < lineEnd)) {
        close = sameLineClose;
        endOfClose = source.indexOf('>', sameLineClose);
      }
    }
    if (close === -1 || endOfClose === -1) {
      unclosed.add(tag);
      continue;
    }
    if (!/^(?:template|script|style)$/.test(tag)) {
      out += source.slice(pos, m.index) + toBlank(source.slice(m.index, endOfClose + 1));
      pos = endOfClose + 1;
    }
    openRe.lastIndex = endOfClose + 1;
  }
  return out + source.slice(pos);
}

/**
 * Splits a file into the views the rules need:
 * - masked:       full file, comments (and Vue custom blocks such as <docs>) blanked
 * - scriptMasked: JS/TS blocks only (strings kept, comments blanked; markup/styles blanked)
 * - code:         JS/TS only, with strings/regex blanked too (bracket-safe)
 * - styles:       CSS only
 * - markup:       tags only
 * - regexes:      real JS regex literals with file-relative offsets
 */
function analyzeSource(content, ext) {
  if (!HTML_TEMPLATE_EXTS.has(ext)) {
    const js = JS_LIKE_EXTS.has(ext);
    const { masked, code, regexes } = maskSource(content, { js, lineComments: js || ext !== '.css', jsx: ext === '.jsx' || ext === '.tsx' });
    return {
      masked,
      scriptMasked: js ? masked : '',
      code: js ? code : '',
      styles: js ? '' : masked,
      markup: ext === '.jsx' || ext === '.tsx' ? masked : '',
      regexes: js ? regexes : [],
    };
  }

  let source = content.replace(/<!--[\s\S]*?-->/g, toBlank);
  if (ext === '.vue') {
    source = blankVueCustomBlocks(source);
  }

  let masked = '';
  let scriptMasked = '';
  let code = '';
  let styles = '';
  let markup = '';
  const regexes = [];
  let pos = 0;
  const push = (text, { asMasked = text, asScript = toBlank(text), asCode = toBlank(text), asStyles = toBlank(text), asMarkup = toBlank(text) } = {}) => {
    masked += asMasked;
    scriptMasked += asScript;
    code += asCode;
    styles += asStyles;
    markup += asMarkup;
  };
  const frontmatter = ext === '.astro' ? /^---\r?\n[\s\S]*?\n---/.exec(source) : null;
  if (frontmatter) {
    const view = maskSource(frontmatter[0], { js: true, lineComments: true });
    for (const r of view.regexes) regexes.push({ index: r.index, text: r.text });
    push(frontmatter[0], { asMasked: view.masked, asScript: view.masked, asCode: view.code });
    pos = frontmatter[0].length;
  }
  const blockRe = /(<(script|style)\b[^>]*>)([\s\S]*?)(<\/\2\s*>)/gi;
  blockRe.lastIndex = pos;
  let m;
  while ((m = blockRe.exec(source)) !== null) {
    const [whole, open, tag, body, close] = m;
    const before = source.slice(pos, m.index);
    push(before, { asMarkup: before });
    const js = tag.toLowerCase() === 'script';
    const view = maskSource(body, { js, lineComments: js || /lang\s*=\s*["'](?:scss|sass|less)["']/i.test(open) });
    push(open);
    const bodyOffset = masked.length;
    if (js) {
      for (const r of view.regexes) regexes.push({ index: bodyOffset + r.index, text: r.text });
    }
    push(body, js ? { asMasked: view.masked, asScript: view.masked, asCode: view.code } : { asMasked: view.masked, asStyles: view.masked });
    push(close);
    pos = m.index + whole.length;
  }
  const rest = source.slice(pos);
  push(rest, { asMarkup: rest });
  return { masked, scriptMasked, code, styles, markup, regexes };
}

export function maskComments(content, ext) {
  return analyzeSource(content, ext).masked;
}

function makeFinding({ id, severity, file, line, message, fix, built = false }) {
  return { id, severity, file, line, built, message, fix };
}

function hasUnwrappedFr(valueStr) {
  const withoutSafeMinmax = valueStr.replace(/minmax\(\s*0(?:px|%|rem|em)?\s*,\s*[^)]+\)/gi, 'SAFE_TRACK');
  return /(?:^|[\s,_(/])\d*\.?\d+fr(?=$|[\s,_)/;])/i.test(withoutSafeMinmax);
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

const OPENER_OF = { ')': '(', ']': '[', '}': '{' };

function matchBack(code, closeIdx) {
  let depth = 0;
  for (let i = closeIdx; i >= 0; i -= 1) {
    if (OPENER_OF[code[i]]) depth += 1;
    else if ('([{'.includes(code[i])) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** Start of the parameter list whose header ends at `end` (just before "{" or "=>"), allowing a TS return type. */
function findParamListStart(code, end) {
  if (code[end] === ')') return matchBack(code, end);
  let depth = 0;
  for (let i = end; i >= 0 && end - i < 400; i -= 1) {
    const ch = code[i];
    if (ch === '>' && code[i - 1] === '=') {
      i -= 1;
    } else if (')]}>'.includes(ch)) {
      depth += 1;
    } else if ('([{<'.includes(ch)) {
      if (depth === 0) return -1;
      depth -= 1;
    } else if (depth === 0) {
      if (ch === ';' || ch === '=' || ch === '\n') return -1;
      if (ch === ':') {
        const prev = skipSpaceBack(code, i - 1);
        return i !== end && code[prev] === ')' ? matchBack(code, prev) : -1;
      }
    }
  }
  return -1;
}

function matchAngleBack(code, closeIdx) {
  let depth = 0;
  for (let i = closeIdx; i >= 0 && closeIdx - i < 300; i -= 1) {
    const ch = code[i];
    if (ch === '>' && code[i - 1] === '=') {
      i -= 1;
    } else if (ch === '>') {
      depth += 1;
    } else if (ch === '<') {
      depth -= 1;
      if (depth === 0) return i;
    } else if (ch === ';') {
      return -1;
    }
  }
  return -1;
}

/** Moves left from a parameter list over a generic list, name, and `async`/`function` keywords. */
function headerStartFrom(code, paramsStart) {
  let i = skipSpaceBack(code, paramsStart - 1);
  if (code[i] === '>' && code[i - 1] !== '=') {
    const open = matchAngleBack(code, i);
    if (open !== -1) i = skipSpaceBack(code, open - 1);
  }
  let start = paramsStart;
  let first = '';
  for (let n = 0; n < 3; n += 1) {
    if (code[i] === '*') i = skipSpaceBack(code, i - 1);
    const { word, start: wordStart } = wordEndingAt(code, i);
    if (!word) break;
    if (n === 0) first = word;
    else if (word !== 'async' && word !== 'function') break;
    start = wordStart;
    i = skipSpaceBack(code, wordStart - 1);
  }
  return { start, first, beforeFirst: first ? wordEndingAt(code, i).word : '' };
}

function functionFromArrow(code, arrowIdx, bodyStart) {
  const end = skipSpaceBack(code, arrowIdx - 1);
  const params = findParamListStart(code, end);
  let start = params === -1 ? wordEndingAt(code, end).start : params;
  let before = skipSpaceBack(code, start - 1);
  if (params !== -1 && code[before] === '>' && code[before - 1] !== '=') {
    const open = matchAngleBack(code, before);
    if (open !== -1) {
      start = open;
      before = skipSpaceBack(code, start - 1);
    }
  }
  const { word, start: wordStart } = wordEndingAt(code, before);
  if (word === 'async') start = wordStart;
  return { bodyStart, headerStart: start };
}

function functionFromBrace(code, braceIdx) {
  const end = skipSpaceBack(code, braceIdx - 1);
  if (end < 0) return null;
  if (code[end] === '>' && code[end - 1] === '=') return functionFromArrow(code, end - 1, braceIdx + 1);
  if (/^(?:else|try|do|finally|static)$/.test(wordEndingAt(code, end).word)) return null;
  const params = findParamListStart(code, end);
  if (params === -1) return null;
  const { start, first, beforeFirst } = headerStartFrom(code, params);
  if (/^(?:if|for|while|switch|catch|with)$/.test(first)) return null;
  if (first === 'await' && beforeFirst === 'for') return null;
  return { bodyStart: braceIdx + 1, headerStart: start };
}

/** True when a newline really ends a statement (not a continued expression). */
function isStatementBreak(code, newlineIdx) {
  const prev = skipSpaceBack(code, newlineIdx);
  let next = newlineIdx;
  while (next < code.length && /\s/.test(code[next])) next += 1;
  if (prev < 0) return true;
  if (code[prev] === '>' && code[prev - 1] === '=') return false;
  return !'=(,[{&|?:+-*.<!'.includes(code[prev]) && !'.?:&|+*)]},='.includes(code[next] || ' ');
}

/** Innermost function (block-bodied or expression arrow) that contains idx, or null at top level. */
function enclosingFunction(code, idx) {
  let pastStatement = false;
  for (let i = idx - 1; i >= 0; i -= 1) {
    const ch = code[i];
    if (OPENER_OF[ch]) {
      i = matchBack(code, i);
      if (i === -1) return null;
    } else if (ch === '{') {
      const fn = functionFromBrace(code, i);
      if (fn) return fn;
      pastStatement = false;
    } else if (ch === '(' || ch === '[') {
      pastStatement = false;
    } else if (ch === ';' || ch === ',' || (ch === '\n' && isStatementBreak(code, i))) {
      pastStatement = true;
    } else if (ch === '>' && code[i - 1] === '=' && !pastStatement) {
      return functionFromArrow(code, i - 1, i + 1);
    }
  }
  return null;
}

/** Is idx still inside the expression being awaited (so it runs before the await suspends)? */
function isInsideAwaitOperand(code, awaitStart, operandStart, idx) {
  // For `for await (const x of stream) { ... }`, anything after the closing `)` of the header runs after awaiting.
  const prevWord = wordEndingAt(code, skipSpaceBack(code, awaitStart - 1)).word;
  if (prevWord === 'for') {
    let open = operandStart;
    while (open < idx && /\s/.test(code[open])) open += 1;
    if (code[open] === '(') {
      const close = findMatchingParen(code, open);
      if (close !== -1 && idx > close) return false;
    }
  }
  let depth = 0;
  for (let i = operandStart; i < idx; i += 1) {
    const ch = code[i];
    if ('([{'.includes(ch)) depth += 1;
    else if (OPENER_OF[ch]) {
      depth -= 1;
      if (depth < 0) return false;
    } else if (depth === 0) {
      if (ch === ';' || ch === ',' || ch === '?' || ch === ':') return false;
      if ((ch === '&' || ch === '|') && code[i + 1] === ch) return false;
      if (ch === '\n' && isStatementBreak(code, i)) return false;
    }
  }
  return true;
}

function hasAwaitAtLevel(code, fn, from, to, isCounted) {
  const awaitRe = /\bawait\b/g;
  awaitRe.lastIndex = from;
  let m;
  while ((m = awaitRe.exec(code)) !== null && m.index < to) {
    if (!isCounted(m.index, m.index + m[0].length)) continue;
    const owner = enclosingFunction(code, m.index);
    if (owner && fn && owner.bodyStart === fn.bodyStart) return true;
  }
  return false;
}

/** Name of the call that receives the function starting at headerStart as an argument. */
function receivingCall(code, headerStart) {
  let i = skipSpaceBack(code, headerStart - 1);
  if (code[i] !== '(' && code[i] !== ',') return null;
  while (i >= 0 && code[i] !== '(') {
    if (OPENER_OF[code[i]]) i = matchBack(code, i);
    else if (code[i] === '{' || code[i] === '[' || code[i] === ';') return null;
    i -= 1;
  }
  if (i < 0) return null;
  const m = /(\.?)\s*([\w$]+)\s*(?:<[^<>()]*>)?\s*$/.exec(code.slice(Math.max(0, i - 80), i));
  return m ? { name: m[2], isMethod: m[1] === '.' } : null;
}

const PROMISE_CALLBACKS = new Set(['then', 'catch', 'finally']);
// Callbacks that run as part of the surrounding code rather than from a new user gesture.
const PASS_THROUGH_CALLBACKS = new Set([
  'setTimeout', 'requestAnimationFrame', 'queueMicrotask', 'nextTick', 'forEach', 'map', 'Promise',
]);

/**
 * W4. Reports:
 * 1. a kept window.open(..., 'noopener' | 'noreferrer') handle, which is always null;
 * 2. window.open() / clipboard.writeText() that runs after an await in the same function
 *    (including an await inside its own arguments);
 * 3. the same calls inside .then()/.catch()/.finally() callbacks.
 * Handlers that start from a new user gesture are left alone, and so is
 * `await navigator.clipboard.writeText(x)` when nothing was awaited before it.
 */
function findAsyncActivationTraps(masked, code, lines, file) {
  const findings = [];
  const callRe = /\b(?:navigator\s*\??\.\s*clipboard\s*\??\.\s*writeText|window\s*\.\s*open)\s*\(/g;
  let m;
  while ((m = callRe.exec(code)) !== null) {
    const callIdx = m.index;
    const open = callIdx + m[0].length - 1;
    const close = findMatchingParen(code, open);
    if (close === -1) continue;
    const line = indexToLine(masked, callIdx);
    if (isSuppressedAtLine(lines, line)) continue;
    const isClipboard = m[0].includes('clipboard');

    if (!isClipboard && /(?:^|[^=!<>])=\s*$/.test(code.slice(Math.max(0, callIdx - 40), callIdx))
      && /['"`][^'"`]*\b(?:noopener|noreferrer)\b[^'"`]*['"`]\s*,?\s*$/.test(masked.slice(open + 1, close))) {
      findings.push(makeFinding({
        id: 'W4',
        severity: 'error',
        file,
        line,
        message: 'window.open() with "noopener" or "noreferrer" always returns null per HTML spec, so the saved handle can never be navigated.',
        fix: 'Call const popup = window.open("", "_blank"); without "noopener"/"noreferrer", then immediately set if (popup) popup.opener = null.',
      }));
      continue;
    }

    let reason = null;
    let probe = callIdx;
    for (let hop = 0; hop < 6 && !reason; hop += 1) {
      const fn = enclosingFunction(code, probe);
      if (!fn) break;
      const at = probe;
      if (hop === 0 && hasAwaitAtLevel(code, fn, open, close, () => true)) reason = 'await';
      else if (hasAwaitAtLevel(code, fn, fn.bodyStart, at, (awaitStart, operand) => !isInsideAwaitOperand(code, awaitStart, operand, at))) reason = 'await';
      if (reason) break;
      const receiver = receivingCall(code, fn.headerStart);
      if (receiver && receiver.isMethod && PROMISE_CALLBACKS.has(receiver.name)) reason = 'then';
      else if (!receiver || !PASS_THROUGH_CALLBACKS.has(receiver.name)) break;
      probe = fn.headerStart;
    }
    if (!reason) continue;

    const api = isClipboard ? 'navigator.clipboard.writeText()' : 'window.open()';
    findings.push(makeFinding({
      id: 'W4',
      severity: 'warn',
      file,
      line,
      message: reason === 'await'
        ? `${api} runs after an await in the same function; Safari/WebKit drops user activation once the gesture window expires or on older iOS.`
        : `${api} runs inside a promise callback; Safari/WebKit may drop user activation across async promise chains.`,
      fix: isClipboard
        ? 'Call navigator.clipboard.write([new ClipboardItem({ "text/plain": blobPromise })]) synchronously inside the click handler.'
        : 'Call const popup = window.open("", "_blank"); if (popup) popup.opener = null; synchronously first, then assign popup.location.href.',
    }));
  }
  return findings;
}

/**
 * V5.
 * - In built JS bundles, scan directly for "(?<=" / "(?<!" (catches minified `return/(?<=a)/`, `=>/(?<=a)/`).
 * - In source files, inspect actual JS regex literals extracted by maskSource PLUS `new RegExp(...)`
 *   so plain HTML/JSX prose or UI documentation strings mentioning `(?<=` do not false-positive.
 */
function findLookbehindTraps(scriptMasked, regexes, lines, file, built) {
  const findings = [];
  const pushHit = (index) => {
    const line = indexToLine(scriptMasked, index);
    if (isSuppressedAtLine(lines, line)) return;
    findings.push(makeFinding({
      id: 'V5',
      severity: 'error',
      file,
      line,
      built,
      message: 'Regex lookbehind ((?<= / (?<!) throws SyntaxError on Safari <= 16.3 (at parse time when it is a regex literal).',
      fix: 'Rewrite using capturing groups or string operations if Safari <= 16.3 is in scope, or confirm Safari 16.4+ baseline (--min-safari 16.4).',
    }));
  };

  if (built) {
    const re = /\(\?<[=!]/g;
    let m;
    while ((m = re.exec(scriptMasked)) !== null) pushHit(m.index);
    return findings;
  }

  for (const r of regexes) {
    if (/\(\?<[=!]/.test(r.text)) pushHit(r.index);
  }
  const regExpCtorRe = /\b(?:new\s+)?RegExp\s*\(\s*(['"`])(?:\\.|(?!\1)[^\\\n]){0,200}\(\?<[=!]/g;
  let m;
  while ((m = regExpCtorRe.exec(scriptMasked)) !== null) pushHit(m.index);
  return findings;
}

function findUnpaddedDateTraps(masked, lines, file, built) {
  if (!masked.includes('Date')) return [];
  const findings = [];
  const fix = 'Use numeric new Date(year, monthIndex, day), which is local midnight in every engine. Do NOT zero-pad to date-only "YYYY-MM-DD", which parses as UTC midnight.';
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
      message: `Unpadded date string "${m[2]}" is local time in Chrome/V8, Invalid Date in WebKit 17.0–18.5, and UTC in one 26.0 build (matches Chrome from 26.4).`,
      fix,
    }));
  }
  if (built) return findings;

  const templateDateRe = /\b(?:new\s+Date|Date\.parse)\s*\(\s*`\$\{[^`}]+\}-\$\{[^`}]+\}-\$\{[^`}]+\}[^`]*`\s*\)/g;
  while ((m = templateDateRe.exec(masked)) !== null) {
    if (/pad|slice\(\s*-2|format/i.test(m[0])) continue;
    const line = indexToLine(masked, m.index);
    if (isSuppressedAtLine(lines, line)) continue;
    findings.push(makeFinding({
      id: 'W3',
      severity: 'warn',
      file,
      line,
      message: 'Date built from a `${y}-${m}-${d}` template becomes an unpadded string when month or day is below 10; WebKit 17.0–18.5 returns Invalid Date.',
      fix,
    }));
  }
  return findings;
}

/** Tailwind-style token without variants or the important marker: "md:!fixed" -> "fixed". */
function baseToken(token) {
  return token.slice(token.lastIndexOf(':') + 1).replace(/^!|!$/g, '');
}

const FULL_HEIGHT_TOKENS = new Set(['h-screen', 'max-h-screen']);

function traitsFromTokens(tokens) {
  const base = new Set(tokens.map(baseToken));
  return {
    fixed: base.has('fixed'),
    sticky: base.has('sticky'),
    full: [...FULL_HEIGHT_TOKENS].some((t) => base.has(t)),
    minFull: base.has('min-h-screen'),
    centered: base.has('-translate-y-1/2'),
    hiddenX: base.has('overflow-x-hidden'),
  };
}

function traitsFromDeclaration(text) {
  if (text.startsWith('@apply')) return traitsFromTokens(text.slice(6).trim().split(/\s+/));
  return {
    fixed: /^position\s*:\s*fixed\b/i.test(text),
    sticky: /^position\s*:\s*(?:-webkit-)?sticky\b/i.test(text),
    full: /^(?:max-)?height\s*:\s*100vh\b/i.test(text),
    minFull: /^min-height\s*:\s*100vh\b/i.test(text),
    centered: /^transform\s*:.*(?:translateY\(\s*-50%|translate\([^)]*,\s*-50%)/i.test(text),
    hiddenX: /^overflow-x\s*:\s*hidden\b/i.test(text),
  };
}

/** Minimal nested CSS/SCSS reader: one entry per declaration with its full selectors. */
function readCssDeclarations(css) {
  const declarations = [];
  const stack = [{ selectors: [] }];
  let start = 0;
  const flush = (end) => {
    const raw = css.slice(start, end);
    const text = raw.trim();
    const { selectors } = stack[stack.length - 1];
    if (text && selectors.length > 0) {
      declarations.push({ index: start + raw.indexOf(text[0]), selectors, traits: traitsFromDeclaration(text) });
    }
  };
  for (let i = 0; i < css.length; i += 1) {
    const ch = css[i];
    if (ch === '"' || ch === "'") {
      let j = i + 1;
      while (j < css.length && css[j] !== ch) j += css[j] === '\\' ? 2 : 1;
      if (j >= css.length) break;
      i = j;
    } else if (ch === '#' && css[i + 1] === '{') {
      const close = css.indexOf('}', i);
      if (close === -1) break;
      i = close;
    } else if (ch === '{') {
      const header = css.slice(start, i).trim().replace(/\s+/g, ' ');
      const parents = stack[stack.length - 1].selectors;
      let selectors = parents;
      if (!header.startsWith('@')) {
        selectors = header.split(',').map((s) => s.trim()).filter(Boolean).flatMap((s) => {
          if (parents.length === 0) return [s];
          return parents.map((p) => (s.includes('&') ? s.replaceAll('&', p) : `${p} ${s}`));
        });
      }
      stack.push({ selectors });
      start = i + 1;
    } else if (ch === ';') {
      flush(i);
      start = i + 1;
    } else if (ch === '}') {
      flush(i);
      if (stack.length > 1) stack.pop();
      start = i + 1;
    }
  }
  return declarations;
}

/** Does selector describe something inside ancestor (descendant, child, or BEM __ element)? */
function isSelectorInside(selector, ancestor) {
  for (let at = selector.indexOf(ancestor); at !== -1; at = selector.indexOf(ancestor, at + 1)) {
    if (at > 0 && selector[at - 1] !== ' ') continue;
    if (/^(?: (?![+~])|>|__)/.test(selector.slice(at + ancestor.length))) return true;
  }
  return false;
}

const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr',
]);

function readClassTokens(attrs) {
  const tokens = [];
  const attrRe = /(^|\s)(:|v-bind:)?class(?:Name)?\s*=\s*(?:"([^"]*)"|'([^']*)'|(\{[\s\S]*))/g;
  let m;
  while ((m = attrRe.exec(attrs)) !== null) {
    const isExpression = Boolean(m[2]) || m[5] !== undefined;
    const value = m[3] ?? m[4] ?? m[5];
    if (!isExpression) {
      tokens.push(...value.split(/\s+/));
      continue;
    }
    for (const s of value.matchAll(/'([^']*)'|"([^"]*)"|`([^`]*)`/g)) tokens.push(...(s[1] ?? s[2] ?? s[3]).split(/\s+/));
    for (const key of value.matchAll(/[{,]\s*([\w-]+)\s*:/g)) tokens.push(key[1]);
    if (m[5] !== undefined) break;
  }
  return tokens.filter(Boolean);
}

/** Walks tags and returns elements with their traits and the traits of their ancestors. */
function readElements(markup, declarations) {
  const styleRules = declarations.flatMap((d) => d.selectors.map((selector) => {
    const compound = selector.split(/[\s>+~]+/).pop() || '';
    if (compound.includes('::')) return null;
    const classes = [...compound.matchAll(/\.([\w-]+)/g)].map((c) => c[1]);
    const tag = (/^[a-z][\w-]*/i.exec(compound) || [''])[0].toLowerCase();
    return classes.length > 0 || tag ? { classes, tag, declaration: d } : null;
  })).filter((r) => r && Object.values(r.declaration.traits).some(Boolean));

  const elements = [];
  const stack = [];
  const tagRe = /<(\/?)([A-Za-z][\w.-]*)(?:<[^<>]{1,80}>)?((?:"[^"]*"|'[^']*'|\{(?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*\}|[^'"{}>])*?)(\/?)>/g;
  let m;
  while ((m = tagRe.exec(markup)) !== null) {
    const [, closing, name, attrs, selfClosing] = m;
    if (closing) {
      const at = stack.findLastIndex((e) => e.name === name);
      if (at !== -1) stack.length = at;
      continue;
    }
    const tokens = readClassTokens(attrs);
    const traits = traitsFromTokens(tokens);
    const inline = /(?:^|\s)style\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(attrs);
    for (const part of (inline ? inline[1] ?? inline[2] : '').split(';')) {
      for (const [k, v] of Object.entries(traitsFromDeclaration(part.trim()))) traits[k] = traits[k] || v;
    }
    const fromStyle = [];
    for (const rule of styleRules) {
      if (rule.tag && rule.tag !== name.toLowerCase()) continue;
      if (!rule.classes.every((c) => tokens.includes(c))) continue;
      fromStyle.push(rule.declaration);
      for (const [k, v] of Object.entries(rule.declaration.traits)) if (v && k !== 'full' && k !== 'minFull') traits[k] = true;
    }
    const classAt = attrs.search(/(?:^|\s):?class/);
    const element = {
      name,
      index: m.index + (classAt === -1 ? 0 : m[0].indexOf(attrs) + classAt + 1),
      traits,
      fromStyle,
      ancestors: [...stack],
    };
    elements.push(element);
    if (!selfClosing && !VOID_TAGS.has(name.toLowerCase())) stack.push(element);
  }
  return elements;
}

/** Positions of layout traps that need nesting information: V1, M1, and M3. */
function findNestingTraps(markup, styles) {
  const declarations = styles ? readCssDeclarations(styles) : [];
  const elements = markup ? readElements(markup, declarations) : [];
  const hits = { V1: new Set(), M1: new Set(), M3: new Set() };
  const selectorsWith = (trait) => declarations.filter((d) => d.traits[trait]).flatMap((d) => d.selectors);
  const fixedSelectors = selectorsWith('fixed');
  const centeredSelectors = selectorsWith('centered');
  const hiddenSelectors = selectorsWith('hiddenX');
  const insideAny = (d, list) => d.selectors.some((s) => list.some((a) => isSelectorInside(s, a)));
  const sameAs = (d, list) => d.selectors.some((s) => list.includes(s));

  for (const d of declarations) {
    if (d.traits.sticky && insideAny(d, fixedSelectors)) hits.V1.add(d.index);
    if (d.traits.sticky && insideAny(d, hiddenSelectors)) hits.M3.add(d.index);
    if (d.traits.full && (sameAs(d, fixedSelectors) || sameAs(d, centeredSelectors) || insideAny(d, fixedSelectors))) hits.M1.add(d.index);
    if (d.traits.minFull && sameAs(d, fixedSelectors)) hits.M1.add(d.index);
  }
  for (const el of elements) {
    const hasAncestor = (trait) => el.ancestors.some((a) => a.traits[trait]);
    if (el.traits.sticky && hasAncestor('fixed')) hits.V1.add(el.index);
    if (el.traits.sticky && hasAncestor('hiddenX')) hits.M3.add(el.index);
    const inOverlay = el.traits.fixed || hasAncestor('fixed');
    if (el.traits.full && (inOverlay || el.traits.centered)) hits.M1.add(el.index);
    if (el.traits.minFull && el.traits.fixed) hits.M1.add(el.index);
    for (const d of el.fromStyle) {
      if (d.traits.full && (inOverlay || el.traits.centered)) hits.M1.add(d.index);
      if (d.traits.minFull && el.traits.fixed) hits.M1.add(d.index);
    }
  }
  return hits;
}

function isCookieDeletion(expr) {
  return /\b1970\b/.test(expr)
    || /\bnew\s+Date\s*\(\s*0\s*\)/.test(expr)
    || /\bmax-age\s*=\s*(?:0(?![\d.])|-)/i.test(expr)
    || /\bexpires\s*=\s*0\b/i.test(expr);
}

export function scanContent(content, filePath, options = {}) {
  const {
    minSafariVersion = 1604, // 16.4
    built = false,
  } = options;

  const ext = path.extname(filePath).toLowerCase();
  const lines = content.split('\n');
  const views = built
    ? { masked: content, scriptMasked: content, code: '', styles: '', markup: '', regexes: [] }
    : analyzeSource(content, ext);
  const { masked, scriptMasked, code, regexes } = views;
  const findings = [];

  const checkLegacy163 = minSafariVersion < 1604;
  const checkUnpaddedDate = minSafariVersion < 2604; // builds labelled 26.0 disagree; 26.4+ match Chrome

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
    findings.push(...findLookbehindTraps(scriptMasked, regexes, lines, filePath, built));
  }

  // W3: Unpadded new Date('2026-3-5') in BOTH source JS/TS and built JS bundles
  if (checkUnpaddedDate && (JS_LIKE_EXTS.has(ext) || (built && ['.js', '.mjs', '.cjs'].includes(ext)))) {
    findings.push(...findUnpaddedDateTraps(scriptMasked, lines, filePath, built));
  }

  if (built) {
    return findings;
  }

  const nesting = /sticky|100vh|-screen/.test(masked)
    ? findNestingTraps(views.markup, views.styles)
    : { V1: new Set(), M1: new Set(), M3: new Set() };

  // V1: sticky nested inside a fixed overlay (by tag nesting in markup, by selector in CSS)
  for (const index of nesting.V1) {
    const line = indexToLine(masked, index);
    if (isSuppressedAtLine(lines, line)) continue;
    findings.push(makeFinding({
      id: 'V1',
      severity: 'warn',
      file: filePath,
      line,
      message: 'sticky element inside a fixed overlay; iOS 26 WebKit can fail to paint it after deep scroll (DOM geometry checks still report visible).',
      fix: 'If an inner body container scrolls, replace sticky with relative (and shrink-0 in flex-col). Otherwise verify on real iOS 26 after deep background scroll.',
    }));
  }

  // V3: UA parsing matching OS X_Y without Version/ check (script blocks only)
  if (JS_LIKE_EXTS.has(ext) && scriptMasked) {
    const uaOsRe = /(?:CPU\s*(?:\(\?:)?iPhone\s*\)?\s*OS|\\bOS\s+|OS\s*\(\\d\+\)_|OS\s+\(\\d\+\)_)/g;
    if (!/Version\\?\//.test(scriptMasked)) {
      let m;
      while ((m = uaOsRe.exec(scriptMasked)) !== null) {
        const line = indexToLine(scriptMasked, m.index);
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

  if (JS_LIKE_EXTS.has(ext) && /\bvisualViewport\b/.test(scriptMasked)) {
    const aliasMatch = scriptMasked.match(/\b(?:const|let|var)\s+(\w+)\s*=\s*(?:window\.)?visualViewport\b/);
    const vvIdent = aliasMatch ? `(?:visualViewport|${aliasMatch[1]})` : 'visualViewport';
    const vvResizeRe = new RegExp(`\\b${vvIdent}[?!]?\\.addEventListener\\s*\\(\\s*['"]resize['"]`, 'g');
    const vvScrollRe = new RegExp(`\\b${vvIdent}[?!]?\\.(?:addEventListener\\s*\\(\\s*['"]scroll['"]|onscroll\\b)`);
    const hasVvScroll = vvScrollRe.test(scriptMasked) || /for\s*\([^)]*['"]scroll['"][^)]*\)/.test(scriptMasked);
    if (!hasVvScroll) {
      let m;
      while ((m = vvResizeRe.exec(scriptMasked)) !== null) {
        const line = indexToLine(scriptMasked, m.index);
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

  // W2: iPhone + iPad UA check (real JS regex literals or .includes) missing maxTouchPoints
  if (JS_LIKE_EXTS.has(ext) && /iphone/i.test(scriptMasked) && /ipad/i.test(scriptMasked) && !/\bmaxTouchPoints\b/.test(scriptMasked)) {
    for (const r of regexes) {
      if (/iphone/i.test(r.text) && /ipad/i.test(r.text)) {
        const line = indexToLine(scriptMasked, r.index);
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
    const includesIphoneRe = /\.(?:includes|indexOf)\s*\(\s*['"]iPhone['"]\s*\)/gi;
    if (/\.(?:includes|indexOf)\s*\(\s*['"]iPad['"]\s*\)/i.test(scriptMasked)) {
      let m;
      while ((m = includesIphoneRe.exec(scriptMasked)) !== null) {
        const line = indexToLine(scriptMasked, m.index);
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
    findings.push(...findAsyncActivationTraps(scriptMasked, code, lines, filePath));
  }

  // W6: document.cookie with >7d max-age, dynamic max-age/expires, or cookie-builder variable (excluding cookie deletions like 1970 / max-age=0)
  if (JS_LIKE_EXTS.has(ext) && scriptMasked.includes('document.cookie')) {
    const cookieAssignRe = /\bdocument\.cookie\s*=\s*([^\n]+)/g;
    let m;
    while ((m = cookieAssignRe.exec(scriptMasked)) !== null) {
      const rhs = m[1].trim();
      if (isCookieDeletion(rhs)) continue;

      const line = indexToLine(scriptMasked, m.index);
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

      if (/\bmax-age\s*=\s*(?:\$\{|['"`]\s*\+)|\bexpires\s*=/i.test(rhs)) {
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
        const lookback = scriptMasked.slice(Math.max(0, m.index - 600), m.index);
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

  // M1: 100vh / h-screen on or inside a fixed overlay, or on a vertically centered box
  for (const index of nesting.M1) {
    const line = indexToLine(masked, index);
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

  // M2: window.addEventListener('resize', ...) inspecting callback body (script blocks only)
  if (JS_LIKE_EXTS.has(ext) && scriptMasked.includes('resize')) {
    const resizeCallRe = /\bwindow\.addEventListener\s*\(\s*['"]resize['"]\s*,/g;
    let m;
    while ((m = resizeCallRe.exec(scriptMasked)) !== null) {
      const openParen = scriptMasked.indexOf('(', m.index);
      const closeParen = openParen !== -1 ? findMatchingParen(scriptMasked, openParen) : -1;
      const callSlice = closeParen !== -1 ? scriptMasked.slice(openParen, closeParen + 1) : scriptMasked.slice(m.index, m.index + 200);
      const isInlineCallback = /=>|\bfunction\b/.test(callSlice);
      const guarded = isInlineCallback
        ? /\b(?:innerWidth|clientWidth|matchMedia|visualViewport)\b/.test(callSlice)
        : /\b(?:innerWidth|clientWidth|matchMedia|visualViewport)\b/.test(scriptMasked);
      if (guarded) continue;
      const line = indexToLine(scriptMasked, m.index);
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

  // M3: overflow-x: hidden around sticky (affects both Chromium and WebKit).
  // Markup files use real nesting; standalone CSS cannot see nesting, so it falls back to co-location.
  const m3Indexes = new Set(nesting.M3);
  if (CSS_LIKE_EXTS.has(ext) && !MARKUP_EXTS.has(ext) && /\bposition\s*:\s*(?:-webkit-)?sticky\b|@apply\b[^;\n]{0,300}\bsticky\b/.test(masked)) {
    for (const hit of masked.matchAll(/\boverflow-x\s*:\s*hidden\b|@apply\b[^;\n]{0,300}\boverflow-x-hidden\b/gi)) m3Indexes.add(hit.index);
  }
  for (const index of m3Indexes) {
    const line = indexToLine(masked, index);
    if (isSuppressedAtLine(lines, line)) continue;
    findings.push(makeFinding({
      id: 'M3',
      severity: 'warn',
      file: filePath,
      line,
      message: 'sticky combined with overflow-x: hidden; on an ancestor, overflow-y implicitly becomes auto and disables sticky in both Chromium and WebKit.',
      fix: 'Fix the overflowing child (minmax(0, 1fr) / min-width: 0) or replace with overflow-x: clip (Safari 16.0+).',
    }));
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

  if (JS_LIKE_EXTS.has(ext) && scriptMasked.includes('unload')) {
    const unloadRe = /\baddEventListener\s*\(\s*['"]unload['"]/g;
    let m;
    while ((m = unloadRe.exec(scriptMasked)) !== null) {
      const line = indexToLine(scriptMasked, m.index);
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
  const ignoredDirs = [];

  if (!fs.existsSync(resolved)) {
    throw new Error(`Target path does not exist: ${targetPath}`);
  }

  const stat = fs.statSync(resolved);
  if (stat.isFile()) {
    if (allowedExts.has(path.extname(resolved).toLowerCase())) {
      if (stat.size <= maxBytes) files.push(resolved);
      else skipped.large += 1;
    }
    return { files, skipped, ignoredDirs };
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
      if (entry.isSymbolicLink()) {
        ignoredDirs.push(`${path.relative(process.cwd(), full) || full} (symlink)`);
      } else if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === '.git') continue;
        if (!built) {
          if (DEFAULT_IGNORE_DIRS.has(entry.name)) {
            ignoredDirs.push(path.relative(process.cwd(), full) || full);
            continue;
          }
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
  return { files, skipped, ignoredDirs };
}

export async function checkUrlReferrerPolicy(rawUrl, { env = process.env, fetchImpl = fetch, timeoutMs = 10_000 } = {}) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid --check-url "${rawUrl}".`);
  }

  // Redirects are followed by hand so every hop passes the same host guard.
  let res;
  for (let hop = 0; ; hop += 1) {
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      throw new Error(`Unsupported protocol "${parsed.protocol}" for --check-url.`);
    }
    const guard = isHostAllowed(parsed.hostname, env);
    if (!guard.allowed) {
      throw new Error(guard.reason);
    }
    res = await fetchImpl(parsed.toString(), {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
    const location = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
    if (!location) break;
    await res.body?.cancel?.().catch(() => {});
    if (hop >= 5) throw new Error(`Too many redirects for --check-url "${rawUrl}".`);
    parsed = new URL(location, parsed);
  }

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
    // A comma-separated header is a fallback list: the last policy the browser knows wins.
    const known = new Set([
      'no-referrer', 'no-referrer-when-downgrade', 'same-origin', 'origin', 'strict-origin',
      'origin-when-cross-origin', 'strict-origin-when-cross-origin', 'unsafe-url',
    ]);
    const normalized = policy.toLowerCase().split(',').map((p) => p.trim()).filter((p) => known.has(p)).pop();
    if (!normalized) {
      findings.push(makeFinding({
        id: 'V2',
        severity: 'error',
        file: parsed.toString(),
        line: 0,
        message: `HTTP Referrer-Policy "${policy.trim()}" has no recognized policy token; browsers ignore invalid headers, so WebKit 26.x can still inherit the previous page's policy.`,
        fix: 'Send a valid policy such as "Referrer-Policy: strict-origin-when-cross-origin" on HTML document responses.',
      }));
    } else {
      // origin-when-cross-origin still sends the full URL on same-origin requests, so it is not listed.
      const restrictive = new Set(['no-referrer', 'origin', 'strict-origin']);
      if (restrictive.has(normalized)) {
        findings.push(makeFinding({
          id: 'V2',
          severity: 'warn',
          file: parsed.toString(),
          line: 0,
          message: `Referrer-Policy is "${policy.trim()}", which strips the path (or the whole Referer) from same-origin requests (verify this does not break Referer-based security checks).`,
          fix: 'Use "strict-origin-when-cross-origin" if same-origin API requests require full-path Referer.',
        }));
      }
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
  const ignoredDirs = [];
  const emptyTargets = [];

  const scanTarget = (target, built) => {
    const collected = collectFiles(target, { built, maxFiles: args.maxFiles, maxBytes: args.maxBytes });
    totalSkipped.large += collected.skipped.large;
    totalSkipped.limit += collected.skipped.limit;
    totalSkipped.error += collected.skipped.error;
    ignoredDirs.push(...collected.ignoredDirs);
    if (collected.files.length === 0) emptyTargets.push(target);
    for (const file of collected.files) {
      let content;
      try {
        content = fs.readFileSync(file, 'utf8');
      } catch {
        totalSkipped.error += 1;
        continue;
      }
      scannedFiles += 1;
      const rel = path.relative(process.cwd(), file) || file;
      allFindings.push(...scanContent(content, rel, { minSafariVersion, built }));
    }
  };
  for (const target of args.targets) scanTarget(target, false);
  for (const target of args.built) scanTarget(target, true);

  const urlChecks = [];
  for (const url of args.checkUrls) {
    const result = await checkUrlReferrerPolicy(url, { env });
    urlChecks.push({ url: result.url, status: result.status, referrerPolicy: result.referrerPolicy });
    allFindings.push(...result.findings);
  }

  const counts = { error: 0, warn: 0 };
  for (const f of allFindings) counts[f.severity] = (counts[f.severity] || 0) + 1;
  const incomplete = totalSkipped.large > 0 || totalSkipped.limit > 0 || totalSkipped.error > 0 || emptyTargets.length > 0;

  if (args.json) {
    log(JSON.stringify({
      minSafari: args.minSafari,
      scannedFiles,
      incomplete,
      skipped: totalSkipped,
      emptyTargets,
      ignoredDirs,
      urlChecks,
      counts,
      findings: allFindings,
    }, null, 2));
  } else {
    log(`iOS Safari Silent Pitfalls scan | min-safari=${args.minSafari} | files=${scannedFiles} | urls=${urlChecks.length}`);
    for (const u of urlChecks) {
      log(`  [URL] ${u.url} -> HTTP ${u.status} | Referrer-Policy: ${u.referrerPolicy || '(missing)'}`);
    }
    if (ignoredDirs.length > 0) {
      log(`  [NOTE] Not scanned by default: ${ignoredDirs.join(', ')}. Pass a path directly to scan it.`);
    }
    if (emptyTargets.length > 0) {
      log(`  [INCOMPLETE] No scannable files in: ${emptyTargets.join(', ')} (wrong path, or not built yet?). Exiting non-zero unless --fail-on never.`);
    }
    if (totalSkipped.large + totalSkipped.limit + totalSkipped.error > 0) {
      log(`  [INCOMPLETE] Scan skipped files (max-files-hit=${totalSkipped.limit}, oversized=${totalSkipped.large}, read-errors=${totalSkipped.error}). Exiting non-zero unless --fail-on never.`);
    }
    if (allFindings.length === 0) {
      if (incomplete) {
        log('  [WARN] 0 findings, but the scan was incomplete.');
      } else {
        log('  [OK] No known trap patterns matched (heuristic scan; not proof that the code is safe).');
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
