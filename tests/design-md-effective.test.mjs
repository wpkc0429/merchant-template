// check-design-md.mjs, second part: the EFFECTIVE tokens (no other declaration wins), --base rules (deletion, invalid base), strict --btn-r,
// stricter prose, and that the button-shape token really reaches the rules that draw buttons. Template-only.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { TEMPLATE, tmp, cleanup, node, git, read, write, makeMerchant } from './helpers.mjs';
import { check } from '../scripts/check-design-md.mjs';
import { parseRules, decls } from '../scripts/check-uiux.mjs';

after(cleanup);
// The DESIGN.md mutations below are written against the legacy format 1 (json block, 11 sections): tests/fixtures/design-md-v1.md.
// The format 2 file the template ships (YAML front matter, 9 sections) is covered by tests/design-md-v2.test.mjs.
const LEGACY = readFileSync(path.join(TEMPLATE, 'tests/fixtures/design-md-v1.md'), 'utf8');
const legacyMerchant = () => { const m = makeMerchant(); write(m.dir, 'DESIGN.md', LEGACY); git(m.dir, 'commit', '-qam', 'legacy brand base (format 1)'); return m; };
const FILES = ['DESIGN.md', 'fonts/packs.json', 'fonts/licenses/OFL-NotoSerifTC.txt', 'fonts/licenses/OFL-jf-open-huninn.txt', 'fonts/licenses/OFL-NotoSansTC.txt', 'fonts/licenses/OFL-JetBrainsMono.txt', 'fonts/licenses/OFL-ChironGoRoundTC.txt', 'fonts/licenses/OFL-ChironHeiHK.txt', 'fonts/licenses/OFL-ChironSungHK.txt', 'fonts/licenses/OFL-LXGWWenKaiTC.txt', 'public/styles.css', 'admin/design/tokens.css', 'admin/design/theme.css'];
function tree(mut = {}) {
  const d = tmp('mt-dmd2-');
  for (const f of FILES) write(d, f, f === 'DESIGN.md' ? LEGACY : readFileSync(path.join(TEMPLATE, f), 'utf8'));
  for (const [f, v] of Object.entries(mut)) write(d, f, typeof v === 'function' ? v(read(d, f)) : v);
  return d;
}
const fails = (d, o) => check(d, o).fails;
const has = (arr, re) => arr.some((m) => re.test(m));
const add = (css) => (t) => t + '\n' + css + '\n';

test('effective tokens: a governed custom property declared anywhere but the one canonical :root block is refused', () => {
  const cases = [
    ['public/styles.css', 'html:root { --btn-r: 0; }', /--btn-r is governed by DESIGN\.md.*not in "html:root"/],
    ['public/styles.css', '@media (min-width: 1px) { :root { --paper: #000000; } }', /--paper is governed.*found inside @media/],
    ['public/styles.css', '@supports (display: grid) { :root { --ink: #ffffff; } }', /--ink is governed.*@supports/],
    ['public/styles.css', '@layer x { :root { --r-md: 0px; } }', /--r-md is governed.*@layer/],
    ['public/styles.css', 'body { --btn-r: 0; }', /--btn-r is governed.*not in "body"/],
    ['public/styles.css', '.x { --f-display: Georgia; }', /--f-display is governed/],
    ['public/styles.css', ':root { --accent: #ff0000; }', /declared twice|ONE :root block/],
    ['admin/design/theme.css', 'body { --btn-r: 0; }', /admin\/design\/theme\.css: --btn-r is governed/],
    ['admin/design/theme.css', ':root { --card: #000000; }', /admin\/design\/theme\.css: --card is governed/],
    ['admin/design/tokens.css', ':root[data-x] { --ok: #000000; }', /--ok is governed/],
    ['admin/design/tokens.css', '@media (prefers-color-scheme: dark) { :root { --accent: #000000; } }', /--accent is governed/],
    ['admin/design/tokens.css', '@media (prefers-color-scheme: dark) { :root { --btn-r: 0; } }', /--btn-r is governed/],
    ['admin/design/tokens.css', ':root { --r-sm: 0px; }', /declared twice|ONE :root block/],
    ['admin/design/tokens.css', ':root { --bt\\6e -r: 0; }', /escaped custom-property name/],
  ];
  for (const [file, css, re] of cases) assert.ok(has(fails(tree({ [file]: add(css) })), re), `${file} ${css}: ${fails(tree({ [file]: add(css) })).join(' | ')}`);
  // a second :root block that declares a NEW governed name is also a second canonical block
  assert.ok(has(fails(tree({ 'admin/design/tokens.css': add(':root { --ok-x: 1; }\n:root { --f-serif: system-ui; }') })), /./), 'sanity: tree builds');
  // a custom stylesheet elsewhere in the design dirs is covered too
  assert.ok(has(fails(tree({ 'admin/design/extra.css': ':root { --btn-r: 0; }' })), /extra\.css: --btn-r is governed/));
  assert.ok(has(fails(tree({ 'public/assets/x.css': 'html { --paper: #000000; }' })), /x\.css: --paper is governed/));
});

