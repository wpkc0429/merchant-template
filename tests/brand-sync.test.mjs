// check-scope.mjs "brand-sync" mode (v0.14.1): the trusted coordinator's mechanical brand mirror sync, and the strict modes that must still refuse it.
// Throwaway merchant repos only.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { TEMPLATE, cleanup, node, git, read, write, makeMerchant } from './helpers.mjs';

after(cleanup);
// The DESIGN.md mutations below are written against the legacy format 1 (json block, 11 sections): tests/fixtures/design-md-v1.md.
// The format 2 file the template ships (YAML front matter, 9 sections) is brand-synced in tests/design-md-v2.test.mjs.
const LEGACY = readFileSync(path.join(TEMPLATE, 'tests/fixtures/design-md-v1.md'), 'utf8');
const legacyMerchant = () => { const m = makeMerchant(); write(m.dir, 'DESIGN.md', LEGACY); git(m.dir, 'commit', '-qam', 'legacy brand base (format 1)'); return m; };

const A = '#b0413e', P = '#202020'; // the platform's values (the template defaults are #2f5d8a / #1c1c1e)
const sync = (d, base, extra = ['--brand-accent', A, '--brand-primary', P]) => node(['scripts/check-scope.mjs', 'brand-sync', '--base', base, ...extra], d);
const strict = (d, site, base) => node(['scripts/check-scope.mjs', site, '--base', base], d);
const setup = () => { const d = legacyMerchant().dir; return { d, base: git(d, 'rev-parse', 'HEAD').out.trim() }; };
const sub = (d, f, from, to) => { const t = read(d, f); assert.ok(t.includes(from), `${f} has ${from}`); write(d, f, t.replace(from, to)); };
// the mechanical patch
const applySync = (d, a = A, p = P) => {
  sub(d, 'DESIGN.md', '"accent": "#2f5d8a"', `"accent": "${a}"`);
  sub(d, 'DESIGN.md', '"brand-primary": "#1c1c1e"', `"brand-primary": "${p}"`);
  sub(d, 'public/styles.css', '--accent: #2f5d8a;', `--accent: ${a};`);
  sub(d, 'admin/design/tokens.css', '--accent: #2f5d8a;', `--accent: ${a};`);
  sub(d, 'admin/design/tokens.css', '--brand-primary: #1c1c1e;', `--brand-primary: ${p};`);
};
const reset = (d) => { git(d, 'checkout', '-q', '.'); git(d, 'clean', '-fdq'); };

test('brand-sync: the mechanical sync patch passes (guards run, mirrors equal the platform values)', () => {
  const { d, base } = setup(); applySync(d);
  const r = sync(d, base);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /scope \(brand-sync\)/);
  assert.match(r.out, /design-md guard ok/);
});

test('brand-sync: no change at all passes when the repo already equals the platform values; a repo that differs fails the equality check', () => {
  const { d, base } = setup();
  assert.equal(sync(d, base, ['--brand-accent', '#2f5d8a', '--brand-primary', '#1c1c1e']).status, 0);
  const r = sync(d, base); // nothing changed but the platform says otherwise
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /品牌設定 accent is/);
});

test('brand-sync: a committed sync (not just a dirty work tree) passes', () => {
  const { d, base } = setup(); applySync(d);
  git(d, 'commit', '-qam', 'sync');
  assert.equal(sync(d, base).status, 0);
});

test('brand-sync: admin --accent / --brand-primary are only checked when declared; a shop without them still passes', () => {
  const { d, base } = setup();
  sub(d, 'admin/design/tokens.css', '  --brand-primary: #1c1c1e;', '  /* none */');
  git(d, 'commit', '-qam', 'no admin brand-primary'); const b2 = git(d, 'rev-parse', 'HEAD').out.trim();
  sub(d, 'DESIGN.md', '"accent": "#2f5d8a"', `"accent": "${A}"`);
  sub(d, 'DESIGN.md', '"brand-primary": "#1c1c1e"', `"brand-primary": "${P}"`);
  sub(d, 'public/styles.css', '--accent: #2f5d8a;', `--accent: ${A};`);
  sub(d, 'admin/design/tokens.css', '--accent: #2f5d8a;', `--accent: ${A};`);
  const r = sync(d, b2);
  assert.equal(r.status, 0, r.out);
  assert.notEqual(base, b2);
});

