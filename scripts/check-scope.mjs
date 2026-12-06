#!/usr/bin/env node
/* check-scope.mjs: root-level scope rule for AI edit sessions in the merchant monorepo.
   No dependencies (Node 18+).

     node scripts/check-scope.mjs storefront --base <git ref>
     node scripts/check-scope.mjs admin      --base <git ref>
     node scripts/check-scope.mjs bundle     --base <git ref>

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
   All modes then also run `scripts/check-design-md.mjs` (the brand base DESIGN.md and the heading-font allow-list fonts/packs.json against both
   sites' tokens; a no-op without a DESIGN.md).
   (D20) merchant.headers.json and public/_headers (the storefront CSP origins and their rendering) are never in scope for either site.
   Neither site may touch the other's directory, the locked commerce/core layers, or any
   repo-root file. "Changed" = `git diff --name-only <ref>` plus untracked, non-ignored files.
   Exit: 0 ok, 1 violation, 2 usage/environment error. */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, lstatSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const site = argv[0];
const bi = argv.indexOf('--base');
const base = bi >= 0 ? argv[bi + 1] : null;
if (!['storefront', 'admin', 'bundle'].includes(site) || !base) {
  console.error('usage: node scripts/check-scope.mjs <storefront|admin|bundle> --base <git ref>');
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
let tpl;
try { tpl = JSON.parse(git('show', `${base}:template.json`)); }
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
} else designPaths = sitePaths(site);
// D20: the storefront CSP origins are HUMAN-owned. Whatever template.json lists as design paths, an AI edit session may never change the
// merchant's origin config, its rendering, the core template or the renderer (a hostile design layer could otherwise widen its own egress).
const NEVER = ['merchant.headers.json', 'public/_headers', 'scripts/headers.core.txt', 'scripts/render-headers.mjs'];
const allowed = (f) => !NEVER.includes(f) && designPaths.some((p) => (p.endsWith('/') ? f.startsWith(p) : f === p));
// Only regular files may change inside the design paths: a symlink (120000) or a submodule / gitlink (160000) could point
// outside the allowed set whatever its name. Checked in the work tree, the index and HEAD (a committed entry counts too).
const irregular = (f) => {
  try { const st = lstatSync(path.join(ROOT, f)); if (!st.isFile()) return true; } catch { /* deleted or absent in the work tree */ }
  for (const out of [git('ls-files', '-s', '--', f), git('ls-tree', 'HEAD', '--', f)]) {
    for (const line of out.split(String.fromCharCode(10))) { const m = line.match(/^([0-7]{6}) /); if (m && m[1] !== '100644' && m[1] !== '100755') return true; }
  }
  return false;
};
const bad = changed.filter((f) => f.includes('..') || !allowed(f) || irregular(f));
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

const run = (script, args, cwd) => spawnSync(process.execPath, [script, ...args], { cwd, stdio: 'inherit' }).status ?? 2;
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
