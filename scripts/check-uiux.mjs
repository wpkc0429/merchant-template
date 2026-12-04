#!/usr/bin/env node
/* check-uiux.mjs: first automatic UIUX checks (D34), static, no browser, no dependencies (Node 18+).

     node scripts/check-uiux.mjs            run both checks (CI: "UIUX guard" step in the guards job)
     node scripts/check-uiux.mjs --root DIR check another tree (tests)
     node scripts/check-uiux.mjs --strict   warnings also fail (for a merchant that wants it)

   1. TOKEN CONTRAST (FAILS). scripts/uiux.config.json lists, per site, the css file holding the design tokens and the
      foreground/background token pairs the design layer is built on (kind "text" needs 4.5:1, "large" and "ui" 3:1,
      the WCAG AA rule of the uiux-design skill). The colours are read from the :root block (and from a
      prefers-color-scheme: dark block where one exists, checked as its own scheme with the light values underneath).
      A pair below its minimum fails unless it is in the "allowlist" of the same file (site, fg, bg, kind, a written
      reason, and the exact ratio rounded down to 2 decimals as "maxRatioSeen": a later change of a colour that makes the
      ratio lower than the recorded one fails again). A token that a pair names but the file lacks is a warning, but the site FAILS when a "required" core token
      (the base text and background roles the pairs depend on) cannot be resolved, or when more than "maxUnresolvedPairs"
      declared pairs are unresolved in one scheme (config default 2). A merchant that really renames roles gets a
      reviewed core change to the locked pair table, never a design-file edit. var(--x, fallback) is resolved (the
      fallback is used when --x is undefined). STATIC LIMITS: only :root / html rules outside any at-rule and the one
      top-level prefers-color-scheme: dark block are read; overrides inside @layer / @supports / other @media, under
      :root[data-theme=...] or any other selector, a redefinition under body{} or a class, and a colour set directly on
      an element are not seen; a colour the script cannot parse (not hex, rgb(a), or var() of one) FAILS, because it
      cannot be verified. A semi-transparent foreground is composited over its background; a semi-transparent background
      over --paper (or white).
   2. CSS SCAN (WARNINGS only today; the default design violates some of these, so they must not block the CI):
      touch targets under 40 px (width, height, min-*) on button / link / input-like selectors, font sizes under 12 px,
      font weight below 400, raw colour literals outside the :root token block. Files: the storefront and admin design
      css listed in the config. The counts are printed so a design can only be compared by eye; promoting a warning to a
      failure is a later owner decision (set "failOn" in the config, e.g. ["font-weight"]).

   3. DESIGN-LAYER LINT (WARNINGS by default, promoted with "failOn"; D38). More rules over the design layer:
      "important": any !important in the scanned design css (the one exempt use is the reduced-motion reset for
      animation / transition / scroll-behavior inside @media (prefers-reduced-motion: reduce)); "letter-spacing": a
      non-zero letter-spacing on a rule that is not text-transform: uppercase (same rule, or the same selector text
      elsewhere in the file) and whose selector is not a small label class (a class with a name part such as eyebrow,
      label, kicker, caption, cap, tag, badge, chip, meta, nav, brand, logo, btn, button, link, cta); "h1-missing" /
      "h1-multiple" / "h1-unchecked": a STATIC check of the "h1" files of the config (the storefront public/app.js):
      every `case` of a switch on a route reaches (through the same file's functions) at least one <h1 literal, no
      expression holds two <h1 literals with no conditional between them, and a shared shell around the switch holds
      none. "Exactly one h1 per rendered page" cannot be proved statically (branches, loops, data-driven html); this is
      the narrowest sound static rule (a route with NO <h1 literal at all, or a duplicate in one expression), not a
      proof of "exactly one". Limits: docs/DECISIONS.md D38.

   The config and this script are locked core (template.json lockedPaths): a design/* branch cannot edit the allowlist.
   Exit: 0 ok (warnings may print), 1 a failure, 2 usage / environment error. */
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const MIN = { text: 4.5, large: 3, ui: 3 };

/* ---- colours ---- */
export function parseColor(raw) {
  const s = String(raw).trim().toLowerCase();
  let m = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(s);
  if (m) {
    let h = m[1];
    if (h.length <= 4) h = [...h].map((c) => c + c).join('');
    const n = (i) => parseInt(h.slice(i, i + 2), 16);
    return { r: n(0), g: n(2), b: n(4), a: h.length === 8 ? n(6) / 255 : 1 };
  }
  m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/.exec(s);
  if (m) {
    const a = m[4] === undefined ? 1 : m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
    const c = { r: +m[1], g: +m[2], b: +m[3], a };
    if ([c.r, c.g, c.b].some((v) => !(v >= 0 && v <= 255)) || !(a >= 0 && a <= 1)) return null;
    return c;
  }
  return null;
}
const over = (f, b) => ({ r: f.r * f.a + b.r * (1 - f.a), g: f.g * f.a + b.g * (1 - f.a), b: f.b * f.a + b.b * (1 - f.a), a: 1 });
function lum(c) {
  const ch = [c.r, c.g, c.b].map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}