test('brand-sync: a declared admin token left at the old value is refused', () => {
  const { d, base } = setup(); applySync(d);
  sub(d, 'admin/design/tokens.css', `--brand-primary: ${P};`, '--brand-primary: #1c1c1e;');
  const r = sync(d, base);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /admin\/design\/tokens\.css --brand-primary/);
});

test('strict modes still reject every brand token change (a design session can never change brand colours)', () => {
  for (const [site, files] of [
    ['bundle', [['DESIGN.md', '"accent": "#2f5d8a"', '"accent": "#b0413e"'], ['DESIGN.md', '"brand-primary": "#1c1c1e"', '"brand-primary": "#202020"'],
      ['public/styles.css', '--accent: #2f5d8a;', '--accent: #b0413e;'], ['admin/design/tokens.css', '--accent: #2f5d8a;', '--accent: #b0413e;'],
      ['admin/design/tokens.css', '--brand-primary: #1c1c1e;', '--brand-primary: #202020;']]],
    ['storefront', [['public/styles.css', '--accent: #2f5d8a;', '--accent: #b0413e;']]],
    ['admin', [['admin/design/tokens.css', '--accent: #2f5d8a;', '--accent: #b0413e;'], ['admin/design/tokens.css', '--brand-primary: #1c1c1e;', '--brand-primary: #202020;']]],
  ]) {
    for (const [f, from, to] of files) {
      const { d, base } = setup(); sub(d, f, from, to);
      assert.equal(strict(d, site, base).status, 1, `${site} accepted ${f} ${to}`);
      reset(d);
    }
  }
  // the whole sync patch too, in bundle mode
  const { d, base } = setup(); applySync(d);
  const r = strict(d, 'bundle', base);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /brand colours are set only in 品牌設定/);
});

test('strict modes refuse the brand-sync flags (usage error, exit 2) and brand-sync refuses unknown, repeated or missing arguments', () => {
  const { d, base } = setup();
  for (const site of ['bundle', 'storefront', 'admin']) {
    assert.equal(node(['scripts/check-scope.mjs', site, '--base', base, '--brand-accent', A, '--brand-primary', P], d).status, 2, site);
    assert.equal(node(['scripts/check-scope.mjs', site, '--base', base, '--brand-sync'], d).status, 2, site);
  }
  for (const extra of [
    [], ['--brand-accent', A], ['--brand-primary', P], ['--brand-accent', A, '--brand-primary', 'red'], ['--brand-accent', '#abc', '--brand-primary', P],
    ['--brand-accent', '#b0413eff', '--brand-primary', P], ['--brand-accent', A, '--brand-primary', P, '--brand-accent', A],
    ['--brand-accent', A, '--brand-primary', P, '--extra', 'x'], ['--brand-accent', A, '--brand-primary', P, 'x'], ['--brand-accent', '--brand-primary', P],
  ]) assert.equal(sync(d, base, extra).status, 2, JSON.stringify(extra));
  assert.equal(node(['scripts/check-scope.mjs', 'brand-sync', '--brand-accent', A, '--brand-primary', P], d).status, 2); // no base
  assert.equal(sync(d, '--bad').status, 2);
  assert.equal(sync(d, 'no-such-ref').status, 2);
});

