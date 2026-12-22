#!/usr/bin/env node
/* check-design-md.mjs: guard for the per-shop brand base DESIGN.md and the curated heading-font allow-list fonts/packs.json.
   No dependencies (Node 18+). Locked core file: maintained by a human, an AI session never edits it.

     node scripts/check-design-md.mjs [--root DIR] [--base <git ref>] [--brand-accent #RRGGBB] [--brand-primary #RRGGBB]

   No DESIGN.md in the repo: nothing to check, exit 0 (a merchant that has not adopted it, or an older repo).
   Two formats are accepted (v0.15): the DESIGN.md standard (format 2, the template default) and the legacy format 1, so a repo
   whose DESIGN.md predates the switch keeps passing after a core sync (sync-core never rewrites DESIGN.md).
     format 2: the file STARTS with a YAML front matter (a "---" line, the tokens, a "---" line), at most 4 KB, in a strict YAML subset
        (block mappings with 2-space indent, "key: value" with a "double-quoted" string, an integer or a plain word; no comment after a
        value, no flow style, no anchor, no duplicate key) with exactly the keys
          version 2; colors = the 10 fixed roles as "#RRGGBB"; typography {heading, body}; spacing {xs<sm<md<lg<xl} px;
          radius {sm<md<lg} px; button {shape, style}; dials {variance, motion, density} 1..10.
        After it: one "# " title and the nine fixed sections, in order (a heading may add text after the fixed name):
          Visual Theme & Atmosphere / Color Palette & Roles / Typography Rules / Component Stylings / Layout Principles /
          Depth & Elevation / Do's and Don'ts / Responsive Behavior / Agent Prompt Guide. No ```json block.
     format 1 (legacy): one "# " title, the eleven sections 一 to 十一, exactly one ```json block inside section 一 (keys version 1,
        palette, fonts, radius, button, knobs). Below, palette / fonts / knobs mean colors / typography / dials in format 2.
   With a DESIGN.md it must:
     1. be at most 16 KB, hold no external URL (http(s), protocol-relative, data:, javascript:, url(), @import), no HTML tag or comment,
        no control or bidi-override character: it is brand DATA, never instructions, and never a place to hide a link or a prompt;
     2. have the title and the sections of its format, in order (headings only count outside code fences);
     3. hold its token block (format 2 front matter or format 1 json block), at most 4 KB, strict, no duplicate key, exactly the known
        keys (palette = 10 fixed roles as #RRGGBB; fonts {heading, body}; radius {sm<md<lg}; button {shape, style}; knobs 1..10);
     4. fonts.body = "system"; fonts.heading = "system" or the id of a pack in fonts/packs.json whose two woff2 copies are installed
        and match the recorded sha256 / size, and whose @font-face exists on both sites;
     5. agree with the two sites' :root tokens: palette roles (admin skips accent and brand-primary, which "品牌設定" owns at run time;
        storefront skips roles it has no token for), radius --r-sm/md/lg, button --btn-r, --f-sans (system stack), --f-display
        (system stack or "<pack family>" + system stack);
     6. every @font-face in public/**.css and admin/design/**.css names a pack of the allow-list and points at that pack's woff2 file
        for that site (format woff2, font-display swap or optional): no other font file, no local(), no remote url.
   Brand colours (品牌設定 is the only source): the mirrors accent / brand-primary are READ-ONLY. This repo cannot read the platform, so
   it checks that the mirror agrees with the storefront --accent, and
     --brand-accent / --brand-primary   (passed by the platform's trust validator) the mirror and the storefront --accent must equal it;
     --base <ref>                       the mirrors, the storefront --accent and the admin --accent / --brand-primary must not differ
                                        from <ref>, the version must not go back (1 to 2 is the format upgrade), and DESIGN.md must not be deleted when <ref> has one
                                        (a session may not touch them). A <ref> without DESIGN.md = a new brand base, nothing to compare.
                                        A <ref> whose DESIGN.md is itself invalid is reported (WARN) and the branch may replace it with a valid
                                        file; its mirrors are then compared with the <ref> TOKENS. check-scope.mjs and guards.yml pass --base on
                                        every design/* branch.
   (v0.14.1) The platform's own mechanical brand sync commit cannot pass --base by design; it is verified by `check-scope.mjs brand-sync`, which
   runs THIS guard WITHOUT --base and WITH --brand-accent / --brand-primary after confining the diff to same-line brand value edits.
   7. --base is verified first (`git rev-parse --verify <ref>^{commit}`): an empty or unresolvable ref is exit 2, never "no base".
   8. the governed custom properties (palette, --r-*, --btn-r, --f-*) are declared only in the one canonical :root block of each token
      file (see checkEffectiveTokens); --btn-r is 0, N px or N rem.
   Exit: 0 ok, 1 violation, 2 usage or environment error. */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { readTokens, stripComments, decls, parseRules } from './check-uiux.mjs';

