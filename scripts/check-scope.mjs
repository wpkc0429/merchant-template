#!/usr/bin/env node
/* check-scope.mjs: root-level scope rule for AI edit sessions in the merchant monorepo.
   No dependencies (Node 18+).

     node scripts/check-scope.mjs storefront --base <git ref>
     node scripts/check-scope.mjs admin      --base <git ref>
     node scripts/check-scope.mjs bundle     --base <git ref>
     node scripts/check-scope.mjs brand-sync --base <git ref> --brand-accent #RRGGBB --brand-primary #RRGGBB   (TRUSTED COORDINATOR ONLY)

   storefront  may change only the storefront design layer (template.json sites.storefront.designPaths):
                 public/app.js, public/content.js, public/styles.css, public/index.html, public/assets/**
               and then runs `scripts/check-layers.mjs --check`.
   admin       may change only admin/design/** (template.json sites.admin.designPaths)
               and then runs `admin/scripts/check-design.mjs --base <ref>` (run from admin/).
   bundle      (dual-site design request, branch `design/bundle-*`) may change the UNION of both sites' design paths
               plus template.json `sharedDesignPaths` (the shop's brand base, default ["DESIGN.md"]), and then runs BOTH
               site guards: `check-layers.mjs --check` and `admin/scripts/check-design.mjs` (without --base: that flag
               rejects every non-admin file, the scope rule above is the bundle's scope check).
               `sharedDesignPaths` are changeable ONLY in bundle mode: storefront and admin sessions still refuse them.
   brand-sync  (v0.14.1; ONLY the platform's trusted coordinator, for its mechanical brand mirror sync commit; never a design session, never
               guards.yml) accepts exactly: DESIGN.md, public/styles.css, admin/design/tokens.css as the only changed files, and in them ONLY
               same-line #RRGGBB value edits of DESIGN.md palette.accent / palette.brand-primary (inside the json block; in a format 2 DESIGN.md
               colors.accent / colors.brand-primary inside the YAML front matter), the top-level storefront
               --accent and the admin --accent / --brand-primary (no added, removed or otherwise changed line, no line-ending change). It then runs
               both site guards and `check-design-md.mjs` WITHOUT --base but with --brand-accent / --brand-primary, which must be passed explicitly
               (the platform's values; never read from the patch): the DESIGN.md mirrors and the storefront --accent must equal them, and so must the
               admin --accent / --brand-primary when declared. The brand flags are refused in every other mode, and brand-sync refuses everything else.
   All other modes then also run `scripts/check-design-md.mjs` (the brand base DESIGN.md and the heading-font allow-list fonts/packs.json against both
   sites' tokens; a no-op without a DESIGN.md).
   (D20) merchant.headers.json and public/_headers (the storefront CSP origins and their rendering) are never in scope for either site.
   Neither site may touch the other's directory, the locked commerce/core layers, or any
   repo-root file. "Changed" = `git diff --name-only <ref>` plus untracked, non-ignored files.
   Exit: 0 ok, 1 violation, 2 usage/environment error. */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { readTokens } from './check-uiux.mjs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const site = argv[0];
const HEX6 = /^#[0-9a-fA-F]{6}$/;
const brandSync = site === 'brand-sync';
// exact argument grammar: <mode> --base <ref> [--brand-accent #hex --brand-primary #hex (brand-sync only, both required)]; no repeats, no extras
const usage = () => {
  console.error('usage: node scripts/check-scope.mjs <storefront|admin|bundle> --base <git ref>\n       node scripts/check-scope.mjs brand-sync --base <git ref> --brand-accent #RRGGBB --brand-primary #RRGGBB (trusted coordinator only)');
  process.exit(2);
};
const flags = {};
{
  const allowed = brandSync ? ['--base', '--brand-accent', '--brand-primary'] : ['--base'];
  const rest = argv.slice(1);
  if (rest.length % 2) usage();
  for (let i = 0; i < rest.length; i += 2) {
    if (!allowed.includes(rest[i]) || flags[rest[i]] !== undefined || rest[i + 1] === undefined || (rest[i + 1].startsWith('--') && rest[i] !== '--base')) usage();
    flags[rest[i]] = rest[i + 1];
  }
}
const base = flags['--base'] ?? null;
if (!['storefront', 'admin', 'bundle', 'brand-sync'].includes(site) || !base || base.startsWith('-')) usage();
if (brandSync && !(HEX6.test(flags['--brand-accent'] || '') && HEX6.test(flags['--brand-primary'] || ''))) {
  console.error('brand-sync needs --brand-accent and --brand-primary, both #RRGGBB (the platform\'s values)');
  process.exit(2);
}

