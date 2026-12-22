// check-design-md.mjs format 2 (the DESIGN.md standard: YAML front matter tokens + nine fixed sections, `dials`), the upgrade from the
// legacy format 1, and check-scope.mjs brand-sync on a format 2 file. Template-only.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { TEMPLATE, tmp, cleanup, node, git, read, write, makeMerchant } from './helpers.mjs';
import { check, parseYamlSubset, SECTIONS_V2, MAX_BLOCK } from '../scripts/check-design-md.mjs';

after(cleanup);
const LEGACY = readFileSync(path.join(TEMPLATE, 'tests/fixtures/design-md-v1.md'), 'utf8');
const FILES = ['DESIGN.md', 'fonts/packs.json', 'fonts/licenses/OFL-NotoSerifTC.txt', 'fonts/licenses/OFL-jf-open-huninn.txt', 'fonts/licenses/OFL-NotoSansTC.txt', 'fonts/licenses/OFL-JetBrainsMono.txt', 'fonts/licenses/OFL-ChironGoRoundTC.txt', 'fonts/licenses/OFL-ChironHeiHK.txt', 'fonts/licenses/OFL-ChironSungHK.txt', 'fonts/licenses/OFL-LXGWWenKaiTC.txt', 'public/styles.css', 'admin/design/tokens.css', 'admin/design/theme.css'];
function tree(mut = {}) {
  const d = tmp('mt-dmd3-');
  for (const f of FILES) write(d, f, readFileSync(path.join(TEMPLATE, f), 'utf8'));
  for (const [f, v] of Object.entries(mut)) write(d, f, typeof v === 'function' ? v(read(d, f)) : v);
  return d;
}
const fails = (d, o) => check(d, o).fails;
const has = (arr, re) => arr.some((m) => re.test(m));
const sub = (a, b) => (t) => { assert.ok(t.includes(a), a); return t.replace(a, b); };
const bad = (from, to, re) => { const f = fails(tree({ 'DESIGN.md': sub(from, to) })); assert.ok(has(f, re), `${JSON.stringify(to)}: ${f.join(' | ')}`); };

