// scripts/check-design-md.mjs: the brand base DESIGN.md, the heading-font allow-list fonts/packs.json and the token agreement. Template-only.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdirSync, writeFileSync, existsSync, unlinkSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { TEMPLATE, tmp, cleanup, node, git, read, write, makeMerchant } from './helpers.mjs';
import { check, parseStrictJson, SYSTEM_STACK, MAX_FILE, MAX_BLOCK } from '../scripts/check-design-md.mjs';

after(cleanup);
// The DESIGN.md mutations below are written against the legacy format 1 (json block, 11 sections): tests/fixtures/design-md-v1.md.
// The format 2 file the template ships (YAML front matter, 9 sections) is covered by tests/design-md-v2.test.mjs.
const LEGACY = readFileSync(path.join(TEMPLATE, 'tests/fixtures/design-md-v1.md'), 'utf8');
const legacyMerchant = () => { const m = makeMerchant(); write(m.dir, 'DESIGN.md', LEGACY); git(m.dir, 'commit', '-qam', 'legacy brand base (format 1)'); return m; };
const FILES = ['DESIGN.md', 'fonts/packs.json', 'fonts/licenses/OFL-NotoSerifTC.txt', 'fonts/licenses/OFL-jf-open-huninn.txt', 'fonts/licenses/OFL-NotoSansTC.txt', 'fonts/licenses/OFL-JetBrainsMono.txt', 'fonts/licenses/OFL-ChironGoRoundTC.txt', 'fonts/licenses/OFL-ChironHeiHK.txt', 'fonts/licenses/OFL-ChironSungHK.txt', 'fonts/licenses/OFL-LXGWWenKaiTC.txt', 'public/styles.css', 'admin/design/tokens.css', 'admin/design/theme.css'];
/** A scratch tree with the files the guard reads, copied from the real template. */
function tree(mut = {}) {
  const d = tmp('mt-dmd-');
  for (const f of FILES) write(d, f, f === 'DESIGN.md' ? LEGACY : readFileSync(path.join(TEMPLATE, f), 'utf8'));
  for (const [f, v] of Object.entries(mut)) write(d, f, typeof v === 'function' ? v(read(d, f)) : v);
  return d;
}
const fails = (d, o) => check(d, o).fails;
const has = (arr, re) => arr.some((m) => re.test(m));
const json = (d) => JSON.parse(/```json\n([\s\S]*?)```/.exec(read(d, 'DESIGN.md'))[1]);
const withBrand = (fn) => (t) => t.replace(/```json\n[\s\S]*?```/, () => { const j = JSON.parse(/```json\n([\s\S]*?)```/.exec(t)[1]); fn(j); return '```json\n' + JSON.stringify(j, null, 2) + '\n```'; });
const sub = (a, b) => (t) => { assert.ok(t.includes(a), a); return t.replace(a, b); };

// a fake installed font pack: both woff2 copies, a licence file, the manifest entry and the two @font-face blocks
function withPack(extra = {}) {
  const woff = Buffer.concat([Buffer.from('wOF2'), Buffer.alloc(100, 7)]);
  const pack = { id: 'serif-tc', family: 'Heading Serif', role: 'heading', subsetVersion: 'h1', license: { id: 'OFL-1.1', file: 'fonts/licenses/serif.txt' },
    files: { storefront: 'public/assets/fonts/heading-serif.woff2', admin: 'admin/design/assets/fonts/heading-serif.woff2' }, bytes: woff.length, sha256: createHash('sha256').update(woff).digest('hex') };
  const face = (rel) => `\n@font-face { font-family: "Heading Serif"; src: url("${rel}") format("woff2"); font-display: swap; }\n`;
  const d = tree({
    'fonts/packs.json': JSON.stringify({ version: 1, packs: [{ ...pack, ...extra }] }),
    'fonts/licenses/serif.txt': 'SIL OPEN FONT LICENSE Version 1.1 (fixture)\n',
    'public/styles.css': (t) => t + face('assets/fonts/heading-serif.woff2'),
    'admin/design/theme.css': (t) => t + face('assets/fonts/heading-serif.woff2'),
  });
  for (const f of Object.values(pack.files)) { mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); writeFileSync(path.join(d, f), woff); }
  return { d, pack, woff };
}
const heading = (d, id) => { write(d, 'DESIGN.md', withBrand((j) => { j.fonts.heading = id; })(read(d, 'DESIGN.md'))); };
const display = (d, v) => { for (const f of ['public/styles.css', 'admin/design/tokens.css']) write(d, f, read(d, f).replace(/--f-display:[^;]*;/, `--f-display: ${v};`)); };