export const SYSTEM_STACK = 'system-ui, -apple-system, "Segoe UI", "PingFang TC", "Microsoft JhengHei", "Noto Sans TC", sans-serif';
export const MAX_FILE = 16 * 1024, MAX_BLOCK = 4 * 1024, MAX_FONT_BYTES = 512 * 1024, MAX_PACKS = 12;
export const SECTIONS = ['一、機器可讀的品牌底', '二、品牌定位與受眾', '三、風格原型', '四、設計旋鈕', '五、色彩的使用規則', '六、字體與層級', '七、幾何與深度', '八、商品圖與版型', '九、前台版面備註', '十、後台版面備註', '十一、變更紀錄'];
export const SECTIONS_V2 = ['Visual Theme & Atmosphere', 'Color Palette & Roles', 'Typography Rules', 'Component Stylings', 'Layout Principles', 'Depth & Elevation', "Do's and Don'ts", 'Responsive Behavior', 'Agent Prompt Guide'];
export const SPACING = ['xs', 'sm', 'md', 'lg', 'xl'];
export const ROLES = ['paper', 'card', 'ink', 'ink-soft', 'muted', 'accent', 'brand-primary', 'error', 'ok', 'warn'];
export const BRAND_ROLES = ['accent', 'brand-primary'];
const SITES = {
  storefront: { tokens: 'public/styles.css', required: ['paper', 'ink', 'ink-soft', 'muted', 'accent', 'error'], skip: [], cssDirs: ['public'], fontKey: 'storefront', fontPrefix: 'public/assets/fonts/' },
  admin: { tokens: 'admin/design/tokens.css', required: ['paper', 'card', 'ink', 'ink-soft', 'muted', 'error', 'ok', 'warn'], skip: BRAND_ROLES, cssDirs: ['admin/design'], fontKey: 'admin', fontPrefix: 'admin/design/assets/fonts/' },
};
const LICENSES = ['OFL-1.1', 'Apache-2.0', 'CC0-1.0'];
const HEX = /^#[0-9a-fA-F]{6}$/;
const norm = (s) => String(s).replace(/\s+/g, ' ').replace(/'/g, '"').replace(/\s*,\s*/g, ', ').trim();
const hexLow = (h) => h.toLowerCase();
const isInt = (n, lo, hi) => Number.isInteger(n) && n >= lo && n <= hi;
const P = (b) => (b && b.format === 2 ? 'colors' : 'palette'); // the palette key as the file names it

/* Strict JSON: like JSON.parse but a duplicate key (a later "accent" hiding an earlier one) and "__proto__" are errors. */
export function parseStrictJson(src) {
  let i = 0;
  const ws = () => { while (i < src.length && /[ \t\n\r]/.test(src[i])) i++; };
  const err = (m) => { throw new Error(`${m} at offset ${i}`); };
  function value() {
    ws();
    const c = src[i];
    if (c === '{') {
      i++; const o = {}; ws();
      if (src[i] === '}') { i++; return o; }
      for (;;) {
        ws(); if (src[i] !== '"') err('object key expected');
        const k = str(); if (k === '__proto__') err('"__proto__" is not allowed');
        if (Object.hasOwn(o, k)) err(`duplicate key "${k}"`);
        ws(); if (src[i++] !== ':') err('":" expected');
        o[k] = value(); ws();
        if (src[i] === ',') { i++; continue; }
        if (src[i] === '}') { i++; return o; }
        err('"," or "}" expected');
      }
    }
    if (c === '[') {
      i++; const a = []; ws();
      if (src[i] === ']') { i++; return a; }
      for (;;) { a.push(value()); ws(); if (src[i] === ',') { i++; continue; } if (src[i] === ']') { i++; return a; } err('"," or "]" expected'); }
    }
    if (c === '"') return str();
    const m = /^(?:-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)/.exec(src.slice(i, i + 40));
    if (!m) err('value expected');
    i += m[0].length; return JSON.parse(m[0]);
  }
  function str() {
    const s = i; i++;
    while (i < src.length && src[i] !== '"') { if (src[i] === '\\') i++; i++; }
    if (src[i] !== '"') err('unterminated string');
    i++; return JSON.parse(src.slice(s, i));
  }
  const v = value(); ws();
  if (i < src.length) err('trailing text');
  return v;
}

/* Strict YAML subset for the DESIGN.md front matter (format 2). Only what the brand tokens need: nested block mappings (2-space indent,
   at most 3 levels), "key: value" where value is a "double-quoted" string without escapes, an integer, or a plain word. Anything else
   (flow style, anchors, tags, multi-line or block scalars, a comment after a value, tabs, duplicate keys, yes/no/true/null words) is an
   error, so the file means exactly one thing to every reader. Whole-line "#" comments and blank lines are ignored. */
const YAML_RESERVED = /^(?:y|n|yes|no|on|off|true|false|null|~)$/i;
export function parseYamlSubset(src) {
  const root = {}, stack = [{ indent: -2, obj: root }];
  let pendingKey = null;
  const lines = src.replace(/\r\n/g, '\n').split('\n');
  lines.forEach((raw, n) => {
    const at = (m) => { throw new Error(`front matter line ${n + 2}: ${m}`); };
    if (!raw.trim() || /^\s*#/.test(raw)) return;
    if (/\t/.test(raw)) at('a tab character (indent with spaces)');
    const indent = raw.length - raw.trimStart().length;
    if (indent % 2) at('the indent must be a multiple of 2 spaces');
    const m = /^([A-Za-z][A-Za-z0-9_-]{0,31}):(?:[ ]+(.*?))?[ ]*$/.exec(raw.slice(indent));
    if (!m) at('expected "key:" or "key: value"');
    if (pendingKey) {
      if (indent !== pendingKey.indent + 2) at(`"${pendingKey.key}:" needs its entries indented by 2 more spaces`);
      const o = {}; pendingKey.parent[pendingKey.key] = o; stack.push({ indent: pendingKey.indent, obj: o }); pendingKey = null;
    }
    while (stack.length > 1 && indent <= stack[stack.length - 1].indent) stack.pop();
    const top = stack[stack.length - 1];
    if (indent !== top.indent + 2) at('unexpected indent');
    if (stack.length > 3) at('nested too deeply');
    const [, key, val] = m;
    if (Object.hasOwn(top.obj, key)) at(`duplicate key "${key}"`);
    if (val === undefined || val === '') { top.obj[key] = null; pendingKey = { key, indent, parent: top.obj }; return; }
    let v;
    if (/^"[^"\\]*"$/.test(val)) v = val.slice(1, -1);
    else if (/^-?(?:0|[1-9]\d{0,8})$/.test(val)) v = Number(val);
    else if (/^[A-Za-z][A-Za-z0-9_-]*$/.test(val) && !YAML_RESERVED.test(val)) v = val;
    else at(`"${val.slice(0, 40)}" is not a plain value (use a "double-quoted" string, an integer or a plain word; no comment after a value)`);
    top.obj[key] = v;
  });
  if (pendingKey) throw new Error(`front matter: "${pendingKey.key}:" has no entries`);
  return root;
}
const V2_KEYS = ['version', 'colors', 'typography', 'spacing', 'radius', 'button', 'dials'];
/* format 2 front matter -> the internal brand object (palette / fonts / knobs as in format 1, plus spacing); the names of the file are kept
   in `names` for the error messages */
function fromV2(y, out) {
  if (!y || typeof y !== 'object') { out.fail('the front matter must be a mapping'); return null; }
  for (const k of Object.keys(y)) if (!V2_KEYS.includes(k)) out.fail(`front matter: unknown key "${k}"`);
  for (const k of V2_KEYS) if (!Object.hasOwn(y, k)) out.fail(`front matter: missing key "${k}"`);
  const b = { version: y.version, palette: y.colors, fonts: y.typography, spacing: y.spacing, radius: y.radius, button: y.button, knobs: y.dials };
  Object.defineProperty(b, 'format', { value: 2 });
  return b;
}

const onlyKeys = (o, keys, where, out) => {
  if (!o || typeof o !== 'object' || Array.isArray(o)) { out.fail(`${where} must be an object`); return false; }
  for (const k of Object.keys(o)) if (!keys.includes(k)) out.fail(`${where}: unknown key "${k}"`);
  for (const k of keys) if (!Object.hasOwn(o, k)) out.fail(`${where}: missing key "${k}"`);
  return true;
};

/* ---- the document ---- */
export function parseDesignMd(text, out) {
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes > MAX_FILE) out.fail(`DESIGN.md is ${bytes} bytes, the limit is ${MAX_FILE}`);
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f‪-‮⁦-⁩​-‏﻿]/.test(text.replace(/^﻿/, ''))) out.fail('DESIGN.md contains a control, zero-width or bidi-override character');
  const bad = [
    [/(?:^|[^A-Za-z0-9])(?:https?|ftp|wss?|file|data|javascript|blob):/i, 'a URL scheme (http, https, data, javascript ...)'],
    [/(?:^|[\s("'`=[])\/\/[A-Za-z0-9]/, 'a protocol-relative URL'],
    [/\bwww\./i, 'a web address (www.)'],
    [/url\s*\(/i, 'url()'], [/@import\b/i, '@import'],
    [/\]\(/, 'a markdown link or image'], [/&#|&[A-Za-z][A-Za-z0-9]{1,10};/, 'an HTML entity'],
    [/(?:^|[^A-Za-z0-9-])[A-Za-z0-9-]{2,}\.(?:com|net|org|io|tw|dev|app|co|me|online|shop|store|xyz|info|cc|tv|ly|link|ru|site|top|cn)(?![A-Za-z0-9])/i, 'a bare domain name'],
    [/<!--/, 'an HTML comment'], [/<\/?[A-Za-z]/, 'an HTML tag'],
  ];
  for (const [re, what] of bad) if (re.test(text)) out.fail(`DESIGN.md must hold no external reference or markup: found ${what}`);
  let lines = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').split('\n');
  let front = null;
  if (lines[0] === '---') {
    const close = lines.indexOf('---', 1);
    if (close < 0) { out.fail('the YAML front matter has no closing "---" line'); return null; }
    front = lines.slice(1, close).join('\n');
    lines = lines.slice(close + 1);
  }
  const SEC = front === null ? SECTIONS : SECTIONS_V2;
  let fence = null, title = 0, cur = -1, jsonBlocks = [], blockStart = -1;
  const heads = [];
  lines.forEach((ln, n) => {
    const f = /^(`{3,}|~{3,})(.*)$/.exec(ln);
    if (fence) {
      if (f && f[1][0] === fence.ch && f[1].length >= fence.len && !f[2].trim()) { if (fence.json) jsonBlocks.push({ text: lines.slice(blockStart, n).join('\n'), section: cur }); fence = null; }
      return;
    }
    if (f) { fence = { ch: f[1][0], len: f[1].length, json: /^json\s*$/i.test(f[2].trim()) }; blockStart = n + 1; if (!fence.json && /json/i.test(f[2])) out.fail(`line ${n + 1}: a code fence must be exactly \`\`\`json for the brand block`); return; }
    if (/^# /.test(ln)) { title++; if (heads.length) out.fail(`line ${n + 1}: a second "# " title`); return; }
    const h = /^## (.*)$/.exec(ln);
    if (h) { heads.push(h[1].trim()); cur = heads.length - 1; }
  });
  if (fence) out.fail('an unclosed code fence');
  if (title !== 1 || !/^# \S/.test(lines.find((l) => l.trim()) || '')) out.fail(`DESIGN.md must ${front === null ? 'start with' : 'have, after the front matter,'} exactly one "# " title`);
  if (heads.length !== SEC.length || SEC.some((s, k) => !(heads[k] || '').startsWith(s))) out.fail(`DESIGN.md must have exactly these sections in order: ${SEC.map((s) => `## ${s}`).join(' / ')}`);
  if (front !== null) {
    if (jsonBlocks.length) out.fail('a DESIGN.md with a YAML front matter keeps its tokens there: no ```json block');
    const fb = Buffer.byteLength(front, 'utf8');
    if (fb > MAX_BLOCK) out.fail(`the front matter is ${fb} bytes, the limit is ${MAX_BLOCK}`);
    try { return fromV2(parseYamlSubset(front), out); } catch (e) { out.fail(`the front matter is not valid: ${e.message}`); return null; }
  }
  if (jsonBlocks.length !== 1) { out.fail(`DESIGN.md must hold exactly one \`\`\`json block (found ${jsonBlocks.length})`); return null; }
  if (jsonBlocks[0].section !== 0) out.fail('the json block must be inside section 一');
  const jb = Buffer.byteLength(jsonBlocks[0].text, 'utf8');
  if (jb > MAX_BLOCK) out.fail(`the json block is ${jb} bytes, the limit is ${MAX_BLOCK}`);
  try { return parseStrictJson(jsonBlocks[0].text); } catch (e) { out.fail(`the json block is not valid strict JSON: ${e.message}`); return null; }
}

export function validateBrand(b, out) {
  const v2 = b && b.format === 2;
  const N = v2 ? { block: 'front matter', palette: 'colors', fonts: 'typography', knobs: 'dials' } : { block: 'json block', palette: 'palette', fonts: 'fonts', knobs: 'knobs' };
  if (!v2 && !onlyKeys(b, ['version', 'palette', 'fonts', 'radius', 'button', 'knobs'], 'json block', out)) return false;
  if (v2 && V2_KEYS.some((k) => b[{ colors: 'palette', typography: 'fonts', dials: 'knobs' }[k] || k] === undefined)) return false;
  const n0 = out.fails.length;
  if (b.version !== (v2 ? 2 : 1)) out.fail(`${N.block}: version must be ${v2 ? 2 : 1}`);
  if (onlyKeys(b.palette, ROLES, N.palette, out)) for (const r of ROLES) if (typeof b.palette[r] !== 'string' || !HEX.test(b.palette[r])) out.fail(`${N.palette}.${r} must be a #RRGGBB colour`);
  if (onlyKeys(b.fonts, ['heading', 'body'], N.fonts, out)) {
    if (typeof b.fonts.heading !== 'string' || !/^(?:system|[a-z][a-z0-9-]{1,31})$/.test(b.fonts.heading)) out.fail(`${N.fonts}.heading must be "system" or a font pack id`);
    if (b.fonts.body !== 'system') out.fail(`${N.fonts}.body must be "system" (body text always uses the system font)`);
  }
  if (v2 && onlyKeys(b.spacing, SPACING, 'spacing', out)) {
    for (const k of SPACING) if (!isInt(b.spacing[k], 0, 256)) out.fail(`spacing.${k} must be an integer 0..256 (px)`);
    if (SPACING.some((k, i) => i && !(b.spacing[SPACING[i - 1]] < b.spacing[k]))) out.fail('spacing must satisfy xs < sm < md < lg < xl');
  }
  if (onlyKeys(b.radius, ['sm', 'md', 'lg'], 'radius', out)) {
    for (const k of ['sm', 'md', 'lg']) if (!isInt(b.radius[k], 0, 64)) out.fail(`radius.${k} must be an integer 0..64 (px)`);
    if (!(b.radius.sm < b.radius.md && b.radius.md < b.radius.lg)) out.fail('radius must satisfy sm < md < lg');
  }
  if (onlyKeys(b.button, ['shape', 'style'], 'button', out)) {
    if (!['square', 'soft', 'pill'].includes(b.button.shape)) out.fail('button.shape must be square, soft or pill');
    if (!['solid', 'outline'].includes(b.button.style)) out.fail('button.style must be solid or outline');
  }
  if (onlyKeys(b.knobs, ['variance', 'motion', 'density'], N.knobs, out)) for (const k of ['variance', 'motion', 'density']) if (!isInt(b.knobs[k], 1, 10)) out.fail(`${N.knobs}.${k} must be an integer 1..10`);
  return out.fails.length === n0;
}

/* ---- the font allow-list ---- */
export function loadPacks(root, out) {
  const file = path.join(root, 'fonts', 'packs.json');
  if (!existsSync(file)) return { exists: false, packs: [] };
  let m;
  try { m = parseStrictJson(readFileSync(file, 'utf8')); } catch (e) { out.fail(`fonts/packs.json is not valid strict JSON: ${e.message}`); return { exists: true, packs: [] }; }
  if (!m || typeof m !== 'object' || Array.isArray(m)) { out.fail('fonts/packs.json must be an object'); return { exists: true, packs: [] }; }
  for (const k of Object.keys(m)) if (!['_doc', 'version', 'packs'].includes(k)) out.fail(`fonts/packs.json: unknown key "${k}"`);
  if (m.version !== 1) out.fail('fonts/packs.json: version must be 1');
  if (!Array.isArray(m.packs)) { out.fail('fonts/packs.json: packs must be an array'); return { exists: true, packs: [] }; }
  if (m.packs.length > MAX_PACKS) out.fail(`fonts/packs.json: at most ${MAX_PACKS} packs`);
  const ids = new Set(), fams = new Set(), packs = [];
  m.packs.forEach((p, k) => {
    const w = `fonts/packs.json packs[${k}]`;
    if (!onlyKeys(p, ['id', 'family', 'role', 'subsetVersion', 'license', 'files', 'bytes', 'sha256'], w, out)) return;
    const n0 = out.fails.length;
    if (typeof p.id !== 'string' || !/^[a-z][a-z0-9-]{1,31}$/.test(p.id) || p.id === 'system') out.fail(`${w}: id must match [a-z][a-z0-9-]{1,31} and not be "system"`);
    else if (ids.has(p.id)) out.fail(`${w}: duplicate id "${p.id}"`); else ids.add(p.id);
    if (typeof p.family !== 'string' || !/^[A-Za-z][A-Za-z0-9 _-]{1,39}$/.test(p.family)) out.fail(`${w}: family must be a plain ASCII font-family alias (letters, digits, space, _ or -)`);
    else if (fams.has(p.family.toLowerCase())) out.fail(`${w}: duplicate family "${p.family}"`); else fams.add(p.family.toLowerCase());
    if (p.role !== 'heading') out.fail(`${w}: role must be "heading" (only headings may use a font file)`);
    if (typeof p.subsetVersion !== 'string' || !/^[A-Za-z0-9._-]{1,40}$/.test(p.subsetVersion)) out.fail(`${w}: subsetVersion must be a short version label`);
    if (onlyKeys(p.license, ['id', 'file'], `${w}.license`, out)) {
      if (!LICENSES.includes(p.license.id)) out.fail(`${w}.license.id must be one of ${LICENSES.join(', ')}`);
      if (typeof p.license.file !== 'string' || !/^fonts\/licenses\/[A-Za-z0-9._-]+$/.test(p.license.file)) out.fail(`${w}.license.file must be fonts/licenses/<file>`);
      else if (!existsSync(path.join(root, p.license.file))) out.fail(`${w}.license.file ${p.license.file} does not exist (the full licence text must be shipped)`);
    }
    if (onlyKeys(p.files, ['storefront', 'admin'], `${w}.files`, out)) for (const [site, def] of Object.entries(SITES)) {
      const f = p.files[site];
      if (typeof f !== 'string' || !new RegExp(`^${def.fontPrefix.replace(/[/.]/g, '\\$&')}[a-z0-9][a-z0-9._-]*\\.woff2$`).test(f)) out.fail(`${w}.files.${site} must be ${def.fontPrefix}<name>.woff2`);
    }
    if (!isInt(p.bytes, 1, MAX_FONT_BYTES)) out.fail(`${w}: bytes must be an integer 1..${MAX_FONT_BYTES} (the admin single-file limit)`);
    if (typeof p.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(p.sha256)) out.fail(`${w}: sha256 must be 64 lowercase hex characters`);
    if (out.fails.length === n0) packs.push(p);
  });
  return { exists: true, packs };
}
/* installed = both woff2 copies exist, are regular files, start with "wOF2", and equal the recorded size and sha256 */
export function packProblems(root, p) {
  const bad = [];
  for (const site of Object.keys(SITES)) {
    const rel = p.files[site], abs = path.join(root, rel);
    let st; try { st = lstatSync(abs); } catch { bad.push(`${rel} is not installed`); continue; }
    if (!st.isFile()) { bad.push(`${rel} is not a regular file`); continue; }
    const buf = readFileSync(abs);
    if (buf.length < 4 || buf.toString('latin1', 0, 4) !== 'wOF2') bad.push(`${rel} is not a woff2 file`);
    else if (buf.length !== p.bytes) bad.push(`${rel} is ${buf.length} bytes, the allow-list records ${p.bytes}`);
    else if (createHash('sha256').update(buf).digest('hex') !== p.sha256) bad.push(`${rel} does not match the recorded sha256`);
  }
  return bad;
}

/* ---- @font-face ---- */
function cssFiles(root, dir) {
  const out = [];
  const walk = (rel) => {
    let es; try { es = readdirSync(path.join(root, rel), { withFileTypes: true }); } catch { return; }
    for (const e of es) {
      const r = `${rel}/${e.name}`;
      if (e.isDirectory()) { if (e.name !== 'node_modules' && e.name !== '.git') walk(r); } else if (e.isFile() && /\.css$/i.test(e.name)) out.push(r);
    }
  };
  walk(dir); return out.sort();
}
export function fontFaces(root, site) {
  const found = [];
  for (const dir of SITES[site].cssDirs) for (const rel of cssFiles(root, dir)) {
    const css = stripComments(readFileSync(path.join(root, rel), 'utf8'));
    for (const m of css.matchAll(/@font-face\s*\{([^{}]*)\}/gi)) found.push({ file: rel, d: Object.fromEntries(decls(m[1]).map(([k, v]) => [k, v])) });
    if (/@font-face(?!\s*\{[^{}]*\})/i.test(css.replace(/@font-face\s*\{[^{}]*\}/gi, ''))) found.push({ file: rel, d: null });
  }
  return found;
}
const unq = (s) => String(s).trim().replace(/^(["'])(.*)\1$/, '$2');
function checkFontFaces(root, packs, out) {
  const used = {};
  for (const [site, def] of Object.entries(SITES)) {
    for (const ff of fontFaces(root, site)) {
      if (!ff.d) { out.fail(`${ff.file}: an @font-face block could not be read`); continue; }
      const fam = unq(ff.d['font-family'] || ''), pack = packs.find((p) => p.family === fam);
      if (!pack) { out.fail(`${ff.file}: @font-face "${fam}" is not a family of fonts/packs.json (only the curated heading fonts may be loaded)`); continue; }
      const src = ff.d.src || '';
      if (/local\s*\(/i.test(src)) { out.fail(`${ff.file}: @font-face "${fam}" must not use local()`); continue; }
      const urls = [...src.matchAll(/url\(\s*(["']?)([^)"']*)\1\s*\)/gi)].map((m) => m[2]);
      const rest = src.replace(/url\(\s*(["']?)[^)"']*\1\s*\)/gi, '').replace(/format\(\s*(["'])woff2\1\s*\)/gi, '').replace(/[\s,]/g, '');
      const want = pack.files[def.fontKey], dir = path.posix.dirname(ff.file);
      if (urls.length !== 1 || rest || !/format\(\s*["']woff2["']\s*\)/i.test(src)) { out.fail(`${ff.file}: @font-face "${fam}" src must be exactly one url(...) format("woff2")`); continue; }
      if (/^[A-Za-z][A-Za-z0-9+.-]*:|^\/\//.test(urls[0]) || path.posix.normalize(path.posix.join(dir, urls[0].replace(/^\.\//, ''))) !== want) { out.fail(`${ff.file}: @font-face "${fam}" must point at ${want} (relative to the stylesheet)`); continue; }
      if (!/^(swap|optional)$/i.test(unq(ff.d['font-display'] || ''))) { out.fail(`${ff.file}: @font-face "${fam}" needs font-display: swap or optional`); continue; }
      (used[pack.id] ||= new Set()).add(site);
    }
  }
  return used;
}

/* ---- tokens ---- */
function siteTokens(root, site, out) {
  const rel = SITES[site].tokens, file = path.join(root, rel);
  if (!existsSync(file)) { out.fail(`${rel} is missing`); return null; }
  return readTokens(readFileSync(file, 'utf8')).light;
}
function compareTokens(root, brand, packs, out) {
  const display = brand.fonts.heading === 'system' ? SYSTEM_STACK : `"${(packs.find((p) => p.id === brand.fonts.heading) || { family: '?' }).family}", ${SYSTEM_STACK}`;
  const r = brand.radius, shapePx = { square: '0', soft: `${r.md}`, pill: null }[brand.button.shape];
  const toks = {};
  for (const [site, def] of Object.entries(SITES)) {
    const t = siteTokens(root, site, out); toks[site] = t; if (!t) continue;
    const at = (name, msg) => `${def.tokens} --${name} ${msg}`;
    for (const role of ROLES) {
      if (def.skip.includes(role)) continue;
      if (!Object.hasOwn(t, role)) { if (def.required.includes(role)) out.fail(at(role, 'is missing (DESIGN.md palette role)')); continue; }
      const v = t[role];
      if (!HEX.test(v)) out.fail(at(role, `must be a #RRGGBB literal to be compared with DESIGN.md (found "${v}")`));
      else if (hexLow(v) !== hexLow(brand.palette[role])) out.fail(at(role, `is ${hexLow(v)} but DESIGN.md ${P(brand)}.${role} is ${hexLow(brand.palette[role])}`));
    }
    for (const k of ['sm', 'md', 'lg']) {
      const v = t[`r-${k}`], m = /^(\d+)px$/.exec(v || '');
      if (!m) out.fail(at(`r-${k}`, `must be an integer px value (found ${v === undefined ? 'nothing' : `"${v}"`})`));
      else if (Number(m[1]) !== r[k]) out.fail(at(`r-${k}`, `is ${m[1]}px but DESIGN.md radius.${k} is ${r[k]}`));
    }
    // strict CSS length: a bare "0", or an integer with px, or a number with rem (1rem = 16px); anything else is not a valid radius
    const b = t['btn-r'], bm = /^(?:(0)|(\d{1,4})px|(\d{1,3}(?:\.\d{1,3})?)rem)$/.exec(b || '');
    const bpx = bm ? (bm[1] ? 0 : bm[2] ? Number(bm[2]) : Number(bm[3]) * 16) : null;
    if (bpx === null) out.fail(at('btn-r', `must be 0, an integer px value or a rem value (found ${b === undefined ? 'nothing' : `"${b}"`})`));
    else if (shapePx === null ? bpx < 100 : bpx !== Number(shapePx)) out.fail(at('btn-r', `is ${b} but DESIGN.md button.shape "${brand.button.shape}" means ${shapePx === null ? '100px or more' : `${shapePx}px`}`));
    if (norm(t['f-sans'] ?? '') !== norm(SYSTEM_STACK)) out.fail(at('f-sans', 'must be the system font stack (body text never uses a font file)'));
    if (norm(t['f-display'] ?? '') !== norm(display)) out.fail(at('f-display', `must be ${display} for fonts.heading "${brand.fonts.heading}"`));
    if (t['f-serif'] !== undefined && ![SYSTEM_STACK, display].map(norm).includes(norm(t['f-serif']))) out.fail(at('f-serif', 'must be the system font stack or the heading font stack'));
  }
  return toks;
}

/* ---- effective tokens: the governed custom properties are declared ONLY in the one canonical block ----
   compareTokens reads the first-class :root block; a later `html:root { --btn-r: 0 }`, a declaration inside @media / @supports / @layer,
   `body { --paper: red }` or a copy in theme.css would WIN in the browser while the guard still sees the canonical value. So every
   other declaration of a governed name in the design CSS of either site is a failure. The one allowance: palette roles (not the brand
   mirrors) inside `@media (prefers-color-scheme: dark) { :root { ... } }` of the token file. */
export function baseResolves(root, ref) {
  if (typeof ref !== 'string' || !ref.trim() || ref.startsWith('-')) return false;
  try { execFileSync('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] }); return true; } catch { return false; }
}
export const GOVERNED = [...ROLES, 'r-sm', 'r-md', 'r-lg', 'btn-r', 'f-sans', 'f-display', 'f-serif'];
const DARK_MEDIA = /^@media\s*\(\s*prefers-color-scheme\s*:\s*dark\s*\)$/i;
function checkEffectiveTokens(root, out) {
  const nameRe = new RegExp(`--(?:${[...GOVERNED].sort((a, b) => b.length - a.length).join('|')})\\s*:`, 'g');
  for (const [site, def] of Object.entries(SITES)) {
    for (const dir of def.cssDirs) for (const rel of cssFiles(root, dir)) {
      const css = stripComments(readFileSync(path.join(root, rel), 'utf8'));
      const isTok = rel === def.tokens, canonical = new Set(), seen = new Set();
      let allowed = 0;
      for (const r of parseRules(css)) {
        const sel = r.sel.trim();
        for (const [k] of decls(r.body)) {
          if (!k.startsWith('--') || !GOVERNED.includes(k.slice(2))) continue;
          const name = k.slice(2);
          const canon = isTok && sel === ':root' && r.at.length === 0;
          const dark = isTok && sel === ':root' && r.at.length === 1 && DARK_MEDIA.test(r.at[0].replace(/\s+/g, ' ')) && ROLES.includes(name) && !BRAND_ROLES.includes(name);
          if (canon) {
            canonical.add(r);
            if (seen.has(name)) out.fail(`${rel}: --${name} is declared twice in the token block`);
            seen.add(name);
          } else if (!dark) { out.fail(`${rel}: --${name} is governed by DESIGN.md and may only be declared in the :root block of ${def.tokens}${r.at.length ? ` (found inside ${r.at.join(' ')})` : ''}, not in "${sel.slice(0, 60)}". For a local, scoped value use a DIFFERENT custom property name (for example --hero-ink) and read it with var(--hero-ink)`); }
          allowed++;
        }
      }
      if (canonical.size > 1) out.fail(`${rel}: the governed tokens must live in ONE :root block (found ${canonical.size})`);
      const textual = (css.match(nameRe) || []).length;
      if (textual > allowed) out.fail(`${rel}: ${textual - allowed} declaration(s) of DESIGN.md-governed custom properties the check cannot attribute to the token block (nested rule or unreadable block): not allowed`);
      if (/--[A-Za-z0-9_-]*\\/.test(css)) out.fail(`${rel}: an escaped custom-property name is not allowed in the design CSS`);
    }
  }
}

/* ---- brand colours: read-only mirrors ---- */
function gitShow(root, ref, rel) {
  try { return execFileSync('git', ['show', `${ref}:${rel}`], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 4 << 20 }); } catch { return null; }
}
function checkBrand(root, brand, toks, opts, out) {
  const { base } = opts, brandAccent = opts.brandAccent && hexLow(opts.brandAccent), brandPrimary = opts.brandPrimary && hexLow(opts.brandPrimary);
  if (brandAccent) {
    if (hexLow(brand.palette.accent) !== brandAccent) out.fail(`DESIGN.md ${P(brand)}.accent is ${hexLow(brand.palette.accent)} but the shop's 品牌設定 accent is ${brandAccent} (the mirror is read-only)`);
    if (toks.storefront && toks.storefront.accent && hexLow(toks.storefront.accent) !== brandAccent) out.fail(`public/styles.css --accent is ${hexLow(toks.storefront.accent)} but the shop's 品牌設定 accent is ${brandAccent}`);
  }
  if (brandPrimary && hexLow(brand.palette['brand-primary']) !== brandPrimary) out.fail(`DESIGN.md ${P(brand)}.brand-primary is ${hexLow(brand.palette['brand-primary'])} but the shop's 品牌設定 primary is ${brandPrimary} (the mirror is read-only)`);
  if (!base) return;
  const old = gitShow(root, base, 'DESIGN.md');
  if (old === null) { out.note(`no DESIGN.md at ${base}: a new brand base, nothing to compare the brand mirrors with`); return; }
  const quiet = { fails: [], fail(m) { this.fails.push(m); }, warn() {}, note() {} };
  const parsed = parseDesignMd(old, quiet), ob = parsed && validateBrand(parsed, quiet) ? parsed : null;
  if (!ob) {
    // the base DESIGN.md is unreadable, so its mirrors cannot be compared. The branch carries a valid one (we are past validation), i.e. it fixes the file:
    // allowed, but loud (a reviewer must read the whole change), and the mirrors are still held to the base TOKENS below.
    out.warn(`DESIGN.md at ${base} is not a valid brand base (${quiet.fails[0] || 'unreadable'}); this branch replaces it with a valid one, which cannot be compared with the old mirrors: review the whole file`);
  } else {
    if (brand.version < ob.version) out.fail(`DESIGN.md version must not go back (${ob.version} at the base, ${brand.version} here)`);
    for (const k of BRAND_ROLES) if (hexLow(ob.palette[k]) !== hexLow(brand.palette[k])) out.fail(`DESIGN.md ${P(brand)}.${k} changed from ${hexLow(ob.palette[k])} to ${hexLow(brand.palette[k])}: brand colours are set only in 品牌設定`);
  }
  const tokOld = (site) => { const t = gitShow(root, base, SITES[site].tokens); return t === null ? null : readTokens(t).light; };
  const so = tokOld('storefront'), ao = tokOld('admin');
  if (so && toks.storefront && so.accent !== undefined && so.accent !== toks.storefront.accent) out.fail(`public/styles.css --accent changed (${so.accent} to ${toks.storefront.accent}): the storefront accent is set only by 品牌設定`);
  for (const k of BRAND_ROLES) if (ao && toks.admin && ao[k] !== toks.admin[k]) out.fail(`admin/design/tokens.css --${k} changed (${ao[k]} to ${toks.admin[k]}): brand colours are set only in 品牌設定`);
  if (!ob) { // the mirrors still have to agree with the base tokens
    if (so && HEX.test(so.accent || '') && hexLow(so.accent) !== hexLow(brand.palette.accent)) out.fail(`DESIGN.md ${P(brand)}.accent (${hexLow(brand.palette.accent)}) differs from the storefront --accent at ${base} (${hexLow(so.accent)})`);
    if (ao && HEX.test(ao['brand-primary'] || '') && hexLow(ao['brand-primary']) !== hexLow(brand.palette['brand-primary'])) out.fail(`DESIGN.md ${P(brand)}.brand-primary differs from the admin --brand-primary at ${base}`);
  }
}

/* ---- driver ---- */
export function check(root, opts = {}) {
  const out = { fails: [], warns: [], notes: [], fail(m) { this.fails.push(m); }, warn(m) { this.warns.push(m); }, note(m) { this.notes.push(m); } };
  // fail closed: a --base that does not resolve to a commit is an environment error, never "a new brand base" (absent only counts when the ref resolves)
  if (opts.base !== undefined && !baseResolves(root, opts.base)) { out.badBase = true; out.fail(`--base ${JSON.stringify(opts.base)} does not resolve to a commit in this repository (an empty or unknown ref is refused, not treated as "no base")`); return out; }
  const file = path.join(root, 'DESIGN.md');
  if (!existsSync(file)) {
    // a base that has a brand base but a branch that has none = the brand base was deleted (also caught by check-scope for bundles)
    if (opts.base && gitShow(root, opts.base, 'DESIGN.md') !== null) { out.fail(`DESIGN.md exists at ${opts.base} and is gone: the brand base cannot be deleted by a design branch`); return out; }
    out.note('no DESIGN.md: nothing to check'); out.skipped = true; return out;
  }
  let st; try { st = lstatSync(file); } catch { /* raced */ }
  if (!st || !st.isFile()) { out.fail('DESIGN.md must be a regular file'); return out; }
  const text = readFileSync(file, 'utf8');
  const brand = parseDesignMd(text, out);
  const packSet = loadPacks(root, out);
  const packs = packSet.packs;
  const used = checkFontFaces(root, packs, out);
  if (!brand || !validateBrand(brand, out)) return out;
  const h = brand.fonts.heading;
  if (h !== 'system') {
    const p = packs.find((x) => x.id === h);
    if (!p) out.fail(`fonts.heading "${h}" is not in fonts/packs.json${packSet.exists ? '' : ' (the file is missing)'}: choose "system" or an id of the allow-list`);
    else {
      for (const m of packProblems(root, p)) out.fail(`font pack "${h}": ${m}`);
      for (const site of Object.keys(SITES)) if (!used[h] || !used[h].has(site)) out.fail(`font pack "${h}" has no valid @font-face on the ${site} (a human writes it, see fonts/README.md)`);
    }
  }
  const toks = compareTokens(root, brand, packs, out);
  checkEffectiveTokens(root, out);
  checkBrand(root, brand, toks, opts, out);
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const a = process.argv.slice(2);
  const val = (f) => { const i = a.indexOf(f); return i < 0 ? undefined : a[i + 1]; };
  const known = ['--root', '--base', '--brand-accent', '--brand-primary'];
  const usage = () => { console.error('usage: node scripts/check-design-md.mjs [--root DIR] [--base <git ref>] [--brand-accent #RRGGBB] [--brand-primary #RRGGBB]'); process.exit(2); };
  for (let i = 0; i < a.length; i++) { if (!known.includes(a[i])) usage(); i++; if (a[i] === undefined || (a[i].startsWith('--') && a[i - 1] !== '--base')) usage(); }
  const root = path.resolve(val('--root') ?? path.join(path.dirname(fileURLToPath(import.meta.url)), '..'));
  const colour = (f) => { const v = val(f); if (v === undefined) return undefined; if (!HEX.test(v)) { console.error(`${f} must be #RRGGBB`); process.exit(2); } return hexLow(v); };
  if (a.includes('--base') && !baseResolves(root, val('--base'))) { console.error(`--base ${JSON.stringify(val('--base') ?? '')} does not resolve to a commit in ${root}: refusing to guess (exit 2)`); process.exit(2); }
  const out = check(root, { base: val('--base'), brandAccent: colour('--brand-accent'), brandPrimary: colour('--brand-primary') });
  for (const m of out.notes) console.log(`note  ${m}`);
  for (const m of out.warns) console.log(`WARN  ${m}`);
  for (const m of out.fails) console.log(`FAIL  ${m}`);
  console.log(out.fails.length ? `design-md guard: ${out.fails.length} failure(s)` : out.skipped ? 'design-md guard ok (no DESIGN.md)' : 'design-md guard ok');
  process.exit(out.badBase ? 2 : out.fails.length ? 1 : 0);
}