test('format 2: the template ships a valid DESIGN.md standard file (front matter, nine sections, dials)', () => {
  const t = read(TEMPLATE, 'DESIGN.md');
  assert.ok(t.startsWith('---\nversion: 2\n'));
  assert.ok(!/```json/.test(t) && !/\bknobs\b/.test(t));
  assert.match(t, /\ndials:\n  variance: \d+\n  motion: \d+\n  density: \d+\n/);
  assert.deepEqual(check(TEMPLATE).fails, []);
  const r = node(['scripts/check-design-md.mjs'], TEMPLATE);
  assert.equal(r.status, 0, r.out);
  const heads = t.split('\n').filter((l) => l.startsWith('## '));
  assert.equal(heads.length, 9);
  SECTIONS_V2.forEach((s, k) => assert.ok(heads[k].startsWith(`## ${s}`), s));
});

test('format 1 (legacy) still passes: a repo whose DESIGN.md predates the switch keeps passing after a core sync', () => {
  assert.deepEqual(fails(tree({ 'DESIGN.md': LEGACY })), []);
});

test('YAML subset: only plain mappings and plain values', () => {
  assert.deepEqual(parseYamlSubset('a:\n  b: "#ffffff"\n  c: 12\n# note\nd: word\n'), { a: { b: '#ffffff', c: 12 }, d: 'word' });
  for (const [src, re] of [
    ['a:\n\tb: 1', /tab/], ['a:\n   b: 1', /multiple of 2/], ['a: 1\na: 2', /duplicate key "a"/], ['a: #fff', /not a plain value/],
    ['a: "x" # c', /not a plain value/], ['a: {b: 1}', /not a plain value/], ['a: [1]', /not a plain value/], ['a: true', /not a plain value/],
    ['a: &x 1', /not a plain value/], ['a: |', /not a plain value/], ['a: "x\\"y"', /not a plain value/], ['a:', /has no entries/],
    ['a:\n  b:\n    c:\n      d: 1', /nested too deeply/], ['- a', /expected "key:"/], ['  a: 1', /unexpected indent/], ['__proto__: 1', /expected "key:"/],
  ]) assert.throws(() => parseYamlSubset(src), re, src);
});

test('front matter: keys, types, ranges and names as the file spells them', () => {
  bad('version: 2', 'version: 1', /front matter: version must be 2/);
  bad('dials:', 'knobs:', /unknown key "knobs"/);
  bad('dials:', 'knobs:', /missing key "dials"/);
  bad('  paper: "#fafafa"', '  paper: "#fafafa"\n  sparkle: "#000000"', /colors: unknown key "sparkle"/);
  bad('  warn: "#8a6a1f"\n', '', /colors: missing key "warn"/);
  bad('  ink: "#1c1c1e"', '  ink: "#fff"', /colors\.ink must be a #RRGGBB/);
  bad('  ink: "#1c1c1e"', '  ink: "#1c1c1e" # main', /not a plain value/);
  bad('  ink: "#1c1c1e"', '  ink: "#1c1c1e"\n  ink: "#000000"', /duplicate key "ink"/);
  bad('  body: system', '  body: serif-tc-500', /typography\.body must be "system"/);
  bad('  motion: 2', '  motion: 11', /dials\.motion must be an integer 1\.\.10/);
  bad('  md: 16\n  lg: 32', '  md: 40\n  lg: 32', /spacing must satisfy xs < sm < md < lg < xl/);
  bad('  xl: 64', '  xl: 999', /spacing\.xl/);
  bad('  shape: pill', '  shape: blob', /button\.shape/);
  bad('---\n\n# ', '---\n\n```json\n{}\n```\n\n# ', /no ```json block/);
  bad('version: 2', 'version: 2\n' + '#'.repeat(MAX_BLOCK), /front matter is \d+ bytes, the limit is 4096/);
  assert.ok(has(fails(tree({ 'DESIGN.md': (t) => t.replace(/\n---\n/, '\n') })), /no closing "---"/));
  // a YAML colour edit the tokens do not follow is reported with the file's own name
  assert.ok(has(fails(tree({ 'DESIGN.md': sub('  muted: "#636366"', '  muted: "#777777"') })), /--muted is #636366 but DESIGN\.md colors\.muted is #777777/));
});

test('format 2 sections: the nine fixed names in order; a heading may add text after the name; fenced headings do not count', () => {
  bad('## Typography Rules', '## Typography', /exactly these sections/);
  bad('## Agent Prompt Guide', '## Agent Guide', /exactly these sections/);
  assert.ok(has(fails(tree({ 'DESIGN.md': (t) => t.replace('## Layout Principles', '## @@').replace('## Depth & Elevation', '## Layout Principles').replace('## @@', '## Depth & Elevation') })), /exactly these sections/));
  bad('# 品牌風格底稿（DESIGN.md）', '品牌風格底稿', /exactly one "# " title/);
  assert.deepEqual(fails(tree({ 'DESIGN.md': sub('## Typography Rules（字體規則）', '## Typography Rules') })), []);
  assert.deepEqual(fails(tree({ 'DESIGN.md': (t) => t + '\n```\n## Extra\n```\n' })), []);
  // the prose rules of format 1 apply unchanged
  for (const s of ['看 https://example.com/x', '<script>x</script>', 'www.example.com', 'zero\u200bwidth']) bad('## Layout Principles（版面原則）\n', `## Layout Principles（版面原則）\n${s}\n`, /./);
});

test('--base: format 1 -> 2 is an allowed upgrade when the brand mirrors stay; going back to format 1 is refused', () => {
  const d = makeMerchant().dir;
  const v2 = read(d, 'DESIGN.md');
  write(d, 'DESIGN.md', LEGACY); git(d, 'commit', '-qam', 'legacy brand base');
  const b1 = git(d, 'rev-parse', 'HEAD').out.trim();
  write(d, 'DESIGN.md', v2);
  assert.deepEqual(check(d, { base: b1 }).fails, []);
  write(d, 'DESIGN.md', v2.replace('  accent: "#2f5d8a"', '  accent: "#aa0000"'));
  write(d, 'public/styles.css', read(d, 'public/styles.css').replace(/--accent: #[0-9a-f]{6}/i, '--accent: #aa0000'));
  assert.ok(has(check(d, { base: b1 }).fails, /colors\.accent changed from #2f5d8a to #aa0000/));
  git(d, 'checkout', '-q', '.');
  write(d, 'DESIGN.md', v2); git(d, 'commit', '-qam', 'format 2');
  const b2 = git(d, 'rev-parse', 'HEAD').out.trim();
  write(d, 'DESIGN.md', LEGACY);
  assert.ok(has(check(d, { base: b2 }).fails, /version must not go back \(2 at the base, 1 here\)/));
});

const A = '#b0413e', P = '#202020';
const sync = (d, base) => node(['scripts/check-scope.mjs', 'brand-sync', '--base', base, '--brand-accent', A, '--brand-primary', P], d);
const tokens = (d) => {
  write(d, 'public/styles.css', read(d, 'public/styles.css').replace('--accent: #2f5d8a;', `--accent: ${A};`));
  write(d, 'admin/design/tokens.css', read(d, 'admin/design/tokens.css').replace('--accent: #2f5d8a;', `--accent: ${A};`).replace('--brand-primary: #1c1c1e;', `--brand-primary: ${P};`));
};
test('brand-sync on a format 2 DESIGN.md: the mechanical edit of the two front matter mirrors passes, anything else is refused', () => {
  const d = makeMerchant().dir, base = git(d, 'rev-parse', 'HEAD').out.trim();
  const t = read(d, 'DESIGN.md');
  assert.ok(t.startsWith('---\n'));
  const mech = t.replace('  accent: "#2f5d8a"', `  accent: "${A}"`).replace('  brand-primary: "#1c1c1e"', `  brand-primary: "${P}"`);
  write(d, 'DESIGN.md', mech); tokens(d);
  let r = sync(d, base); assert.equal(r.status, 0, r.out); assert.match(r.out, /design-md guard ok/);
  // another colour, the prose, or a mirror line outside the front matter
  for (const [what, txt] of [
    ['other role', mech.replace('  paper: "#fafafa"', '  paper: "#ffffff"')],
    ['prose', mech.replace('中性、安靜的預設外觀', '中性、安靜的外觀預設')],
    ['outside', (() => { const l = mech.split('\n'); const i = l.indexOf('## Agent Prompt Guide（設計摘要）'); l[i + 1] = `  accent: "${A}"`; return l.join('\n'); })()],
    ['indent', mech.replace(`  accent: "${A}"`, `   accent: "${A}"`)],
  ]) {
    write(d, 'DESIGN.md', txt);
    r = sync(d, base); assert.equal(r.status, 1, `${what}: ${r.out}`);
  }
  // the wrong value in the right place
  write(d, 'DESIGN.md', t.replace('  accent: "#2f5d8a"', '  accent: "#123456"').replace('  brand-primary: "#1c1c1e"', `  brand-primary: "${P}"`));
  r = sync(d, base); assert.equal(r.status, 1, r.out); assert.match(r.out, /accent is #123456, the platform brand value is #b0413e/);
});

test('bundle on a format 2 DESIGN.md: a colour role changed in the front matter and both token files passes', () => {
  const d = makeMerchant().dir, base = git(d, 'rev-parse', 'HEAD').out.trim();
  git(d, 'switch', '-q', '-c', 'design/bundle-v2');
  write(d, 'DESIGN.md', read(d, 'DESIGN.md').replace('  muted: "#636366"', '  muted: "#626266"').replace('  motion: 2', '  motion: 3'));
  for (const f of ['public/styles.css', 'admin/design/tokens.css']) write(d, f, read(d, f).replace('--muted: #636366', '--muted: #626266'));
  const r = node(['scripts/check-scope.mjs', 'bundle', '--base', base], d);
  assert.equal(r.status, 0, r.out);
});