test('effective tokens: what stays allowed (dark palette roles, ungoverned tokens, other properties, uses of var())', () => {
  assert.deepEqual(fails(tree({ 'admin/design/tokens.css': add('@media (prefers-color-scheme: dark) { :root { --paper: #111111; --ink: #eeeeee; } }') })), []);
  assert.deepEqual(fails(tree({ 'admin/design/theme.css': add('.x { --gap: 4px; border-radius: var(--btn-r); color: var(--ink); }\n:root { --my-token: 1; }') })), []);
  assert.deepEqual(fails(tree({ 'public/styles.css': add('@media (min-width: 900px) { :root { --gutter: 8px; } }') })), []);
});

test('--btn-r is a strict CSS length: unitless, unknown units, calc and var are rejected; 0, px and rem pass', () => {
  const setBoth = (v, shape) => ({ 'DESIGN.md': (t) => (shape ? t.replace('"shape": "pill"', `"shape": "${shape}"`) : t), 'public/styles.css': (t) => t.replace('--btn-r: 100px', `--btn-r: ${v}`), 'admin/design/tokens.css': (t) => t.replace('--btn-r: 100px', `--btn-r: ${v}`) });
  for (const bad of ['100', '9em', '1e2px', 'calc(100px)', 'var(--r-lg)', '100PX2', '-4px', '100 px', 'infinity']) assert.ok(has(fails(tree(setBoth(bad))), /--btn-r must be 0, an integer px value or a rem value/), bad);
  assert.deepEqual(fails(tree(setBoth('6.25rem'))), [], 'pill = 100px or more, rem allowed (6.25rem = 100px)');
  assert.deepEqual(fails(tree(setBoth('999px'))), []);
  assert.deepEqual(fails(tree(setBoth('0', 'square'))), []);
  assert.deepEqual(fails(tree(setBoth('0px', 'square'))), []);
  assert.ok(has(fails(tree(setBoth('50px'))), /means 100px or more/));
});

test('prose: markdown links, HTML entities and bare domain names are refused; ordinary names and file names stay fine', () => {
  const inject = (s) => fails(tree({ 'DESIGN.md': (t) => t.replace('## 三、風格原型\n', `## 三、風格原型\n${s}\n`) }));
  for (const s of ['[點我](#x)', '![img](x.png)', '&#x6a;avascript', '&amp; more', '&nbsp;', '請上 example.com 看', 'shop.example.com/x', 'go to my-brand.tw', 'ab.io']) assert.ok(inject(s).length > 0, s);
  for (const s of ['見 scripts/check-design-md.mjs 與 DESIGN.md、fonts/packs.json。', '圓角 8px / 12px / 16px，比例 4:3。', 'A&B 的組合（沒有分號）']) assert.deepEqual(inject(s), [], s);
});