const git = (...a) => execFileSync('git', a, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
let changed;
try {
  changed = [...new Set([
    ...git('diff', '--name-only', '--no-renames', base).split(/\r?\n/),
    ...git('diff', '--name-only', '--no-renames', '--cached', base).split(/\r?\n/), // staged but absent from the work tree
    ...git('diff', '--name-only', '--no-renames', base, 'HEAD').split(/\r?\n/),     // committed
    ...git('ls-files', '--others', '--exclude-standard').split(/\r?\n/),
  ].map((l) => l.trim()).filter(Boolean))];
} catch (e) {
  console.error(`cannot read the diff against "${base}": ${(e.stderr || e.message).toString().trim()}`);
  process.exit(2);
}

// The design paths come from template.json: a path ending in "/" is a directory prefix, anything else is one file.
// Read from the BASE ref when possible, so a branch cannot widen its own scope by editing template.json.
let tpl = {};
if (!brandSync) try { tpl = JSON.parse(git('show', `${base}:template.json`)); }
catch (e) { console.error(`cannot read template.json at the base ref "${base}": ${(e.stderr || e.message).toString().trim()}`); process.exit(2); }
const sitePaths = (name) => {
  const p = tpl.sites?.[name]?.designPaths;
  if (!Array.isArray(p) || !p.length) { console.error(`template.json has no sites.${name}.designPaths`); process.exit(2); }
  return p;
};
let designPaths;
if (site === 'bundle') {
  // A list entry must be a clean repo-relative path (no "..", no absolute path, no backslash, no empty or "." segment).
  const clean = (p) => typeof p === 'string' && p !== '' && !p.startsWith('/') && !p.includes(String.fromCharCode(92)) && !/^[A-Za-z]:/.test(p) && !p.split('/').some((seg, i, arr) => seg === '..' || seg === '.' || (seg === '' && i !== arr.length - 1));
  const shared = tpl.sharedDesignPaths === undefined ? ['DESIGN.md'] : tpl.sharedDesignPaths;
  if (!Array.isArray(shared) || !shared.length || !shared.every(clean)) { console.error('template.json sharedDesignPaths must be a non-empty list of clean repo-relative paths'); process.exit(2); }
  const locked = [...(tpl.lockedPaths || []), ...(tpl.merchantOwnedPaths || [])];
  const overlap = (x, y) => (x.endsWith('/') ? y.startsWith(x) : x === y) || (y.endsWith('/') && x.startsWith(y));
  for (const p of shared) if (locked.some((l) => overlap(l, p))) { console.error(`template.json sharedDesignPaths entry "${p}" overlaps a locked path`); process.exit(2); }
  designPaths = [...new Set([...sitePaths('storefront'), ...sitePaths('admin'), ...shared])];
} else if (!brandSync) designPaths = sitePaths(site);
// D20: the storefront CSP origins are HUMAN-owned. Whatever template.json lists as design paths, an AI edit session may never change the
// merchant's origin config, its rendering, the core template or the renderer (a hostile design layer could otherwise widen its own egress).
const NEVER = ['merchant.headers.json', 'public/_headers', 'scripts/headers.core.txt', 'scripts/render-headers.mjs'];
const allowed = (f) => !NEVER.includes(f) && designPaths.some((p) => (p.endsWith('/') ? f.startsWith(p) : f === p));
// Only regular files may change inside the design paths: a symlink (120000) or a submodule / gitlink (160000) could point
// outside the allowed set whatever its name. Checked in the work tree, the index and HEAD (a committed entry counts too).
const irregularFile = (f) => {
  try { const st = lstatSync(path.join(ROOT, f)); if (!st.isFile()) return true; } catch { /* deleted or absent in the work tree */ }
  for (const out of [git('ls-files', '-s', '--', f), git('ls-tree', 'HEAD', '--', f)]) {
    for (const line of out.split(String.fromCharCode(10))) { const m = line.match(/^([0-7]{6}) /); if (m && m[1] !== '100644' && m[1] !== '100755') return true; }
  }
  return false;
};
const run = (script, args, cwd) => spawnSync(process.execPath, [script, ...args], { cwd, stdio: 'inherit' }).status ?? 2;

/* ---- brand-sync: the platform coordinator's mechanical brand mirror sync (v0.14.1). The template.json design paths are NOT used: the file set is fixed here. ---- */
if (brandSync) {
  const accent = flags['--brand-accent'].toLowerCase(), primary = flags['--brand-primary'].toLowerCase();
  const FILES = ['DESIGN.md', 'public/styles.css', 'admin/design/tokens.css'];
  const keyRe = {
    'DESIGN.md': /^(\s*"(accent|brand-primary)"\s*:\s*")(#[0-9a-fA-F]{6})("\s*,?\s*)$/,
    'public/styles.css': /^(\s*(--accent)\s*:\s*)(#[0-9a-fA-F]{6})(\s*;.*)$/,
    'admin/design/tokens.css': /^(\s*(--accent|--brand-primary)\s*:\s*)(#[0-9a-fA-F]{6})(\s*;.*)$/,
  };
  // format 2 DESIGN.md: the two mirrors are indented "accent: "#RRGGBB"" lines of the colors mapping (check-design-md then proves the file)
  const DESIGN_MD_YAML = /^(  (accent|brand-primary):[ ]+")(#[0-9a-fA-F]{6})("[ \t\r]*)$/;
  const fail = [];
  for (const f of changed) if (!FILES.includes(f)) fail.push(`${f}: not a brand mirror file`);
  for (const f of changed) if (FILES.includes(f) && irregularFile(f)) fail.push(`${f}: not a regular file`);
  // Blank every CSS comment (same length, newlines kept) so a token-looking line inside a comment is never taken for a declaration.
  const blankComments = (t) => t.replace(/\/\*[\s\S]*?(\*\/|$)/g, (c) => c.replace(/[^\n]/g, ' '));
  // Selector context at the start of each line (outermost first): a declaration line must sit directly inside a top-level `:root` block.
  const contexts = (t) => {
    const stack = [], out = [];
    let sel = '';
    for (const line of blankComments(t).split('\n')) {
      out.push(stack.join(' | '));
      for (const ch of line) {
        if (ch === '{') { stack.push(sel.trim()); sel = ''; } else if (ch === '}') { stack.pop(); sel = ''; } else if (ch === ';') sel = ''; else sel += ch;
      }
      sel += ' ';
    }
    return out;
  };
  const modeOf = (out) => { const m = out.match(/^([0-7]{6}) /); return m ? m[1] : null; };
  // Judge one version of one file against the base text. `label` says which copy this is (HEAD, index or work tree).
  const judge = (f, label, old, now) => {
    const bad = [];
    if (old === now) return bad;
    const a = old.split('\n'), b = now.split('\n');
    if (a.length !== b.length) return [`${f} (${label}): lines were added or removed`];
    const css = f !== 'DESIGN.md';
    // DESIGN.md: edits only inside the token block: the YAML front matter (format 2, the file starts with a "---" line) or the (one) ```json
    // block (legacy format 1). The format is taken from the BASE text, so a sync can never switch it.
    let lo = 0, hi = a.length - 1, kre = keyRe[f];
    if (!css && a[0].replace(/^\uFEFF/, '').trimEnd() === '---') {
      const close = a.findIndex((l, i) => i > 0 && l.trimEnd() === '---');
      if (close < 0) return ['DESIGN.md: the front matter at the base is not closed'];
      lo = 1; hi = close - 1; kre = DESIGN_MD_YAML;
    } else if (!css) {
      const open = a.findIndex((l) => l.trim() === '```json');
      const close = open < 0 ? -1 : a.findIndex((l, i) => i > open && l.trim().startsWith('```'));
      if (open < 0 || close < 0) return ['DESIGN.md: no json block at the base'];
      lo = open + 1; hi = close - 1;
    }
    const ca = css ? blankComments(old).split('\n') : a, cb = css ? blankComments(now).split('\n') : b;
    const ctxA = css ? contexts(old) : null;
    // exactly one canonical declaration per key, in both versions
    const count = (lines, key) => lines.filter((l, i) => i >= lo && i <= hi && (l.match(kre) || [])[2] === key).length;
    const seen = new Set();
    for (let i = 0; i < a.length; i++) {
      if (a[i] === b[i]) continue;
      const m = ca[i].match(kre), n = cb[i].match(kre);
      if (i < lo || i > hi || !m || !n || a[i].replace(m[3], '#') !== b[i].replace(n[3], '#') || m[1] !== n[1] || m[4] !== n[4] || m[2] !== n[2] || seen.has(m[2])
        || count(ca, m[2]) !== 1 || count(cb, m[2]) !== 1 || (css && ctxA[i] !== ':root')) { bad.push(`${f}:${i + 1} (${label}): not a same-line value edit of the single canonical brand token`); continue; }
      seen.add(m[2]);
      const want = /primary/.test(m[2]) ? primary : accent;
      if (n[3].toLowerCase() !== want) bad.push(`${f}:${i + 1} (${label}): ${m[2]} is ${n[3].toLowerCase()}, the platform brand value is ${want}`);
    }
    return bad;
  };
  for (const f of FILES) {
    const tryGit = (...x) => { try { return git(...x); } catch { return null; } };
    const old = tryGit('show', `${base}:${f}`);
    const copies = [['HEAD', tryGit('show', `HEAD:${f}`)], ['index', tryGit('show', `:${f}`)]];
    let wt = null; try { wt = readFileSync(path.join(ROOT, f), 'utf8'); } catch { /* absent */ }
    copies.push(['work tree', wt]);
    if (old === null) { if (f === 'DESIGN.md') fail.push('DESIGN.md: absent at the base (a brand sync needs the brand base)'); if (copies.some(([, t]) => t !== null)) fail.push(`${f}: may not be added by a brand sync`); continue; }
    if (copies.some(([, t]) => t === null)) { fail.push(`${f}: may not be deleted by a brand sync`); continue; }
    // every copy (the commit, the index and the work tree) must be a pure brand sync of the base, so the checked content is the content that lands
    for (const [label, t] of copies) fail.push(...judge(f, label, old, t));
    // file mode: unchanged against the base in the commit and the index; the work tree exec bit too where the file system has one
    const bm = modeOf(tryGit('ls-tree', base, '--', f) || '');
    for (const [label, out] of [['HEAD', tryGit('ls-tree', 'HEAD', '--', f)], ['index', tryGit('ls-files', '-s', '--', f)]]) {
      if (modeOf(out || '') !== bm) fail.push(`${f} (${label}): file mode differs from the base`);
    }
    if (process.platform !== 'win32') {
      try { if (((lstatSync(path.join(ROOT, f)).mode & 0o111) !== 0) !== (bm === '100755')) fail.push(`${f} (work tree): file mode differs from the base`); } catch { /* checked above */ }
    }
  }
  if (fail.length) {
    console.error('SCOPE CHECK FAILED (brand-sync): only same-line #RRGGBB edits of the brand tokens in DESIGN.md, public/styles.css and admin/design/tokens.css are allowed:');
    for (const m of fail) console.error(`  x ${m}`);
    process.exit(1);
  }
  console.log(`ok  scope (brand-sync): ${changed.length} changed file(s), brand token values only`);
  // admin tokens: --accent / --brand-primary equal the platform values when declared (check-design-md does not compare them with the platform)
  let adminBad = 0;
  try {
    const light = readTokens(readFileSync(path.join(ROOT, 'admin/design/tokens.css'), 'utf8')).light || {};
    for (const [k, want] of [['accent', accent], ['brand-primary', primary]]) {
      if (light[k] !== undefined && String(light[k]).trim().toLowerCase() !== want) { console.error(`  x admin/design/tokens.css --${k} is ${light[k]}, the platform brand value is ${want}`); adminBad = 1; }
    }
  } catch { /* no admin tokens file: nothing declared */ }
  const codes = [adminBad, run('scripts/check-layers.mjs', ['--check'], ROOT), run('scripts/check-design.mjs', [], path.join(ROOT, 'admin')),
    run('scripts/check-design-md.mjs', ['--brand-accent', accent, '--brand-primary', primary], ROOT)];
  process.exit(codes.includes(1) ? 1 : (codes.find((c) => c !== 0) ?? 0));
}

const bad = changed.filter((f) => f.includes('..') || !allowed(f) || irregularFile(f));
if (bad.length) {
  console.error(`SCOPE CHECK FAILED (${site}): only the ${site === 'bundle' ? 'bundle (both sites + shared)' : site} design paths (${designPaths.join(', ')}) may change (and only as regular files, no symlink or submodule):`);
  for (const f of bad) console.error(`  x ${f}`);
  process.exit(1);
}
// A shared brand file (e.g. DESIGN.md) that exists at the base ref may not be deleted by a bundle: deleting it would switch the brand base guard off.
if (site === 'bundle') {
  const gone = (tpl.sharedDesignPaths === undefined ? ['DESIGN.md'] : tpl.sharedDesignPaths).filter((p) => {
    if (p.endsWith('/')) return false;
    try { git('cat-file', '-e', `${base}:${p}`); } catch { return false; }
    return !existsSync(path.join(ROOT, p));
  });
  if (gone.length) { console.error('SCOPE CHECK FAILED (bundle): a shared brand file that exists at the base ref was deleted:'); for (const f of gone) console.error(`  x ${f}`); process.exit(1); }
}
console.log(`ok  scope (${site}): ${changed.length} changed file(s), all in scope`);

const adminGuard = (a) => run('scripts/check-design.mjs', a, path.join(ROOT, 'admin'));
// The brand base guard (DESIGN.md + fonts/packs.json vs both sites' tokens) runs in every mode, so a token change that is not mirrored in
// DESIGN.md (or the reverse) can only pass as a bundle that changes both. No DESIGN.md in the repo: it does nothing.
const brandGuard = () => run('scripts/check-design-md.mjs', ['--base', base], ROOT); // --base: the brand mirrors and the accent tokens may not change, the file may not be deleted
// all guards of the mode always run (no short-circuit); a violation (1) beats an environment error (2) beats ok (0)
const codes = site === 'admin' ? [adminGuard(['--base', base]), brandGuard()]
  : site === 'storefront' ? [run('scripts/check-layers.mjs', ['--check'], ROOT), brandGuard()]
  : [run('scripts/check-layers.mjs', ['--check'], ROOT), adminGuard([]), brandGuard()];
const code = codes.includes(1) ? 1 : (codes.find((c) => c !== 0) ?? 0);
process.exit(code);