test('brand-sync: wrong colour (not the platform value) is refused, in each file', () => {
  for (const f of ['DESIGN.md', 'public/styles.css', 'admin/design/tokens.css']) {
    const { d, base } = setup(); applySync(d);
    const t = read(d, f); write(d, f, t.replace(A, '#b0413f'));
    const r = sync(d, base);
    assert.equal(r.status, 1, `${f}: ${r.out}`);
    assert.match(r.out, /platform brand value|品牌設定 (accent|primary) is/);
  }
});

test('brand-sync: an invalid hex in the patch is refused', () => {
  for (const bad of ['red', '#abc', '#b0413eg', '#b0413e00', 'var(--x)', 'url(https://x.example/a.png)']) {
    const { d, base } = setup(); applySync(d);
    sub(d, 'public/styles.css', `--accent: ${A};`, `--accent: ${bad};`);
    assert.equal(sync(d, base).status, 1, bad);
  }
});

test('brand-sync: extra files are refused (any other file, even a design file or a new file)', () => {
  for (const f of ['public/app.js', 'admin/design/theme.css', 'public/assets/x.png', 'template.json', 'scripts/check-scope.mjs', 'README.md', 'merchant.headers.json', 'DESIGN.md.bak', 'admin/design/copy.js']) {
    const { d, base } = setup(); applySync(d);
    write(d, f, (() => { try { return read(d, f) + '\n// x\n'; } catch { return 'x'; } })());
    const r = sync(d, base);
    assert.equal(r.status, 1, `${f}: ${r.out}`);
    assert.match(r.out, /not a brand mirror file/);
  }
});