export function ratio(fg, bg) {
  const a = lum(fg), b = lum(bg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}
const floor2 = (x) => Math.floor(x * 100 + 1e-9) / 100;

/* ---- css ---- */
/* One left-to-right pass (CSS tokenization): comments, quoted strings and url() are tokenised together.
   Comments become spaces (line breaks kept); an unclosed comment is left as written. */
export function stripComments(css) {
  let out = '', i = 0, prevId = false, noEnd = false; // noEnd: an unclosed comment opener was met, so the closer search is not repeated; prevId: the previous character is part of an identifier (or an escape), so "url(" belongs to a longer name
  const n = css.length, nl = (t) => t.replace(/[^\n]/g, ' ');
  while (i < n) {
    const c = css[i], afterIdent = prevId;
    prevId = false;
    if (c === '/' && css[i + 1] === '*') { const e = noEnd ? -1 : css.indexOf('*/', i + 2); if (e < 0) { noEnd = true; out += '/*'; i += 2; continue; } out += nl(css.slice(i, e + 2)); i = e + 2; continue; }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n && css[j] !== c && css[j] !== '\n' && css[j] !== '\r' && css[j] !== '\f') j += css[j] === '\\' ? (css[j + 1] === '\r' && css[j + 2] === '\n' ? 3 : 2) : 1;
      j = css[j] === c ? j + 1 : Math.min(j, n);
      out += css.slice(i, j); i = j; continue;
    }
    if (!afterIdent && (c === 'u' || c === 'U') && css[i + 1] === '+' && /[0-9a-fA-F?]/.test(css[i + 2] || '')) { const m = /^[uU]\+[0-9a-fA-F?]{1,6}(?:-[0-9a-fA-F]{1,6})?/.exec(css.slice(i, i + 16)); out += m[0]; i += m[0].length; continue; }
    if (!afterIdent && (c === 'u' || c === 'U') && /^url\(/i.test(css.slice(i, i + 4))) {
      let j = i + 4;
      while (j < n && /[ \t\n\r\f]/.test(css[j])) j++;
      if (css[j] !== '"' && css[j] !== "'") { let k = j; while (k < n && css[k] !== ')') k += css[k] === '\\' ? 2 : 1; k = Math.min(k, n); out += css.slice(i, k); i = k; continue; }
      out += css.slice(i, j); i = j; continue;
    }
    if (c === '<' && css.startsWith('<!--', i)) { out += '<!--'; i += 4; continue; }
    if (c === '\\') { out += css.slice(i, i + 2); i += 2; prevId = true; continue; }
    out += c; i++;
    prevId = /[A-Za-z0-9_-]/.test(c) || c.charCodeAt(0) > 0x7f || c === "\0" || ((c === '#' || c === '@') && i < n && (/[A-Za-z0-9_-]/.test(css[i]) || css[i] === '\\' || css.charCodeAt(i) > 0x7f));
  }
  return out;
}

/* Flat list of style rules: {sel, body, at:[enclosing at-rule preludes], line}. Strings and url() are skipped. */
export function parseRules(css, nest = 0) {
  const src = nest ? css : stripComments(css), // a nested call gets text that is already comment-free
    out = [], stack = [];
  out.skipped = []; // [{line, reason}]: blocks that are NOT read (reported by scanCss as css-unchecked, never silent)
  let i = 0, start = 0;
  const nls = []; for (let k = src.indexOf('\n'); k >= 0; k = src.indexOf('\n', k + 1)) nls.push(k); // line starts once, binary search per rule (slicing per rule was quadratic)
  const lineOf = (p) => { let lo = 0, hi = nls.length; while (lo < hi) { const m = (lo + hi) >> 1; if (nls[m] < p) lo = m + 1; else hi = m; } return lo + 1; };
  const skipWs = (k) => { while (k < src.length && /\s/.test(src[k])) k++; return k; };
  while (i < src.length) {
    const c = src[i];
    if (c === '"' || c === "'") { const q = c; i++; while (i < src.length && src[i] !== q) i += src[i] === '\\' ? 2 : 1; i++; continue; }
    if (c === '(') { let d = 1; i++; while (i < src.length && d) { if (src[i] === '(') d++; else if (src[i] === ')') d--; i++; } continue; }
    if (c === '{') {
      const prelude = src.slice(start, i).trim();
      let j = i + 1, depth = 1;
      // find the matching close of this block
      while (j < src.length && depth) {
        const d = src[j];
        if (d === '"' || d === "'") { const q = d; j++; while (j < src.length && src[j] !== q) j += src[j] === '\\' ? 2 : 1; }
        else if (d === '{') depth++; else if (d === '}') depth--;
        j++;
      }
      const inner = src.slice(i + 1, j - 1);
      if (prelude.startsWith('@')) {
        if (/^@(media|supports|layer|container|scope)\b/i.test(prelude) && inner.includes('{')) {
          if (nest >= 32) out.skipped.push({ line: lineOf(i), reason: 'at-rules nested more than 32 deep are not read' });
          else {
            const child = parseRules(inner, nest + 1);
            for (const r of child) out.push({ ...r, at: [prelude, ...r.at], line: r.line + lineOf(i) - 1 });
            for (const s of child.skipped) out.skipped.push({ line: s.line + lineOf(i) - 1, reason: s.reason });
          }
        } else if (inner.includes('{') && !/^@(font-face|(-\w+-)?keyframes|page|property|counter-style|font-palette-values|font-feature-values|position-try|view-transition)\b/i.test(prelude)) out.skipped.push({ line: lineOf(i), reason: `the rules inside ${prelude.slice(0, 30)} are not read` });
        // @font-face, @keyframes, @page and the like hold no style rules the scan reads: not reported (documented in D38)
      } else {
        if (inner.includes('{')) out.skipped.push({ line: lineOf(skipWs(start)), reason: 'a nested block inside a rule (native CSS nesting) is not read' });
        out.push({ sel: prelude, body: inner, at: [], line: lineOf(skipWs(start)) });
      }
      i = j; start = j; continue;
    }
    if (c === ';' || c === '}') start = i + 1;
    i++;
  }
  return out;
}
/* Decodes CSS escapes (a backslash with 1 to 6 hex digits and an optional space, or a backslash and any other character): used for property names and keyword values. */
export function cssUnescape(s) {
  if (!s.includes('\\')) return s;
  return s.replace(/\\([0-9a-f]{1,6})[ \t\n\r\f]?|\\([^\n])/gi, (_, h, c) => h ? String.fromCodePoint(Math.min(parseInt(h, 16) || 0xfffd, 0x10ffff)) : c);
}
/* Offset of a trailing "!important" in a declaration value, or -1. CSS escapes are decoded (a backslash-hex spelling of "i" still means important),
   and any backslash in the token after the last "!" (outside a string) counts as important, fail-safe: the token cannot be proved to be anything else. */
