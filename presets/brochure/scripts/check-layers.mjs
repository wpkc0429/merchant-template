#!/usr/bin/env node
/* Layer guard of a brochure site. No dependencies.

     node scripts/check-layers.mjs            check the design layer and the site's own files
     node scripts/check-layers.mjs --check    also compare the locked core with scripts/core.manifest.json
     node scripts/check-layers.mjs --update   rewrite the manifest: a person, after a reviewed core change, never an AI session

   It has the same name and arguments as the storefront guard, so scripts/check-scope.mjs and the AI edit service use it unchanged.
   Exit: 0 ok, 1 violation, 2 usage. */
import { existsSync, lstatSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { readConfig } from '../core/config.js';
import { headersFile } from '../core/headers.js';
import { tokenize } from '../core/html.js';
import { VIEWS } from '../core/pages.js';
import { compile } from '../core/template.js';
import { FILE as CONTENT, schemaProblems } from './content-schema.mjs';
import { formProblems } from './form-definitions.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MANIFEST = 'scripts/core.manifest.json';
const args = process.argv.slice(2);
if (args.length > 1 || (args[0] && !['--check', '--update'].includes(args[0]))) {
  console.error('usage: node scripts/check-layers.mjs [--check | --update]');
  process.exit(2);
}

const errors = [], warnings = [];
const fail = (m) => errors.push(m);
const attempt = (what, fn) => { try { return fn(); } catch (e) { fail(`${what}${e.message}`); return null; } };
const read = (f) => readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n');
function walk(dir) {
  if (!existsSync(path.join(ROOT, dir))) return [];
  return readdirSync(path.join(ROOT, dir)).flatMap((n) => {
    const f = `${dir}/${n}`, st = lstatSync(path.join(ROOT, f));
    if (st.isDirectory()) return walk(f);
    if (!st.isFile()) fail(`${f}: only regular files are allowed`);
    return st.isFile() ? [f] : [];
  }).sort();
}

const template = JSON.parse(read('template.json'));

/* ---- design layer ---- */
const wanted = VIEWS.map((v) => `views/${v}.html`);
const views = walk('views'), withForm = {}, compiled = {};
for (const f of views) if (!wanted.includes(f)) fail(`${f}: unknown view (the views are ${VIEWS.join(', ')})`);
for (const f of wanted) {
  if (!views.includes(f)) fail(`${f}: missing`);
  else attempt('', () => { const v = compile(read(f), f); compiled[f.slice(6, -5)] = v; if (v.form) withForm[f] = v; });
}

// The platform's form would offer a text that no page shows, or show another default than the page. A site without data-edit in
// its views, such as every one made before there was this file, needs none.
if (Object.keys(compiled).length === wanted.length) attempt(`${CONTENT}: `, () => {
  const file = existsSync(path.join(ROOT, CONTENT)) ? JSON.parse(read(CONTENT)) : null;
  for (const p of schemaProblems(file, compiled)) fail(`${CONTENT}: ${p}`);
});

// Everything under public/ is published. Scripts belong to the core (public/_core/).
const ASSET = /^public\/assets\/[A-Za-z0-9._/-]+\.(?:webp|png|jpe?g|gif|avif|svg|ico|woff2)$/;
for (const f of walk('public')) {
  if (f === 'public/styles.css' || f === 'public/_headers' || f.startsWith('public/_core/')) continue;
  if (!ASSET.test(f)) { fail(`${f}: only styles.css and image or woff2 files under public/assets/ may be published`); continue; }
  if (f.endsWith('.svg')) {
    for (const t of tokenize(read(f))) {
      const bad = t.type === 'start' && (/^(?:script|foreignobject|iframe|a|use|image|animate.*|set)$/.test(t.name) ? `<${t.name}>` : t.attrs.find((a) => /^on|href$/.test(a.name))?.name);
      if (bad) fail(`${f}: ${bad} is not allowed in an SVG file`);
    }
  }
}
{
  const css = read('public/styles.css').replace(/\/\*[\s\S]*?(?:\*\/|$)/g, ' ');
  if (/@import/i.test(css)) fail('public/styles.css: @import is not allowed');
  for (const [, url] of css.matchAll(/url\(\s*["']?([^"')]*)/gi)) if (!/^\/?assets\/[A-Za-z0-9._/-]+$/.test(url.trim()) || url.includes('..')) fail(`public/styles.css: url(${url}) must be a file under assets/`);
}

/* ---- the site's own files ---- */
const raw = attempt('site.config.json: ', () => JSON.parse(read('site.config.json')));
const cfg = raw && attempt('', () => readConfig(raw));
if (cfg && (!existsSync(path.join(ROOT, 'public/_headers')) || read('public/_headers') !== headersFile(cfg))) fail('public/_headers differs from core/headers.js and site.config.json: run node scripts/render-headers.mjs');
attempt('setup/seed.json: ', () => { if (!Array.isArray(JSON.parse(read('setup/seed.json')).documents)) throw new Error('needs a "documents" list'); });

// A form that differs from its definition is refused by the platform every time it is sent.
if (existsSync(path.join(ROOT, 'setup/forms.json'))) attempt('setup/forms.json: ', () => { for (const p of formProblems(JSON.parse(read('setup/forms.json')), withForm)) fail(`setup/forms.json: ${p}`); });

// wrangler takes the first wrangler.json here or in any folder above before it looks for wrangler.jsonc, and a deploy follows
// .wrangler/deploy/config.json. Then nothing in wrangler.jsonc counts, the build step (scripts/check-live.mjs) neither.
const other = (f) => fail(`${f}: wrangler would read it instead of wrangler.jsonc, without the deploy check: remove it`);
for (const n of readdirSync(ROOT)) if (/^(?:wrangler|cloudflare)\./i.test(n) && n !== 'wrangler.jsonc') other(n);
if (existsSync(path.join(ROOT, '.wrangler/deploy/config.json'))) other('.wrangler/deploy/config.json');
for (let d = path.dirname(ROOT); ; d = path.dirname(d)) {
  if (existsSync(path.join(d, 'wrangler.json'))) other(path.join(d, 'wrangler.json'));
  if (d === path.dirname(d)) break;
}

// Whole, because any other key changes what runs: "cwd" would take a script of the same name from another folder.
const BUILD = { command: 'node scripts/check-live.mjs --build', watch_dir: 'setup' };
const wrangler = attempt('wrangler.jsonc (only whole-line comments are read): ', () => JSON.parse(read('wrangler.jsonc').replace(/^\s*\/\/.*$/gm, '')));
if (wrangler) {
  const need = {
    'main "core/worker.js"': wrangler.main === 'core/worker.js',
    'assets.directory "./public"': wrangler.assets?.directory === './public',
    'preview_urls false (version URLs are public)': wrangler.preview_urls === false,
    'send_metrics false': wrangler.send_metrics === false,
    'a KV binding named CONTENT': wrangler.kv_namespaces?.some((k) => k.binding === 'CONTENT'),
    [`build to be exactly ${JSON.stringify(BUILD)} (the deploy check runs before every upload)`]: isDeepStrictEqual(wrangler.build, BUILD),
    'no "alias", "define", "rules", "no_bundle", "base_dir" or "site" (they could change what the locked core does)': !['alias', 'define', 'rules', 'no_bundle', 'base_dir', 'site'].some((k) => k in wrangler),
    'no "env" section (it could change all of the above)': wrangler.env === undefined,
  };
  for (const [what, ok] of Object.entries(need)) if (!ok) fail(`wrangler.jsonc needs ${what}`);
}
if (!template.isTemplate && /REPLACE_WITH_/.test(read('site.config.json') + read('wrangler.jsonc'))) warnings.push('site.config.json or wrangler.jsonc still holds REPLACE_WITH_ values: fill them in before deploying');
if (!template.isTemplate && cfg && Object.keys(withForm).length && !cfg.turnstileSiteKey) warnings.push(`${Object.keys(withForm).join(', ')}: has a form, but turnstileSiteKey in site.config.json is empty. The platform refuses what such a form sends, unless its owner turned the check against bots off there`);

const pkg = JSON.parse(read('package.json'));
if (['dependencies', 'optionalDependencies', 'peerDependencies'].some((k) => pkg[k])) fail('package.json: the site has no runtime dependencies');
if (Object.keys(pkg.devDependencies ?? {}).join() !== 'wrangler' || !/^\d+\.\d+\.\d+$/.test(pkg.devDependencies.wrangler)) fail('package.json: wrangler, at one exact version, is the only tool');

/* ---- the locked core ---- */
if (args[0]) {
  const files = [...walk('core'), ...walk('public/_core'), 'scripts/check-layers.mjs', 'scripts/check-live.mjs', 'scripts/content-schema.mjs', 'scripts/form-definitions.mjs', 'scripts/release.mjs', 'scripts/render-headers.mjs', 'scripts/uiux.config.json',
    'package.json', 'package-lock.json', '.npmrc'].filter((f) => existsSync(path.join(ROOT, f)));
  const now = Object.fromEntries(files.map((f) => [f, createHash('sha256').update(read(f)).digest('hex')]));
  if (args[0] === '--update') writeFileSync(path.join(ROOT, MANIFEST), `${JSON.stringify(now, null, 2)}\n`);
  else {
    const locked = attempt(`${MANIFEST}: `, () => JSON.parse(read(MANIFEST))) ?? {};
    for (const f of new Set([...Object.keys(locked), ...files])) if (locked[f] !== now[f]) fail(`${f}: the locked core ${!now[f] ? 'lost this file' : !locked[f] ? 'has no such file' : 'was changed'}`);
  }
}

for (const w of warnings) console.log(`WARN  ${w}`);
for (const e of errors) console.log(`FAIL  ${e}`);
console.log(errors.length ? `layer guard: ${errors.length} failure(s)` : `layer guard ok${args[0] ? '' : ' (locked core NOT compared; use --check)'}`);
process.exit(errors.length ? 1 : 0);
