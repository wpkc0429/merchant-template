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
export function parseRules(css) {
  const src = stripComments(css), out = [], stack = [];
  let i = 0, start = 0;
  const lineOf = (p) => src.slice(0, p).split('\n').length;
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
        if (/^@(media|supports|layer|container|scope)\b/i.test(prelude) && /\{|\}/.test(inner) && /[^{}]*\{/.test(inner)) {
          for (const r of parseRules(inner)) out.push({ ...r, at: [prelude, ...r.at], line: r.line + lineOf(i) - 1 });
        } // @font-face, @keyframes and the like: not style rules
      } else out.push({ sel: prelude, body: inner, at: [], line: lineOf(start + (src.slice(start).length - src.slice(start).trimStart().length)) });
      i = j; start = j; continue;
    }
    if (c === ';' || c === '}') start = i + 1;
    i++;
  }
  return out;
}
export function decls(body) {
  const out = [];
  let cur = '', depth = 0, q = null;
  for (const c of body + ';') {
    if (q) { cur += c; if (c === q) q = null; continue; }
    if (c === '"' || c === "'") { q = c; cur += c; continue; }
    if (c === '(') depth++; else if (c === ')') depth--;
    if (c === ';' && !depth) { const k = cur.indexOf(':'); if (k > 0) out.push([cur.slice(0, k).trim().toLowerCase(), cur.slice(k + 1).replace(/!important/i, '').trim()]); cur = ''; } else cur += c;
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
export const SCAN_RULES = ['touch-target', 'font-size', 'font-weight', 'raw-colour'];
export function scanCss(text, file) {
  const hits = [];
  for (const r of parseRules(text)) {
    const rootBlock = isRootSel(r.sel);
    const lastCompounds = r.sel.split(',').map((s) => s.trim().split(/[\s>+~]+/).pop());
    const interactive = lastCompounds.some((c) => INTERACTIVE.test(' ' + c) && !/::?(before|after|placeholder|-webkit)/.test(c));
    for (const [k, v] of decls(r.body)) {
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
      const sink = failOn.has(rule) || strict ? out.fail : out.warn;
      sink(`${f}: ${h.length} ${rule} finding(s), e.g. line ${h[0].line}: ${h[0].text}`);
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