function importantTail(raw) {
  const b = raw.lastIndexOf('!');
  if (b < 0) return -1;
  const tail = raw.slice(b + 1);
  if (/["']/.test(tail)) return -1;
  const dec = tail.replace(/\\([0-9a-f]{1,6})[ \t\n\r\f]?|\\([^\n])/gi, (_, h, c) => h ? String.fromCodePoint(Math.min(parseInt(h, 16) || 0xfffd, 0x10ffff)) : c).trim().toLowerCase();
  return dec === 'important' || tail.includes('\\') ? b : -1;
}
export function decls(body) {
  const out = [];
  let cur = '', depth = 0, q = null;
  for (const c of body + ';') {
    if (q) { cur += c; if (c === q) q = null; continue; }
    if (c === '"' || c === "'") { q = c; cur += c; continue; }
    if (c === '(') depth++; else if (c === ')') depth--;
    if (c === ';' && !depth) { const k = cur.indexOf(':'); if (k > 0) { const raw = cur.slice(k + 1).trim(), im = importantTail(raw); out.push([cssUnescape(cur.slice(0, k).trim()).toLowerCase(), im >= 0 ? raw.slice(0, im).trim() : raw, im >= 0]); } cur = ''; } else cur += c;
  }
  return out;
}
const isRootSel = (s) => s.split(',').every((p) => p.trim() === ':root' || p.trim() === 'html');
const isDark = (at) => at.length === 1 && /^@media\s*\(\s*prefers-color-scheme\s*:\s*dark\s*\)$/i.test(at[0].replace(/\s+/g, ' '));

/* Token tables: light = :root outside any at-rule (later wins); dark = overrides in a prefers-color-scheme: dark block. */
export function readTokens(css) {
  const light = {}, dark = {};
  for (const r of parseRules(css)) {
    if (!isRootSel(r.sel)) continue;
    const target = r.at.length === 0 ? light : isDark(r.at) ? dark : null;
    if (!target) continue; // other media queries (e.g. a gutter) only carry non-colour tokens by convention
    for (const [k, v] of decls(r.body)) if (k.startsWith('--')) target[k.slice(2)] = v;
  }
  return { light, dark };
}
/* A value that is var(--x) or var(--x, fallback): follow --x; when --x is undefined use the fallback, which may itself be a var().
   Own-property lookups only: a token named "constructor" or "__proto__" must not reach Object.prototype. A token that takes part in a
   var() cycle is INVALID (unresolved), as in CSS; it does not fall back to a fallback of its own. */
const own = (table, k) => Object.hasOwn(table, k);
function inCycle(table, name) {
  const seen = new Set(), todo = [name];
  while (todo.length) {
    const t = todo.pop();
    if (!own(table, t)) continue;
    for (const m of String(table[t]).matchAll(/var\(\s*--([\w-]+)/g)) {
      if (m[1] === name) return true;
      if (!seen.has(m[1])) { seen.add(m[1]); todo.push(m[1]); }
    }
  }
  return false;
}
function resolveValue(table, v) {
  const m = /^var\(\s*--([\w-]+)\s*(?:,([\s\S]*))?\)$/.exec(v.trim());
  if (!m) return v;
  const hit = own(table, m[1]) ? resolve(table, m[1]) : undefined;
  if (hit !== undefined) return hit;
  return m[2] !== undefined && m[2].trim() ? resolveValue(table, m[2]) : undefined;
}
function resolve(table, name) {
  if (!own(table, name) || inCycle(table, name)) return undefined;
  return resolveValue(table, table[name]);
}

/* ---- check 1: token contrast ---- */
export function checkContrast(root, config, out) {
  const allow = config.allowlist || [];
  const used = new Set();
  for (const [site, spec] of Object.entries(config.sites || {})) {
    const file = path.join(root, spec.tokens);
    if (!existsSync(file)) { out.fail(`${site}: token file ${spec.tokens} is missing`); continue; }
    const { light, dark } = readTokens(readFileSync(file, 'utf8'));
    const schemes = [['light', light]];
    if (Object.keys(dark).length) schemes.push(['dark', { ...light, ...dark }]);
    if (spec.required !== undefined && !(Array.isArray(spec.required) && spec.required.every((t) => typeof t === 'string' && t))) { out.fail(`${site}: "required" in scripts/uiux.config.json must be an array of token names (strings); the core-token check cannot run, so it fails closed`); continue; }
    const maxUnresolved = Number.isInteger(spec.maxUnresolvedPairs) ? spec.maxUnresolvedPairs : Number.isInteger(config.maxUnresolvedPairs) ? config.maxUnresolvedPairs : 0;
    for (const [scheme, table] of schemes) {
      for (const t of spec.required || []) {
        if (resolve(table, t) === undefined) out.fail(`${site} ${scheme}: core token --${t} is not defined in ${spec.tokens} (renamed or removed?); the contrast guard cannot work without it. A deliberate rename needs a reviewed core change to scripts/uiux.config.json`);
      }
      let unresolved = 0;
      for (const p of spec.pairs) {
        const kind = p.kind || 'text', min = MIN[kind];
        const label = `${site} ${scheme}: --${p.fg} on --${p.bg} (${kind}, needs ${min}:1)`;
        if (!min) { out.fail(`${site}: pair ${p.fg}/${p.bg} has unknown kind "${kind}"`); continue; }
        if (p.schemes && !p.schemes.includes(scheme)) continue;
        const rf = resolve(table, p.fg), rb = resolve(table, p.bg);
        if (rf === undefined || rb === undefined) { unresolved++; out.warn(`${label}: token ${rf === undefined ? '--' + p.fg : '--' + p.bg} is not defined in ${spec.tokens}; pair not checked`); continue; }
        const f = parseColor(rf), b0 = parseColor(rb);
        if (!f || !b0) { out.fail(`${label}: cannot read "${f ? rb : rf}" as a colour (use hex or rgb(); it cannot be verified)`); continue; }
        const paper = parseColor(resolve(table, 'paper') || '#ffffff') || { r: 255, g: 255, b: 255, a: 1 };
        const b = b0.a < 1 ? over(b0, paper.a < 1 ? { r: 255, g: 255, b: 255, a: 1 } : paper) : b0;
        const val = floor2(ratio(f.a < 1 ? over(f, b) : f, b));
        if (val >= min) continue;
        const i = allow.findIndex((e) => e.site === site && e.fg === p.fg && e.bg === p.bg && (e.kind || 'text') === kind && (!e.scheme || e.scheme === scheme));
        if (i >= 0) {
          const e = allow[i]; used.add(i);
          if (!e.reason || String(e.reason).trim().length < 10) out.fail(`${label}: allowlist entry has no written reason`);
          else if (typeof e.maxRatioSeen !== 'number') out.fail(`${label}: allowlist entry lacks "maxRatioSeen"`);
          else if (val < e.maxRatioSeen) out.fail(`${label}: ratio ${val} is lower than the allowlisted ${e.maxRatioSeen}; the exception does not cover it`);
          else out.note(`${label}: ${val}:1 allowlisted (${e.reason})`);
          continue;
        }
        out.fail(`${label}: ${val}:1 is below AA`);
      }
      if (unresolved > maxUnresolved) out.fail(`${site} ${scheme}: ${unresolved} of ${spec.pairs.length} declared pairs could not be resolved (limit ${maxUnresolved}); too much of the contrast check is blind. Restore the token names, or make a reviewed core change to the pair table in scripts/uiux.config.json`);
    }
  }
  allow.forEach((e, i) => { if (!used.has(i)) out.warn(`allowlist entry ${e.site}/${e.fg}/${e.bg} is not needed any more (the pair passes or is gone); remove it`); });
}

/* ---- check 2: css scan ---- */
const INTERACTIVE = /(^|[\s>+~,])(a|button|input|select|textarea|summary|label)(?![\w-])|\[role=["']?button|\[type=["']?(button|submit|checkbox|radio)|\.(btn|tab|chip|icon-btn)[\w-]*|(^|[^\w-])\.[\w-]*(btn|button)(?![\w-])/;
const px = (v) => {
  const m = /^(-?[\d.]+)(px|rem|em)$/.exec(v.trim());
  return m ? (m[2] === 'px' ? +m[1] : +m[1] * 16) : null;
};
const COLOR_LIT = /#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/;
export const SCAN_RULES = ['touch-target', 'font-size', 'font-weight', 'raw-colour', 'important', 'letter-spacing', 'h1-missing', 'h1-multiple', 'h1-unchecked', 'css-unchecked'];
export const LABEL_WORDS = new Set(['eyebrow', 'label', 'kicker', 'overline', 'caption', 'cap', 'tag', 'badge', 'chip', 'meta', 'nav', 'brand', 'logo', 'btn', 'button', 'link', 'cta']);
const NO_SPACING = /^[+-]?(?:0+(?:\.0*)?|\.0+)(?:px|em|rem|ch|ex|%|pt|pc|cm|mm|in|vw|vh)?$|^(normal|inherit|initial|unset|revert|revert-layer)$/i;
const MOTION_PROPS = new Set(['animation', 'animation-duration', 'animation-delay', 'animation-iteration-count', 'animation-name', 'transition', 'transition-duration', 'transition-delay', 'scroll-behavior']);
const isReduceMotion = (at) => at.length === 1 && /^@media \( ?prefers-reduced-motion ?: ?reduce ?\)$/i.test(at[0].replace(/\s+/g, ' ').trim()); // the exact bare query: not nested in, combined with or listed beside anything else
/* A selector is a small label when the last compound of EVERY comma part has a class whose name has a label word between - / _ separators. */
export const LABEL_SEL_MAX = 2000;
/* Selector text without the arguments of functional pseudo-classes (:not(.label), :is(...), :where(...)) and without attribute selectors, in ONE pass
   with a depth counter (an unclosed "[" or "(" drops the rest of the text). A selector longer than LABEL_SEL_MAX is never a label. */
export function stripSelArgs(sel) {
  const out = []; let depth = 0;
  for (let i = 0; i < sel.length; i++) {
    const c = sel[i];
    if (depth) { if (c === '(' || c === '[') depth++; else if (c === ')' || c === ']') depth--; continue; }
    if (c === '[') { depth = 1; continue; }
    if (c === '(') { while (out.length && /[\w-]/.test(out[out.length - 1])) out.pop(); if (out[out.length - 1] === ':') out.pop(); depth = 1; continue; }
    out.push(c);
  }
  return out.join('');
}
const isLabelSel = (sel0) => sel0.length <= LABEL_SEL_MAX && stripSelArgs(sel0).split(',').every((part) => {
  const last = part.trim().split(/[\s>+~]+/).pop();
  return [...last.matchAll(/\.([\w-]+)/g)].some((m) => m[1].toLowerCase().split(/[-_]+/).some((w) => LABEL_WORDS.has(w)));
});
export const CSS_MAX_BYTES = 1000000, CSS_PRELUDE_MAX = 2000;
export function scanCss(text, file) {
  const hits = [];
  const unchecked = (line, msg) => hits.push({ rule: 'css-unchecked', file, line, text: msg });
  if (text.length > CSS_MAX_BYTES) { unchecked(1, `the file is larger than ${CSS_MAX_BYTES} bytes; the CSS scan is not run (size cap keeps the guard fast)`); return hits; }
  const all = parseRules(text);
  // a selector or an at-rule prelude over CSS_PRELUDE_MAX characters is not read (its rule is skipped, visibly)
  const rules = [];
  let tooLong = 0, firstLong = 0;
  for (const r of all) { if (r.sel.length > CSS_PRELUDE_MAX || r.at.some((a) => a.length > CSS_PRELUDE_MAX)) { if (!tooLong++) firstLong = r.line; } else rules.push(r); }
  if (tooLong) unchecked(firstLong, `${tooLong} rule(s) with a selector or an at-rule prelude over ${CSS_PRELUDE_MAX} characters were not read`);
  if (all.skipped.length) unchecked(all.skipped[0].line, `${all.skipped.length} block(s) were not read, e.g. line ${all.skipped[0].line}: ${all.skipped[0].reason}`);
  // per-rule values are computed ONCE per rule (a rule can hold tens of thousands of declarations)
  const norm = (t) => t.replace(/\s+/g, ' ').trim();
  const ctxKeyOf = new Map(), ctxKey = (r) => { let k = ctxKeyOf.get(r); if (k === undefined) { k = r.at.map(norm).join('|') + '||' + norm(r.sel); ctxKeyOf.set(r, k); } return k; };
  const upper = new Map(); // same at-rule context + same selector text: is the LAST text-transform declared there uppercase?
  for (const r of rules) if (r.body.includes('text-transform') || r.body.includes('\\')) for (const [k, v] of decls(r.body)) if (k === 'text-transform') upper.set(ctxKey(r), /^uppercase$/i.test(cssUnescape(v).trim()));
  for (const r of rules) {
    const rootBlock = isRootSel(r.sel);
    const lastCompounds = r.sel.split(',').map((s) => s.trim().split(/[\s>+~]+/).pop());
    const interactive = lastCompounds.some((c) => INTERACTIVE.test(' ' + c) && !/::?(before|after|placeholder|-webkit)/.test(c));
    let reduce, label; // lazy, once per rule
    for (const [k, v, imp] of decls(r.body)) {
      if (imp && !((reduce ??= isReduceMotion(r.at)) && MOTION_PROPS.has(k))) hits.push({ rule: 'important', file, line: r.line, text: `${r.sel.trim().slice(0, 60)} { ${k}: ${v.slice(0, 30)} !important }` });
      if (k === 'letter-spacing' && !NO_SPACING.test(cssUnescape(v).trim()) && upper.get(ctxKey(r)) !== true && !(label ??= isLabelSel(r.sel))) hits.push({ rule: 'letter-spacing', file, line: r.line, text: `${r.sel.trim().slice(0, 60)} { letter-spacing: ${v} }` });
      if (interactive && /^(min-)?(width|height)$/.test(k)) {
        const n = px(v);
        if (n !== null && n > 0 && n < 40) hits.push({ rule: 'touch-target', file, line: r.line, text: `${r.sel.trim().slice(0, 60)} { ${k}: ${v} }` });
      }
      if (k === 'font-size') { const n = px(v); if (n !== null && n < 12) hits.push({ rule: 'font-size', file, line: r.line, text: `${r.sel.trim().slice(0, 60)} { font-size: ${v} }` }); }
      if (k === 'font-weight' && (v === 'lighter' || (/^\d+$/.test(v) && +v < 400))) hits.push({ rule: 'font-weight', file, line: r.line, text: `${r.sel.trim().slice(0, 60)} { font-weight: ${v} }` });
      if (k === 'font' && /(^|\s)([1-3]00|lighter)\s/.test(' ' + v)) hits.push({ rule: 'font-weight', file, line: r.line, text: `${r.sel.trim().slice(0, 60)} { font: ${v.slice(0, 30)} }` });
      if (!rootBlock && !k.startsWith('--') && COLOR_LIT.test(v) && !/^url\(/.test(v)) hits.push({ rule: 'raw-colour', file, line: r.line, text: `${r.sel.trim().slice(0, 60)} { ${k}: ${v.slice(0, 40)} }` });
    }
  }
  return hits;
}

/* ---- check 3: one <h1> per route, static (D38) ---- */
/* Reduces JS source to "code" in which every string literal (and every template-literal text part) is replaced by
   \u0001<index>\u0002 and comments are dropped; ${...} of a template literal stays as code. Returns null when the source
   cannot be read reliably (an unterminated string, comment or template), so the caller reports "unchecked" instead of
   guessing. Regex literals are recognised by the previous significant character (the usual heuristic). */
export function lexJs(src) {
  const strs = [], n = src.length;
  let i = 0, noRegexUntil = 0, nest = 0; // noRegexUntil: a regex scan from before this offset already ran to the end of its line without a closing slash (keeps the scan linear)
  function lex(untilBrace) {
    if (++nest > 40) return null; // template literals nested absurdly deep: unreadable, not a crash
    let code = '', tail = '', depth = 0, prev = ''; // tail: the last 12 characters of code, kept incrementally (slicing the growing string was quadratic)
    const emit = (t) => { code += t; tail = (tail + (t.length > 12 ? t.slice(-12) : t)).slice(-12); };
    while (i < n) {
      const c = src[i];
      if (c === '/' && src[i + 1] === '/') { while (i < n && src[i] !== '\n') i++; continue; }
      if (c === '/' && src[i + 1] === '*') { const e = src.indexOf('*/', i + 2); if (e < 0) return null; emit(src.slice(i, e + 2).replace(/[^\n]/g, ' ')); i = e + 2; continue; }
      if (c === '"' || c === "'") {
        let j = i + 1;
        while (j < n && src[j] !== c && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1;
        if (src[j] !== c) return null;
        strs.push(src.slice(i + 1, j)); emit(`\u0001${strs.length - 1}\u0002`); i = j + 1; prev = '"'; continue;
      }
      if (c === '`') {
        i++; let text = '';
        for (;;) {
          if (i >= n) return null;
          if (src[i] === '\\') { text += src.slice(i, i + 2); i += 2; continue; }
          if (src[i] === '`') { i++; break; }
          if (src[i] === '$' && src[i + 1] === '{') {
            strs.push(text); text = ''; emit(`\u0001${strs.length - 1}\u0002+(`); i += 2;
            const inner = lex(true); nest--; if (inner === null) return null;
            emit(inner + ')+'); continue;
          }
          text += src[i++];
        }
        strs.push(text); emit(`\u0001${strs.length - 1}\u0002` + text.replace(/[^\n]/g, '')); prev = '"'; continue;
      }
      if (c === '/' && (prev === '' || /[(,=:[!&|?{};+\-*%<>~^]/.test(prev) || /(^|[^\w$])(return|typeof|case|in|of)\s*$/.test(tail)) && i >= noRegexUntil) {
        let j = i + 1, cls = false;
        while (j < n && src[j] !== '\n' && (cls || src[j] !== '/')) { if (src[j] === '\\') j++; else if (src[j] === '[') cls = true; else if (src[j] === ']') cls = false; j++; }
        if (src[j] === '/') { j++; while (/[a-z]/i.test(src[j] || '')) j++; emit(' R '); i = j; prev = '"'; continue; }
        noRegexUntil = j;
      }
      if (untilBrace) { if (c === '{') depth++; else if (c === '}') { if (!depth) { i++; return code; } depth--; } }
      emit(c); i++;
      if (!/\s/.test(c)) prev = c;
    }
    return untilBrace ? null : code;
  }
  const code = lex(false);
  return code === null ? null : { code, strs };
}
const H1_LIT = /<h1[\s>/]/i;
export const H1_MAX_BYTES = 1000000, H1_MAX_SWITCHES = 200, H1_MAX_WORK = 50000000;
const PH = /\u0001(\d+)\u0002/g;
/* One linear pass: matchP / matchB map every "(" / "{" to its closing partner (-1 when unbalanced); nextB[i] is the
   offset of the first "{" at or after i. A stack per bracket kind, as the old per-call scans counted. */
function brackets(code) {
  const n = code.length, matchP = new Int32Array(n).fill(-1), matchB = new Int32Array(n).fill(-1), nextB = new Int32Array(n + 1);
  const sp = [], sb = [];
  for (let k = 0; k < n; k++) {
    const c = code[k];
    if (c === '(') sp.push(k); else if (c === ')') { if (sp.length) matchP[sp.pop()] = k; }
    else if (c === '{') sb.push(k); else if (c === '}') { if (sb.length) matchB[sb.pop()] = k; }
  }
  nextB[n] = -1;
  for (let k = n - 1; k >= 0; k--) nextB[k] = code[k] === '{' ? k : nextB[k + 1];
  return { matchP, matchB, nextB };
}
export function scanH1(text, file) {
  const hits = [], hit = (rule, msg) => hits.push({ rule, file, line: 1, text: msg });
  if (text.length > H1_MAX_BYTES) { hit('h1-unchecked', `the file is larger than ${H1_MAX_BYTES} bytes; the one-h1 rule is not checked (size cap keeps the guard fast)`); return hits; }
  const lx = lexJs(text);
  if (!lx) { hit('h1-unchecked', 'the file could not be read statically (unterminated string, comment or template); the one-h1 rule is not checked'); return hits; }
  const { code, strs } = lx, n = code.length;
  const { matchP, matchB, nextB } = brackets(code);
  const nl = []; for (let k = code.indexOf('\n'); k >= 0; k = code.indexOf('\n', k + 1)) nl.push(k);
  const lineOf = (p) => { let lo = 0, hi = nl.length; while (lo < hi) { const m = (lo + hi) >> 1; if (nl[m] < p) lo = m + 1; else hi = m; } return lo + 1; };
  // named functions: declarations, and var/let/const x = function ... / (..) => {
  const fns = new Map(), list = [];
  const add = (name, bodyOpen, at) => { if (bodyOpen < 0 || fns.has(name)) return; const close = matchB[bodyOpen]; if (close > 0) { const f = { name, start: bodyOpen + 1, end: close, line: lineOf(at), id: list.length, h1: 0, callers: [] }; fns.set(name, f); list.push(f); } };
  for (const m of code.matchAll(/\bfunction\s+([A-Za-z_$][\w$]*)\s*\(/g)) { const pc = matchP[m.index + m[0].length - 1]; if (pc > 0) add(m[1], nextB[pc], m.index); }
  for (const m of code.matchAll(/\b(?:var|let|const)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?function\b\s*[\w$]*\s*\(/g)) { const pc = matchP[m.index + m[0].length - 1]; if (pc > 0) add(m[1], nextB[pc], m.index); }
  for (const m of code.matchAll(/\b(?:var|let|const)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^()]*\)|[A-Za-z_$][\w$]*)\s*=>\s*\{/g)) add(m[1], m.index + m[0].length - 1, m.index);
  // owner[p] = innermost named function containing offset p (-1: none), one sweep
  const owner = new Int32Array(n).fill(-1);
  { const order = [...list].sort((a, b) => a.start - b.start), stack = []; let oi = 0;
    for (let p = 0; p < n; p++) {
      while (oi < order.length && order[oi].start <= p) stack.push(order[oi++]);
      while (stack.length && stack[stack.length - 1].end < p) stack.pop();
      owner[p] = stack.length ? stack[stack.length - 1].id : -1;
    } }
  // h1 literals per function (innermost), the statements, and the call edges: all single passes over the code
  const h1At = []; // offsets of <h1 literals
  for (const m of code.matchAll(PH)) if (H1_LIT.test(strs[+m[1]])) { h1At.push(m.index); const o = owner[m.index]; if (o >= 0) list[o].h1++; }
  const calls = []; // {pos, name}
  const isDecl = (p) => { let j = p - 1; while (j >= 0 && (code[j] === ' ' || code[j] === '\t' || code[j] === '\n' || code[j] === '\r' || code[j] === '\f')) j--; return j >= 7 && code.startsWith('function', j - 7) && !/[\w$]/.test(code[j - 8] || ''); }; // the name of `function name(` is no call (no variable-length lookbehind: that was quadratic on whitespace runs)
  for (const m of code.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)\s*\(/g)) if (fns.has(m[1]) && !isDecl(m.index)) { calls.push({ pos: m.index, name: m[1] }); const o = owner[m.index]; if (o >= 0) fns.get(m[1]).callers.push(o); }
  // reach: a function reaches an <h1 literal when it holds one or calls (through named functions) one that does
  const reach = new Uint8Array(list.length), queue = [];
  for (const f of list) if (f.h1) { reach[f.id] = 1; queue.push(f); }
  while (queue.length) { const f = queue.pop(); for (const c of f.callers) if (!reach[c]) { reach[c] = 1; queue.push(list[c]); } }
  const reaches = (names) => names.some((nm) => fns.has(nm) && reach[fns.get(nm).id]);
  const callsIn = (txt) => [...new Set([...txt.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)\s*\(/g)].map((m) => m[1]).filter((nm) => fns.has(nm)))];
  // (a) two <h1 literals in one expression with no conditional between them (statements are cut at ; { })
  for (const sm of code.matchAll(/[^;{}]+/g)) {
    const stmt = sm[0];
    if (!stmt.includes('\u0001')) continue;
    const lits = [...stmt.matchAll(PH)].filter((m) => H1_LIT.test(strs[+m[1]]));
    for (let k = 1; k < lits.length; k++) {
      const between = stmt.slice(lits[k - 1].index, lits[k].index);
      if (!/\?|:|\|\||&&|\bif\b|\belse\b|\bcase\b|\breturn\b/.test(between)) { const o = owner[sm.index]; hit('h1-multiple', `${o >= 0 ? list[o].name : 'top level'}(): two <h1 literals in one expression with no condition between them (around line ${lineOf(sm.index)})`); break; }
    }
  }
  // (b) each route case of a switch on a route reaches an <h1 literal; a shared shell holds none
  let routeSwitches = 0, capped = false, work = 0, doneUntil = -1; // only OUTERMOST route switches are read (a switch inside one is part of its clause); work caps the total effort
  for (const m of code.matchAll(/\bswitch\s*\(/g)) {
    if (m.index < doneUntil) continue;
    const po = m.index + m[0].length - 1, pc = matchP[po];
    if (pc < 0 || pc - po > 200 || !/route/i.test(code.slice(po, pc))) continue;
    if (routeSwitches >= H1_MAX_SWITCHES) { capped = true; break; }
    const open = nextB[pc], close = open >= 0 ? matchB[open] : -1;
    if (open < 0 || close < 0) continue;
    work += close - open + h1At.length + calls.length;
    if (work > H1_MAX_WORK) { capped = 'work'; break; }
    doneUntil = close;
    routeSwitches++;
    const inner = code.slice(open + 1, close);
    const labels = []; // only the labels of THIS switch (brace depth 0 of its body), not those of a switch nested in a clause
    { let d = 0, at = 0;
      for (const l of inner.matchAll(/\bcase\s+\u0001(\d+)\u0002\s*:|\bdefault\s*:/g)) {
        for (let k = at; k < l.index; k++) { if (inner[k] === '{') d++; else if (inner[k] === '}') d--; }
        at = l.index;
        if (d === 0) labels.push(l);
      } }
    let carry = [];
    const clauses = [];
    labels.forEach((l, k) => {
      carry.push(l[1] === undefined ? 'default' : strs[+l[1]]);
      const txt = inner.slice(l.index + l[0].length, k + 1 < labels.length ? labels[k + 1].index : inner.length);
      if (/^[\s;]*(break\s*;?\s*)?$/.test(txt)) return; // fall-through label: shares the next clause
      clauses.push({ routes: carry, txt }); carry = [];
    });
    const eo = owner[m.index], encl = eo >= 0 ? list[eo] : null;
    let shell = false;
    if (encl) {
      const outside = (p) => owner[p] === eo && (p < m.index || p > close);
      shell = h1At.some(outside) || calls.some((c) => outside(c.pos) && reach[fns.get(c.name).id]);
    }
    for (const c of clauses) {
      const names = callsIn(c.txt);
      const has = [...c.txt.matchAll(PH)].some((x) => H1_LIT.test(strs[+x[1]])) || reaches(names);
      const label = `route ${c.routes.map((r) => `'${r}'`).join('/')} (${names.join(', ') || 'no function'}, line ${lineOf(open)})`;
      if (!has && !shell) hit('h1-missing', `${label} reaches no <h1 literal`);
      else if (has && shell) hit('h1-multiple', `${label}: the shared page shell (${encl.name}) already holds an <h1 literal`);
    }
  }
  if (capped) hit('h1-unchecked', capped === 'work' ? `the route switches are too large to read within the work cap (${H1_MAX_WORK}); only the earlier ones were checked` : `more than ${H1_MAX_SWITCHES} switches on a route; only the first ${H1_MAX_SWITCHES} were checked`);
  if (!routeSwitches) hit('h1-unchecked', 'no switch on a route found, so the one-h1-per-route rule is not checked');
  return hits;
}

/* ---- driver ---- */
function makeOut() {
  const o = { fails: [], warns: [], notes: [] };
  o.fail = (m) => o.fails.push(m); o.warn = (m) => o.warns.push(m); o.note = (m) => o.notes.push(m);
  return o;
}
export function run(root, { strict = false, quiet = false } = {}) {
  const out = makeOut();
  const cfgPath = path.join(root, 'scripts', 'uiux.config.json');
  if (!existsSync(cfgPath)) { out.fail('scripts/uiux.config.json is missing'); return out; }
  let config;
  try { config = JSON.parse(readFileSync(cfgPath, 'utf8')); } catch (e) { out.fail(`scripts/uiux.config.json is not valid JSON: ${e.message}`); return out; }
  checkContrast(root, config, out);
  const failOn = new Set(config.failOn || []);
  for (const f of config.scan || []) {
    const file = path.join(root, f);
    if (!existsSync(file)) { out.warn(`scan file ${f} is missing`); continue; }
    const hits = scanCss(readFileSync(file, 'utf8'), f);
    for (const rule of SCAN_RULES) {
      const h = hits.filter((x) => x.rule === rule);
      if (!h.length) continue;
      const sink = failOn.has(rule) || (strict && rule !== 'css-unchecked') ? out.fail : out.warn;
      sink(`${f}: ${h.length} ${rule} finding(s), e.g. line ${h[0].line}: ${h[0].text}`);
    }
  }
  const h1Files = Array.isArray(config.h1) ? config.h1 : [];
  for (const f of h1Files) {
    const file = path.join(root, f);
    if (!existsSync(file)) { out.warn(`h1 file ${f} is missing`); continue; }
    const hits = scanH1(readFileSync(file, 'utf8'), f);
    for (const rule of ['h1-missing', 'h1-multiple', 'h1-unchecked']) {
      const h = hits.filter((x) => x.rule === rule);
      if (!h.length) continue;
      const sink = failOn.has(rule) || (strict && rule !== 'h1-unchecked') ? out.fail : out.warn;
      sink(`${f}: ${h.length} ${rule} finding(s), e.g. ${h[0].text}`);
    }
  }
  return out;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const a = process.argv.slice(2);
  const ri = a.indexOf('--root');
  const root = ri >= 0 ? path.resolve(a[ri + 1] || '') : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  if (a.some((x) => x.startsWith('--') && !['--root', '--strict'].includes(x))) { console.error('usage: node scripts/check-uiux.mjs [--root DIR] [--strict]'); process.exit(2); }
  const out = run(root, { strict: a.includes('--strict') });
  for (const m of out.notes) console.log(`note  ${m}`);
  for (const m of out.warns) console.log(`WARN  ${m}`);
  for (const m of out.fails) console.log(`FAIL  ${m}`);
  console.log(out.fails.length ? `uiux guard: ${out.fails.length} failure(s), ${out.warns.length} warning(s)` : `uiux guard ok (${out.warns.length} warning(s))`);
  process.exit(out.fails.length ? 1 : 0);
}