test('--base: deleting DESIGN.md fails, a base without one is a no-op, an invalid base is loud but a valid replacement may fix it', () => {
  const m = legacyMerchant(); const d = m.dir;
  const base = git(d, 'rev-parse', 'HEAD').out.trim();
  assert.deepEqual(check(d, { base }).fails, []);
  // 1. deleted
  unlinkSync(path.join(d, 'DESIGN.md'));
  assert.ok(has(check(d, { base }).fails, /exists at .* and is gone/));
  assert.deepEqual(check(d).fails, [], 'without --base a repo with no DESIGN.md is not an error');
  const cli = node(['scripts/check-design-md.mjs', '--base', base], d); assert.equal(cli.status, 1, cli.out);
  git(d, 'checkout', '-q', '.');
  // 2. base has none: a first DESIGN.md is a new brand base, nothing to compare
  git(d, 'rm', '-q', 'DESIGN.md'); git(d, 'commit', '-q', '-m', 'no brand base');
  const noBase = git(d, 'rev-parse', 'HEAD').out.trim();
  write(d, 'DESIGN.md', readFileSync(path.join(TEMPLATE, 'DESIGN.md'), 'utf8'));
  const o2 = check(d, { base: noBase }); assert.deepEqual(o2.fails, [], o2.fails.join('|')); assert.ok(o2.notes.some((n) => /new brand base/.test(n)));
  git(d, 'add', '-A'); git(d, 'commit', '-q', '-m', 'brand base');
  // 3. an invalid base DESIGN.md
  write(d, 'DESIGN.md', '# broken\n'); git(d, 'commit', '-qam', 'broken brand base');
  const bad = git(d, 'rev-parse', 'HEAD').out.trim();
  write(d, 'DESIGN.md', readFileSync(path.join(TEMPLATE, 'DESIGN.md'), 'utf8'));
  const o3 = check(d, { base: bad }); assert.deepEqual(o3.fails, [], o3.fails.join('|'));
  assert.ok(o3.warns.some((w) => /not a valid brand base/.test(w)), 'loud, not silent: ' + o3.warns.join('|'));
  // ... and the mirrors are still held to the base TOKENS
  write(d, 'DESIGN.md', read(d, 'DESIGN.md').replace('"accent": "#2f5d8a"', '"accent": "#aa0000"'));
  write(d, 'public/styles.css', read(d, 'public/styles.css').replace('--accent: #2f5d8a', '--accent: #aa0000'));
  const base2 = git(d, 'rev-parse', 'HEAD').out.trim();
  const o4 = check(d, { base: base2 });
  assert.ok(has(o4.fails, /--accent changed/), o4.fails.join('|'));
  // an invalid DESIGN.md on the branch itself still fails whatever the base
  git(d, 'checkout', '-q', '.'); write(d, 'DESIGN.md', '# broken\n');
  assert.ok(check(d, { base: bad }).fails.length > 0);
});

test('check-scope bundle: a shared brand file that exists at the base cannot be deleted; with --base the brand mirrors are held in every mode', () => {
  const m = legacyMerchant(); const d = m.dir;
  const base = git(d, 'rev-parse', 'HEAD').out.trim();
  git(d, 'switch', '-c', 'design/bundle-del');
  const sc = (site) => node(['scripts/check-scope.mjs', site, '--base', base], d);
  unlinkSync(path.join(d, 'DESIGN.md'));
  let r = sc('bundle'); assert.equal(r.status, 1, r.out); assert.match(r.out, /shared brand file .* was deleted/); assert.match(r.out, /x DESIGN\.md/);
  git(d, 'checkout', '-q', '.');
  // the mirror changed in DESIGN.md AND the storefront accent (consistent with each other): the repo-only guard passes, --base refuses
  write(d, 'DESIGN.md', read(d, 'DESIGN.md').replace('"accent": "#2f5d8a"', '"accent": "#aa0000"'));
  write(d, 'public/styles.css', read(d, 'public/styles.css').replace('--accent: #2f5d8a', '--accent: #aa0000'));
  assert.deepEqual(check(d).fails, [], 'consistent on its own');
  r = sc('bundle'); assert.equal(r.status, 1, r.out); assert.match(r.out, /palette\.accent changed/);
  // a brand-primary change in the admin tokens alone, in the admin mode
  git(d, 'checkout', '-q', '.');
  write(d, 'admin/design/tokens.css', read(d, 'admin/design/tokens.css').replace('--brand-primary: #1c1c1e', '--brand-primary: #010203'));
  r = sc('admin'); assert.equal(r.status, 1, r.out); assert.match(r.out, /--brand-primary changed/);
  git(d, 'checkout', '-q', '.');
  write(d, 'DESIGN.md', read(d, 'DESIGN.md') + '- 2026-12-07 note\n');
  r = sc('bundle'); assert.equal(r.status, 0, r.out);
  const y = read(TEMPLATE, '.github/workflows/guards.yml');
  assert.match(y, /node scripts\/check-design-md\.mjs --base "\$\{\{ steps\.ctx\.outputs\.base \}\}"/);
  assert.match(y, /!= "other"/);
});