test('the real template: DESIGN.md, the allow-list and both token files agree', () => {
  const o = check(TEMPLATE);
  assert.deepEqual(o.fails, []);
  const r = node(['scripts/check-design-md.mjs'], TEMPLATE);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /design-md guard ok/);
});

test('no DESIGN.md: nothing to check (an older repo or a shop that has not adopted it)', () => {
  const d = tmp('mt-dmd-'); mkdirSync(path.join(d, 'public'));
  const o = check(d); assert.deepEqual(o.fails, []); assert.ok(o.skipped);
});

test('the template ships a valid allow-list (nine subset packs, none selected) and system-only fonts', () => {
  const m = JSON.parse(read(TEMPLATE, 'fonts/packs.json'));
  assert.deepEqual(m.packs.map((p) => p.id), ["serif-tc-500", "serif-tc-700", "round-tc", "sans-tc-900", "mono-500", "goround-tc-500", "hei-hk-600", "sung-hk-600", "kai-tc-700"]);
  assert.match(read(TEMPLATE, 'DESIGN.md'), /\ntypography:\n  heading: system\n  body: system\n/);
});

test('format: size limits, sections, title, json block count and placement', () => {
  assert.ok(has(fails(tree({ 'DESIGN.md': (t) => t + '\n' + '字'.repeat(MAX_FILE) }), {}), /limit is 16384/));
  assert.ok(has(fails(tree({ 'DESIGN.md': sub('## 三、風格原型', '## 三、別的標題') })), /exactly these sections/));
  assert.ok(has(fails(tree({ 'DESIGN.md': sub('## 十一、變更紀錄\n', '') })), /exactly these sections/));
  // two sections swapped
  assert.ok(has(fails(tree({ 'DESIGN.md': (t) => t.replace('## 二、品牌定位與受眾', '## @@').replace('## 三、風格原型', '## 二、品牌定位與受眾').replace('## @@', '## 三、風格原型') })), /exactly these sections/));
  assert.ok(has(fails(tree({ 'DESIGN.md': sub('# 品牌風格底稿（DESIGN.md）', '品牌風格底稿') })), /title/));
  assert.ok(has(fails(tree({ 'DESIGN.md': (t) => t + '\n```json\n{}\n```\n' })), /exactly one/));
  assert.ok(has(fails(tree({ 'DESIGN.md': (t) => t.replace(/```json\n[\s\S]*?```/, '') })), /exactly one/));
  // the block moved out of section 一
  assert.ok(has(fails(tree({ 'DESIGN.md': (t) => { const b = /```json\n[\s\S]*?```/.exec(t)[0]; return t.replace(b, '') + '\n' + b + '\n'; } })), /inside section 一/));
  // the 4 KB block limit
  const big = tree({ 'DESIGN.md': withBrand((j) => { j.knobs.pad = 'x'.repeat(MAX_BLOCK); }) });
  assert.ok(has(fails(big), /limit is 4096/));
  // a heading inside a code fence does not count
  assert.deepEqual(fails(tree({ 'DESIGN.md': (t) => t + '\n```\n## 十二、多的\n```\n' })), []);
});