test('brand-sync: any non-token edit inside the three brand files is refused', () => {
  const cases = [
    ['DESIGN.md', (t) => t + '\n- extra line\n'],                                        // added line
    ['DESIGN.md', (t) => t.replace('一、機器可讀的品牌底', '一、機器可讀的品牌底 ')],           // prose edit
    ['DESIGN.md', (t) => t.replace('"paper": ', '"paper": ')],                              // no-op sanity below
    ['DESIGN.md', (t) => t.replace(/("paper": ")#[0-9a-f]{6}/, '$1#ffffff')],              // another palette role
    ['public/styles.css', (t) => t + '\n/* x */\n'],
    ['public/styles.css', (t) => t.replace('a:hover { color: var(--accent); }', 'a:hover { color: #000; }')],
    ['public/styles.css', (t) => t.replace('--accent: #2f5d8a;', '--accent: #b0413e; --x: 1;')], // extra declaration on the token line
    ['public/styles.css', (t) => t.replace('--accent: #2f5d8a;', '--accent: #b0413e;\n  --accent: #b0413e;')], // added line
    ['public/styles.css', (t) => t.replace(/--paper: #[0-9a-f]{6}/, '--paper: #ffffff')],
    ['admin/design/tokens.css', (t) => t.replace(/--paper: #[0-9a-f]{6}/, '--paper: #ffffff')],
    ['admin/design/tokens.css', (t) => t.replace('--accent: #2f5d8a;', '--accent: #b0413e;\n  --evil: url(https://x.example/y);')],
    ['admin/design/tokens.css', (t) => t.replace(/\n/g, '\r\n')],                          // line-ending change
  ];
  for (const [f, fn] of cases) {
    const { d, base } = setup(); applySync(d);
    const before = read(d, f), after = fn(before);
    if (before === after) continue;
    write(d, f, after);
    const r = sync(d, base);
    assert.equal(r.status, 1, `${f}: ${after.slice(0, 40)} -> ${r.out}`);
  }
});

test('brand-sync: a token line moved or edited outside the json block / the right key is refused', () => {
  // a second "accent" line placed in prose (DESIGN.md) with the value changed
  let { d, base } = setup(); applySync(d);
  const t = read(d, 'DESIGN.md'); const lines = t.split('\n'); const end = lines.findIndex((l) => l.trim() === '```', lines.findIndex((l) => l.trim() === '```json') + 1);
  lines[end + 1] = '    "accent": "#2f5d8a",'; write(d, 'DESIGN.md', lines.join('\n'));
  git(d, 'commit', '-qam', 'prose line'); base = git(d, 'rev-parse', 'HEAD').out.trim();
  const l2 = read(d, 'DESIGN.md').split('\n'); l2[end + 1] = `    "accent": "${A}",`; write(d, 'DESIGN.md', l2.join('\n'));
  assert.equal(sync(d, base, ['--brand-accent', A, '--brand-primary', P]).status, 1);
  // swapping the key: brand-primary line receives the accent colour, accent line the primary colour
  ({ d, base } = setup());
  sub(d, 'DESIGN.md', '"accent": "#2f5d8a"', `"accent": "${P}"`);
  sub(d, 'DESIGN.md', '"brand-primary": "#1c1c1e"', `"brand-primary": "${A}"`);
  sub(d, 'public/styles.css', '--accent: #2f5d8a;', `--accent: ${A};`);
  sub(d, 'admin/design/tokens.css', '--accent: #2f5d8a;', `--accent: ${A};`);
  sub(d, 'admin/design/tokens.css', '--brand-primary: #1c1c1e;', `--brand-primary: ${P};`);
  assert.equal(sync(d, base).status, 1);
});

test('brand-sync: deleting or adding one of the files, or a symlink, is refused', () => {
  let { d, base } = setup(); applySync(d);
  git(d, 'rm', '-q', '-f', 'admin/design/tokens.css');
  assert.equal(sync(d, base).status, 1);
  ({ d, base } = setup()); applySync(d);
  git(d, 'rm', '-q', '-f', 'DESIGN.md');
  assert.equal(sync(d, base).status, 1);
  ({ d, base } = setup()); applySync(d);
  write(d, 'admin/design/tokens.css', read(d, 'admin/design/tokens.css'));
  const blob = git(d, 'hash-object', '-w', 'DESIGN.md').out.trim();
  git(d, 'update-index', '--cacheinfo', `120000,${blob},admin/design/tokens.css`);
  assert.equal(sync(d, base).status, 1);
});

test('brand-sync: the base DESIGN.md must exist (no brand base, nothing to sync)', () => {
  const { d } = setup();
  git(d, 'rm', '-q', '-f', 'DESIGN.md'); git(d, 'commit', '-qm', 'no brand base');
  const base = git(d, 'rev-parse', 'HEAD').out.trim();
  const r = sync(d, base);
  assert.equal(r.status, 1, r.out);
});

test('brand-sync: a patch that also changes the other guards\' territory (e.g. a theme rule in the same file) is refused; template.json cannot widen the scope', () => {
  const { d, base } = setup(); applySync(d);
  const tj = JSON.parse(read(d, 'template.json')); tj.sharedDesignPaths.push('scripts/'); write(d, 'template.json', JSON.stringify(tj, null, 2));
  write(d, 'scripts/check-layers.mjs', read(d, 'scripts/check-layers.mjs') + '\n// edit\n');
  const r = sync(d, base);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /x template\.json/);
  assert.match(r.out, /x scripts\/check-layers\.mjs/);
});

test('CI cannot enable brand-sync: guards.yml never mentions it and design/bundle-* keeps the strict bundle mode', () => {
  const y = readFileSync(path.join(TEMPLATE, '.github/workflows/guards.yml'), 'utf8');
  assert.ok(!/brand-sync|--brand-accent|--brand-primary/.test(y));
  assert.ok(y.includes('design/bundle-*) kind=bundle ;;'));
  for (const f of ['check-scope.mjs']) assert.ok(readFileSync(path.join(TEMPLATE, 'scripts', f), 'utf8').includes("brandSync ? ['--base', '--brand-accent', '--brand-primary'] : ['--base']"));
});

test('brand-sync: every copy (commit, index, work tree) must be a pure sync, not just the work tree', () => {
  const extra = (t) => t + '\n.x { color: red; }\n';
  // content only in a commit, work tree clean
  let { d, base } = setup(); applySync(d);
  write(d, 'public/styles.css', extra(read(d, 'public/styles.css')));
  git(d, 'commit', '-qam', 'c');
  assert.equal(sync(d, base).status, 1);
  // content only in a commit, work tree restored to a valid sync afterwards
  ({ d, base } = setup()); applySync(d);
  const good = read(d, 'public/styles.css');
  write(d, 'public/styles.css', extra(good)); git(d, 'commit', '-qam', 'c'); write(d, 'public/styles.css', good);
  assert.equal(sync(d, base).status, 1);
  // content only in the index
  ({ d, base } = setup()); applySync(d);
  const good2 = read(d, 'public/styles.css');
  write(d, 'public/styles.css', extra(good2)); git(d, 'add', 'public/styles.css'); write(d, 'public/styles.css', good2);
  assert.equal(sync(d, base).status, 1);
  // sanity: the same flow with a pure sync in the index and the commit passes
  ({ d, base } = setup()); applySync(d); git(d, 'add', '-A');
  assert.equal(sync(d, base).status, 0);
});

test('brand-sync: a file mode change is refused (index, commit)', () => {
  let { d, base } = setup(); applySync(d);
  git(d, 'update-index', '--add', '--chmod=+x', 'public/styles.css');
  assert.equal(sync(d, base).status, 1);
  git(d, 'commit', '-qm', 'mode');
  assert.equal(sync(d, base).status, 1);
  ({ d, base } = setup()); applySync(d);
  assert.equal(sync(d, base).status, 0);
});

test('brand-sync: only the single canonical declaration may be edited (comment, other rule, duplicate)', () => {
  const variants = [
    (t) => t.replace('  --accent: #2f5d8a;', '  /* old value:\n  --accent: #2f5d8a;\n  */\n  --accent: #2f5d8a;'),
    (t) => t + '\n.other { --accent: #2f5d8a; }\n',
    (t) => t.replace('  --accent: #2f5d8a;', '  --accent: #2f5d8a;\n  --accent: #2f5d8a;'),
  ];
  for (const [vi, f] of variants.entries()) {
    for (const edit of ['comment', 'real']) {
      const { d } = setup();
      write(d, 'public/styles.css', f(read(d, 'public/styles.css'))); git(d, 'commit', '-qam', 'base variant');
      const base = git(d, 'rev-parse', 'HEAD').out.trim();
      let t = read(d, 'public/styles.css').split('\n');
      const idx = edit === 'comment' ? t.findIndex((l) => /^\s*--accent: #2f5d8a;/.test(l)) : t.findIndex((l) => /^\s*--accent: #2f5d8a;/.test(l));
      // edit the first matching line (a comment line or the first of several), or the last one
      const target = edit === 'comment' ? idx : (vi === 0 ? t.length - 1 - [...t].reverse().findIndex((l) => /--accent: #2f5d8a;/.test(l)) : t.length - 1 - [...t].reverse().findIndex((l) => /--accent: #2f5d8a;/.test(l)));
      t[target] = t[target].replace('#2f5d8a', A); write(d, 'public/styles.css', t.join('\n'));
      sub(d, 'DESIGN.md', '"accent": "#2f5d8a"', `"accent": "${A}"`);
      sub(d, 'DESIGN.md', '"brand-primary": "#1c1c1e"', `"brand-primary": "${P}"`);
      sub(d, 'admin/design/tokens.css', '--accent: #2f5d8a;', `--accent: ${A};`);
      sub(d, 'admin/design/tokens.css', '--brand-primary: #1c1c1e;', `--brand-primary: ${P};`);
      // editing the real declaration next to a commented copy is the legitimate case; every other combination is refused
      assert.equal(sync(d, base).status, vi === 0 && edit === 'real' ? 0 : 1, `${edit} ${vi}`);
    }
  }
});