test('the button shape token reaches the rules that draw buttons (cascade proof, static)', () => {
  const rulesOf = (file) => parseRules(read(TEMPLATE, file));
  const radius = (r) => decls(r.body).filter(([k]) => k === 'border-radius').map(([, v]) => v);
  // admin: the locked core rule .btn takes its radius from the token, no later rule of the admin sheets redeclares it for .btn
  const core = rulesOf('admin/styles.css').filter((r) => r.at.length === 0 && r.sel.trim() === '.btn');
  assert.equal(core.length, 1);
  assert.deepEqual(radius(core[0]), ['var(--btn-r, 100px)']);
  for (const f of ['admin/design/tokens.css', 'admin/design/theme.css', 'admin/design-defaults/tokens.css', 'admin/design-defaults/theme.css']) {
    for (const r of rulesOf(f)) if (/(^|[\s,>+~])\.btn(?![\w-])/.test(r.sel) && !/\.btn--|:hover|:disabled|\.is-busy/.test(r.sel)) assert.deepEqual(radius(r), [], `${f}: ${r.sel} must not set a radius that overrides the token`);
  }
  assert.equal(read(TEMPLATE, 'admin/design/tokens.css'), read(TEMPLATE, 'admin/design-defaults/tokens.css'));
  assert.match(read(TEMPLATE, 'admin/design/tokens.css'), /--btn-r: 100px/);
  // storefront: the pill-shaped button rules take the token; the 100px radii that are NOT buttons stay literal (documented in CORE-CHANGELOG)
  const sf = rulesOf('public/styles.css');
  for (const sel of ['.btn-add', '.btn-pill', '.m-promo__cta', '.m-search__toggle', '.m-buybar .btn-primary']) {
    const r = sf.find((x) => x.sel.trim() === sel && radius(x).length);
    assert.ok(r, sel); assert.deepEqual(radius(r), ['var(--btn-r)'], sel);
  }
  const literal = sf.filter((r) => radius(r).includes('100px')).map((r) => r.sel.trim());
  assert.deepEqual(literal.sort(), ['.chip', '.m-chip', '.m-size', '.m-stepper'].sort());
});

test('--base fails closed: an empty or unresolvable ref is exit 2 and never "a new brand base"; guards.yml stops on an empty merge-base', () => {
  const m = legacyMerchant(); const d = m.dir;
  for (const bad of ['', 'no-such-ref', 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef', '--x']) {
    const o = check(d, { base: bad });
    assert.ok(o.badBase && has(o.fails, /does not resolve to a commit/), JSON.stringify(bad));
    assert.ok(!o.notes.some((n) => /new brand base/.test(n)));
  }
  assert.equal(node(['scripts/check-design-md.mjs', '--base', ''], d).status, 2);
  assert.equal(node(['scripts/check-design-md.mjs', '--base', 'no-such-ref'], d).status, 2);
  assert.equal(node(['scripts/check-design-md.mjs', '--base'], d).status, 2);
  assert.equal(node(['scripts/check-design-md.mjs', '--base', 'HEAD'], d).status, 0);
  // a resolvable ref where DESIGN.md is absent is the only "new brand base"
  git(d, 'rm', '-q', 'DESIGN.md'); git(d, 'commit', '-q', '-m', 'none');
  write(d, 'DESIGN.md', readFileSync(path.join(TEMPLATE, 'DESIGN.md'), 'utf8'));
  const o = check(d, { base: 'HEAD' }); assert.deepEqual(o.fails, []); assert.ok(o.notes.some((n) => /new brand base/.test(n)));
  // a bad ref in check-scope never reaches the guard as "no base" (the scope check itself cannot read template.json there)
  assert.equal(node(['scripts/check-scope.mjs', 'bundle', '--base', 'no-such-ref'], d).status, 2);
  assert.equal(node(['scripts/check-scope.mjs', 'bundle', '--base', ''], d).status, 2);
  const y = read(TEMPLATE, '.github/workflows/guards.yml');
  assert.ok(!/merge-base[^\n]*\|\| true/.test(y), 'the merge-base is not swallowed into an empty value');
  assert.match(y, /cannot compute the merge-base/);
  assert.match(y, /if \[ -z "\$base" \]; then echo "::error::the base commit is empty"; exit 1; fi/);
});

test('scoped overrides of a governed token get an actionable message; more TLDs are refused; the documented limits are written down', () => {
  const o = fails(tree({ 'public/styles.css': add('.hero { --ink: #ffffff; }') }));
  assert.ok(has(o, /--ink is governed.*use a DIFFERENT custom property name/), o.join('|'));
  const inject = (s) => fails(tree({ 'DESIGN.md': (t) => t.replace('## 三、風格原型\n', `## 三、風格原型\n${s}\n`) }));
  for (const s of ['看 my-shop.ru', 'my-shop.site', 'x-y.top', 'abc.cn']) assert.ok(inject(s).length > 0, s);
  assert.deepEqual(inject('版面的 top 與 site 設定，見 DESIGN.md 與 styles.css。'), []);
  const log = read(TEMPLATE, 'docs/CORE-CHANGELOG.md').split('## v0.13.0')[0];
  for (const w of ['public/index.html', 'inline `style=', 'style.setProperty', 'writing `--accent` from `content.js`', '!important', 'NOT compared with DESIGN.md', 'FIRST, as its own small reviewed commit']) assert.ok(log.includes(w), w);
});