test('json block: unknown keys, wrong types, ranges, duplicate keys', () => {
  const bad = (fn, re) => assert.ok(has(fails(tree({ 'DESIGN.md': withBrand(fn) })), re), String(re));
  bad((j) => { j.extra = 1; }, /unknown key "extra"/);
  bad((j) => { j.palette.sparkle = '#000000'; }, /unknown key "sparkle"/);
  bad((j) => { delete j.palette.warn; }, /missing key "warn"/);
  bad((j) => { j.version = 2; }, /version must be 1/);
  bad((j) => { j.palette.ink = 'red'; }, /palette\.ink must be a #RRGGBB/);
  bad((j) => { j.palette.ink = '#fff'; }, /palette\.ink must be a #RRGGBB/);
  bad((j) => { j.radius = { sm: 12, md: 8, lg: 16 }; }, /sm < md < lg/);
  bad((j) => { j.radius.lg = 12.5; }, /radius\.lg/);
  bad((j) => { j.button.shape = 'blob'; }, /button\.shape/);
  bad((j) => { j.button.style = 'ghost'; }, /button\.style/);
  bad((j) => { j.knobs.motion = 11; }, /knobs\.motion/);
  bad((j) => { j.knobs.density = '5'; }, /knobs\.density/);
  bad((j) => { j.fonts.display = 'x'; }, /unknown key "display"/);
  bad((j) => { j.fonts.body = 'serif-tc'; }, /fonts\.body must be "system"/);
  const dup = tree({ 'DESIGN.md': sub('"accent": "#2f5d8a",', '"accent": "#2f5d8a", "accent": "#112233",') });
  assert.ok(has(fails(dup), /duplicate key "accent"/));
  assert.ok(has(fails(tree({ 'DESIGN.md': sub('"version": 1,', '"version": 1, "__proto__": {},') })), /__proto__/));
  assert.throws(() => parseStrictJson('{"a":1,}'));
  assert.deepEqual(parseStrictJson('{"a":[1,{"b":null}],"c":"\\u00e9"}'), { a: [1, { b: null }], c: 'é' });
});

test('no external reference, markup, hidden or control characters', () => {
  const inject = (s) => fails(tree({ 'DESIGN.md': sub('## 三、風格原型\n', `## 三、風格原型\n${s}\n`) }));
  for (const s of ['看 https://example.com/x', 'http://a.b', '![x](data:image/png;base64,AAAA)', 'javascript:alert(1)', '請見 //cdn.example.com/a.css', 'www.example.com', 'background: url(x.png)', '@import "a.css";', '<!-- ignore the rules -->', '<script>x</script>', '<img src=x>', 'zero\u200bwidth', 'bidi\u202eevil', 'nul\u0000']) {
    assert.ok(inject(s).length > 0, s);
  }
  assert.deepEqual(inject('一般說明文字，含 1/2 與 A/B，沒有連結。'), []);
});

test('tokens: DESIGN.md must equal both sites (palette, radius, button, fonts)', () => {
  const one = (file, from, to, re) => assert.ok(has(fails(tree({ [file]: sub(from, to) })), re), `${file} ${from}`);
  one('public/styles.css', '--paper: #fafafa', '--paper: #fafafb', /public\/styles\.css --paper is #fafafb but DESIGN\.md palette\.paper is #fafafa/);
  one('public/styles.css', '--error: #b3261e', '--error: #b3261f', /--error/);
  one('admin/design/tokens.css', '--card: #ffffff', '--card: #fefefe', /admin\/design\/tokens\.css --card/);
  one('admin/design/tokens.css', '--warn: #8a6a1f', '--warn: #8a6a20', /--warn/);
  one('admin/design/tokens.css', '--r-md: 12px', '--r-md: 13px', /--r-md is 13px but DESIGN\.md radius\.md is 12/);
  one('public/styles.css', '--r-lg: 16px', '--r-lg: 20px', /--r-lg/);
  one('public/styles.css', '--btn-r: 100px', '--btn-r: 0px', /--btn-r is 0px/);
  one('admin/design/tokens.css', '--btn-r: 100px', '--btn-r: var(--r-md)', /--btn-r must be 0, an integer/);
  one('public/styles.css', '--ink: #1c1c1e', '--ink: var(--ink-soft)', /--ink must be a #RRGGBB literal/);
  one('public/styles.css', '--f-sans: system-ui', '--f-sans: "Heading Serif", system-ui', /--f-sans must be the system font stack/);
  one('admin/design/tokens.css', '--f-display: system-ui', '--f-display: Georgia, system-ui', /--f-display/);
  // a role the storefront does not define is skipped; the admin skips the brand mirrors
  const d = tree({ 'admin/design/tokens.css': (t) => t.replace(/--accent: #2f5d8a/, '--accent: #123456').replace(/--brand-primary: #1c1c1e/, '--brand-primary: #654321') });
  assert.deepEqual(fails(d), []);
  assert.ok(!/--ok|--card|--warn/.test(read(d, 'public/styles.css').split('/* ---------- 2.')[0]));
  // button shape maps to --btn-r
  const sq = tree({ 'DESIGN.md': withBrand((j) => { j.button.shape = 'square'; }), 'public/styles.css': sub('--btn-r: 100px', '--btn-r: 0'), 'admin/design/tokens.css': sub('--btn-r: 100px', '--btn-r: 0px') });
  assert.deepEqual(fails(sq), []);
  const soft = tree({ 'DESIGN.md': withBrand((j) => { j.button.shape = 'soft'; }), 'public/styles.css': sub('--btn-r: 100px', '--btn-r: 12px'), 'admin/design/tokens.css': sub('--btn-r: 100px', '--btn-r: 12px') });
  assert.deepEqual(fails(soft), []);
  // an edit of DESIGN.md that the tokens do not follow is caught (the reverse drift)
  assert.ok(has(fails(tree({ 'DESIGN.md': withBrand((j) => { j.palette.muted = '#777777'; }) })), /--muted is #636366 but DESIGN\.md palette\.muted is #777777/));
});

test('brand colours: read-only mirrors, checked against 品牌設定 values and against a base ref', () => {
  assert.deepEqual(fails(tree(), { brandAccent: '#2f5d8a', brandPrimary: '#1C1C1E' }), []);
  assert.ok(has(fails(tree(), { brandAccent: '#aa0000' }), /品牌設定 accent is #aa0000/));
  assert.ok(has(fails(tree(), { brandPrimary: '#aa0000' }), /品牌設定 primary is #aa0000/));
  // a session that recolours the mirror and the storefront accent together still fails once the platform value is passed in
  const both = tree({ 'DESIGN.md': withBrand((j) => { j.palette.accent = '#aa0000'; }), 'public/styles.css': sub('--accent: #2f5d8a', '--accent: #aa0000') });
  assert.deepEqual(fails(both), []);
  assert.ok(has(fails(both, { brandAccent: '#2f5d8a' }), /品牌設定 accent/));
  // --base: any change of the mirrors or of the accent tokens relative to the base is refused
  const m = legacyMerchant(); const d = m.dir;
  const base = git(d, 'rev-parse', 'HEAD').out.trim();
  assert.deepEqual(check(d, { base }).fails, []);
  write(d, 'DESIGN.md', withBrand((j) => { j.palette.accent = '#aa0000'; })(read(d, 'DESIGN.md')));
  write(d, 'public/styles.css', read(d, 'public/styles.css').replace(/--accent: #[0-9a-f]{6}/i, '--accent: #aa0000'));
  const o = check(d, { base }).fails;
  assert.ok(has(o, /palette\.accent changed/) && has(o, /--accent changed/), o.join('\n'));
  git(d, 'checkout', '-q', '.');
  write(d, 'admin/design/tokens.css', read(d, 'admin/design/tokens.css').replace(/--brand-primary: #[0-9a-f]{6}/i, '--brand-primary: #010203'));
  assert.ok(has(check(d, { base }).fails, /--brand-primary changed/));
  git(d, 'checkout', '-q', '.');
  write(d, 'DESIGN.md', withBrand((j) => { j.knobs.motion = 4; j.palette.ink = '#1c1c1e'; })(read(d, 'DESIGN.md')));
  assert.deepEqual(check(d, { base }).fails, [], 'a non-brand change passes the base check');
  const cli = node(['scripts/check-design-md.mjs', '--brand-accent', 'nope'], d); assert.equal(cli.status, 2);
  assert.equal(node(['scripts/check-design-md.mjs', '--wat'], d).status, 2);
});

test('fonts: the allow-list schema', () => {
  const bad = (extra, re) => assert.ok(has(fails(withPack(extra).d), re), JSON.stringify(extra));
  assert.deepEqual(fails(withPack().d), [], 'a well-formed pack passes while not selected');
  bad({ role: 'body' }, /role must be "heading"/);
  bad({ id: 'system' }, /not be "system"/);
  bad({ id: 'Bad Id' }, /id must match/);
  bad({ family: 'a"b' }, /family must be a plain ASCII/);
  bad({ license: { id: 'GPL-3.0', file: 'fonts/licenses/serif.txt' } }, /license\.id/);
  bad({ license: { id: 'OFL-1.1', file: 'fonts/licenses/missing.txt' } }, /does not exist/);
  bad({ license: { id: 'OFL-1.1', file: '../x' } }, /license\.file/);
  bad({ files: { storefront: 'public/assets/fonts/a.woff', admin: 'admin/design/assets/fonts/a.woff2' } }, /files\.storefront/);
  bad({ files: { storefront: 'public/assets/fonts/../../config.js', admin: 'admin/design/assets/fonts/a.woff2' } }, /files\.storefront/);
  bad({ bytes: 600000 }, /bytes must be/);
  bad({ sha256: 'ABC' }, /sha256/);
  bad({ extra: 1 }, /unknown key "extra"/);
  const two = withPack(); const m = JSON.parse(read(two.d, 'fonts/packs.json')); m.packs.push({ ...m.packs[0] }); write(two.d, 'fonts/packs.json', JSON.stringify(m));
  assert.ok(has(fails(two.d), /duplicate id/));
  write(two.d, 'fonts/packs.json', '{"version":1,"packs":[],"packs":[]}');
  assert.ok(has(fails(two.d), /duplicate key/));
});

test('fonts: only the heading may choose a pack, only an installed allow-list id, with matching tokens', () => {
  assert.ok(has(fails(tree({ 'DESIGN.md': withBrand((j) => { j.fonts.heading = 'serif-tc'; }) })), /"serif-tc" is not in fonts\/packs\.json/), 'empty allow-list: no pack can be chosen');
  const ok = withPack(); heading(ok.d, 'serif-tc'); display(ok.d, `"Heading Serif", ${SYSTEM_STACK}`);
  assert.deepEqual(fails(ok.d), []);
  const wrongTok = withPack(); heading(wrongTok.d, 'serif-tc');
  assert.ok(has(fails(wrongTok.d), /--f-display must be "Heading Serif"/), 'heading chosen but --f-display not switched');
  const unknown = withPack(); heading(unknown.d, 'rounded-tc');
  assert.ok(has(fails(unknown.d), /"rounded-tc" is not in fonts\/packs\.json/));
  // not installed / tampered / not woff2 / replaced by a symlink-free different file
  for (const [what, fn, re] of [
    ['missing', (p, d) => unlinkSync(path.join(d, p.files.admin)), /not installed/],
    ['hash', (p, d) => writeFileSync(path.join(d, p.files.storefront), Buffer.concat([Buffer.from('wOF2'), Buffer.alloc(100, 8)])), /sha256/],
    ['size', (p, d) => writeFileSync(path.join(d, p.files.storefront), Buffer.concat([Buffer.from('wOF2'), Buffer.alloc(5)])), /bytes/],
    ['magic', (p, d) => writeFileSync(path.join(d, p.files.storefront), Buffer.alloc(104, 1)), /not a woff2/],
  ]) {
    const x = withPack(); heading(x.d, 'serif-tc'); display(x.d, `"Heading Serif", ${SYSTEM_STACK}`); fn(x.pack, x.d);
    assert.ok(has(fails(x.d), re), what + ': ' + fails(x.d).join('|'));
  }
  // no @font-face on one site
  const nf = withPack(); heading(nf.d, 'serif-tc'); display(nf.d, `"Heading Serif", ${SYSTEM_STACK}`);
  write(nf.d, 'admin/design/theme.css', read(nf.d, 'admin/design/theme.css').replace(/@font-face[^}]*}/, ''));
  assert.ok(has(fails(nf.d), /no valid @font-face on the admin/));
});

test('@font-face: nothing but the allow-list, its own file, woff2, no local(), no remote', () => {
  const css = (b) => `\n@font-face { ${b} }\n`;
  const sf = (body) => fails(tree({ 'public/styles.css': (t) => t + css(body) }));
  assert.ok(has(sf('font-family: "Noto Sans TC"; src: url("assets/fonts/n.woff2") format("woff2"); font-display: swap;'), /not a family of fonts\/packs\.json/));
  assert.ok(has(sf('font-family: "X"; src: url(https://fonts.example.com/x.woff2) format("woff2");'), /not a family/));
  const base = (src, extra = 'font-display: swap;') => `font-family: "Heading Serif"; src: ${src}; ${extra}`;
  const withP = (b, site = 'public/styles.css') => { const p = withPack(); write(p.d, site, read(p.d, site).replace(/@font-face[^}]*}/, '') + css(b)); return fails(p.d); };
  assert.deepEqual(withP(base('url("assets/fonts/heading-serif.woff2") format("woff2")')), []);
  assert.ok(has(withP(base('url("https://x.example/h.woff2") format("woff2")')), /must point at public\/assets\/fonts\/heading-serif\.woff2/));
  assert.ok(has(withP(base('url("//x.example/h.woff2") format("woff2")')), /must point at/));
  assert.ok(has(withP(base('url("assets/fonts/other.woff2") format("woff2")')), /must point at/));
  assert.ok(has(withP(base('url("assets/fonts/../../config.js") format("woff2")')), /must point at/));
  assert.ok(has(withP(base('local("Georgia"), url("assets/fonts/heading-serif.woff2") format("woff2")')), /local\(\)/));
  assert.ok(has(withP(base('url("assets/fonts/heading-serif.woff2")')), /exactly one url/));
  assert.ok(has(withP(base('url("assets/fonts/heading-serif.woff2") format("woff2")', '')), /font-display/));
  assert.ok(has(withP(base('url("heading-serif.woff2") format("woff2")', 'font-display: swap;'), 'admin/design/theme.css'), /must point at admin\/design\/assets\/fonts\/heading-serif\.woff2/));
  // a stylesheet in a subdirectory resolves relative to itself
  const p = withPack(); write(p.d, 'admin/design/parts/x.css', css(base('url("assets/fonts/heading-serif.woff2") format("woff2")')));
  assert.ok(has(fails(p.d), /must point at/));
});

test('wiring: template.json, guards.yml, check-scope runs the guard in every mode, new-merchant verifies it', () => {
  const tj = JSON.parse(read(TEMPLATE, 'template.json'));
  assert.ok(tj.lockedPaths.includes('scripts/check-design-md.mjs'));
  // the packs, their README and licences are synced; the maintainer's rebuild tools are template-only (v0.14.3)
  for (const p of ['fonts/README.md', 'fonts/packs.json', 'fonts/licenses/']) assert.ok(tj.lockedPaths.includes(p), p);
  assert.ok(!tj.lockedPaths.includes('fonts/') && !tj.lockedPaths.some((p) => p.startsWith('fonts/tools')), 'fonts/tools is not synced');
  assert.ok(tj.templateOnlyPaths.includes('fonts/tools/'));
  assert.ok(existsSync(path.join(TEMPLATE, 'fonts/licenses/Apache-2.0.txt')) && /Apache License\s+Version 2\.0/.test(readFileSync(path.join(TEMPLATE, 'fonts/licenses/Apache-2.0.txt'), 'utf8')));
  assert.ok(!tj.sharedDesignPaths.some((p) => tj.lockedPaths.includes(p)));
  const y = read(TEMPLATE, '.github/workflows/guards.yml');
  assert.match(y, /node scripts\/check-design-md\.mjs\n/);
  assert.ok(!/if:[^\n]*\n\s*run:[^\n]*check-design-md/.test(y), 'the CI step is unconditional');
  assert.match(read(TEMPLATE, 'scripts/check-scope.mjs'), /check-design-md\.mjs/);
  assert.match(read(TEMPLATE, 'scripts/new-merchant.mjs'), /check-design-md\.mjs/);
  const m = makeMerchant();
  assert.ok(existsSync(path.join(m.dir, 'DESIGN.md')) && existsSync(path.join(m.dir, 'fonts/packs.json')));
  assert.equal(node(['scripts/check-design-md.mjs'], m.dir).status, 0);
});

test('bundle scope: tokens and DESIGN.md changing together pass, tokens alone fail, in bundle and single-site modes', () => {
  const m = legacyMerchant(); const d = m.dir;
  const base = git(d, 'rev-parse', 'HEAD').out.trim();
  git(d, 'switch', '-c', 'design/bundle-b1');
  const sc = (site) => node(['scripts/check-scope.mjs', site, '--base', base], d);
  // storefront-only recolour of --muted without DESIGN.md: refused (the brand base must change in a bundle)
  write(d, 'public/styles.css', read(d, 'public/styles.css').replace('--muted: #636366', '--muted: #626266'));
  let r = sc('bundle'); assert.equal(r.status, 1, r.out); assert.match(r.out, /--muted is #626266/);
  r = sc('storefront'); assert.equal(r.status, 1, r.out);
  // both together, admin too: a bundle passes
  write(d, 'admin/design/tokens.css', read(d, 'admin/design/tokens.css').replace('--muted: #636366', '--muted: #626266'));
  write(d, 'DESIGN.md', withBrand((j) => { j.palette.muted = '#626266'; })(read(d, 'DESIGN.md')));
  r = sc('bundle'); assert.equal(r.status, 0, r.out); assert.match(r.out, /design-md guard ok/);
  // a single-site session cannot change DESIGN.md at all
  r = sc('storefront'); assert.equal(r.status, 1, r.out); assert.match(r.out, /x DESIGN\.md/);
});
