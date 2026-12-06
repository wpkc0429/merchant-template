// check-scope.mjs "bundle" mode (dual-site design request, branch design/bundle-*), P-1b. Throwaway merchant repos only.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { TEMPLATE, cleanup, node, git, read, write, makeMerchant } from './helpers.mjs';

after(cleanup);

const scope = (d, site, base) => node(['scripts/check-scope.mjs', site, '--base', base], d);
const setup = () => { const m = makeMerchant(); const d = m.dir; const base = git(d, 'rev-parse', 'HEAD').out.trim(); git(d, 'switch', '-c', 'design/bundle-t1'); return { d, base }; };

test('template.json declares sharedDesignPaths = DESIGN.md, outside both sites and every locked path', () => {
  const tj = JSON.parse(readFileSync(path.join(TEMPLATE, 'template.json'), 'utf8'));
  assert.deepEqual(tj.sharedDesignPaths, ['DESIGN.md']);
  for (const s of Object.values(tj.sites)) assert.ok(!s.designPaths.includes('DESIGN.md'));
  assert.ok(!tj.lockedPaths.includes('DESIGN.md'));
  assert.match(tj.sync.never, /sharedDesignPaths/);
});

test('guards.yml: design/bundle-* gets the bundle scope check', () => {
  const y = readFileSync(path.join(TEMPLATE, '.github/workflows/guards.yml'), 'utf8');
  assert.ok(y.includes('design/bundle-*) kind=bundle ;;'));
  assert.ok(y.includes("steps.ctx.outputs.kind == 'bundle'"));
  assert.ok(y.indexOf('design/bundle-*)') < y.indexOf('design/*) kind=design'), 'bundle case precedes the catch-all');
});

test('bundle: storefront + admin + DESIGN.md together pass, both site guards run', () => {
  const { d, base } = setup();
  write(d, 'public/styles.css', read(d, 'public/styles.css') + '\n/* bundle */\n');
  write(d, 'public/assets/b.png', 'x');
  write(d, 'admin/design/theme.css', '/* bundle */\n');
  write(d, 'DESIGN.md', read(d, 'DESIGN.md') + '- 2026-12-07 test entry\n');
  const r = scope(d, 'bundle', base);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /scope \(bundle\)/);
});

test('bundle: still refuses locked, config, headers, manifests, template.json and root files', () => {
  const { d, base } = setup();
  for (const f of ['public/commerce/cart.js', 'public/config.js', 'public/_headers', 'merchant.headers.json', 'wrangler.jsonc', 'scripts/check-layers.mjs', 'scripts/check-scope.mjs', 'scripts/commerce.manifest.json', 'admin/scripts/core.manifest.json', 'admin/core/actions.js', 'admin/styles.css', 'template.json', 'README.md', '.github/workflows/guards.yml', 'DESIGN.md.bak', 'docs/DESIGN.md']) {
    write(d, 'public/styles.css', read(d, 'public/styles.css') + ' ');
    write(d, f, (() => { try { return read(d, f) + '\n// edit\n'; } catch { return 'x'; } })());
    const s = scope(d, 'bundle', base);
    assert.equal(s.status, 1, `${f}: ${s.out}`);
    assert.match(s.out, new RegExp('x ' + f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), f);
    git(d, 'checkout', '-q', '.'); git(d, 'clean', '-fdq');
  }
});

test('bundle: a path traversal and a branch editing its own template.json cannot widen the scope', () => {
  const { d, base } = setup();
  const tj = JSON.parse(read(d, 'template.json')); tj.sharedDesignPaths.push('scripts/'); tj.sites.admin.designPaths.push('admin/core/');
  write(d, 'template.json', JSON.stringify(tj, null, 2));
  write(d, 'scripts/check-layers.mjs', read(d, 'scripts/check-layers.mjs') + '\n// edit\n');
  const s = scope(d, 'bundle', base);
  assert.equal(s.status, 1, s.out);
  assert.match(s.out, /x scripts\/check-layers\.mjs/);
});

test('single-site modes refuse DESIGN.md and the other site (only a bundle may touch the shared brand base)', () => {
  const m = makeMerchant(); const d = m.dir; const base = git(d, 'rev-parse', 'HEAD').out.trim();
  write(d, 'DESIGN.md', read(d, 'DESIGN.md') + '- 2026-12-07 test entry\n');
  for (const site of ['storefront', 'admin']) {
    const s = scope(d, site, base);
    assert.equal(s.status, 1, `${site}: ${s.out}`);
    assert.match(s.out, /x DESIGN\.md/);
  }
  git(d, 'clean', '-fdq');
  write(d, 'public/styles.css', read(d, 'public/styles.css') + ' ');
  write(d, 'admin/design/theme.css', '/* x */\n');
  assert.equal(scope(d, 'storefront', base).status, 1);
  assert.equal(scope(d, 'admin', base).status, 1);
  assert.equal(scope(d, 'bundle', base).status, 0);
});

test('bundle: the admin design guard still fails the bundle on a bad admin design file, and the storefront guard on a bad storefront file', () => {
  let { d, base } = setup();
  write(d, 'admin/design/theme.css', '@import url(https://evil.example/x.css);\n');
  const a = scope(d, 'bundle', base);
  assert.equal(a.status, 1, a.out);
  ({ d, base } = setup());
  write(d, 'public/app.js', read(d, 'public/app.js') + "\nfetch('/api/v1/x');\n");
  const b = scope(d, 'bundle', base);
  assert.equal(b.status, 1, b.out);
});

test('bundle: bad sharedDesignPaths in template.json at the base is a usage/environment error (2)', () => {
  const m = makeMerchant(); const d = m.dir;
  for (const bad of [[], ['../x'], ['/abs'], ['public/commerce/'], ['public/config.js'], [''], 'DESIGN.md']) {
    const tj = JSON.parse(read(d, 'template.json')); tj.sharedDesignPaths = bad;
    write(d, 'template.json', JSON.stringify(tj, null, 2) + '\n');
    git(d, 'add', '-A'); git(d, 'commit', '-q', '-m', 'x');
    const base = git(d, 'rev-parse', 'HEAD').out.trim();
    assert.equal(scope(d, 'bundle', base).status, 2, JSON.stringify(bad));
  }
});

test('bundle: a template.json without sharedDesignPaths (older merchant) defaults to DESIGN.md, like the engine', () => {
  const m = makeMerchant(); const d = m.dir;
  const tj = JSON.parse(read(d, 'template.json')); delete tj.sharedDesignPaths;
  write(d, 'template.json', JSON.stringify(tj, null, 2) + '\n');
  git(d, 'add', '-A'); git(d, 'commit', '-q', '-m', 'old');
  const base = git(d, 'rev-parse', 'HEAD').out.trim();
  write(d, 'DESIGN.md', read(d, 'DESIGN.md') + '- 2026-12-07 test entry\n');
  assert.equal(scope(d, 'bundle', base).status, 0);
});

test('check-scope usage: unknown site is exit 2', () => {
  const m = makeMerchant(); const d = m.dir;
  assert.equal(scope(d, 'both', 'HEAD').status, 2);
});

// sync-core: sharedDesignPaths are design files (never copied or overwritten), and the list travels with template.json
import { V1, V2, makeTemplateCopy, sync } from './helpers.mjs';

test('sync-core: DESIGN.md of a merchant is never overwritten, a locked path overlapping sharedDesignPaths is refused, the list is carried over', () => {
  const m = makeMerchant(); const d = m.dir;
  write(d, 'DESIGN.md', '# my brand\n'); git(d, 'add', '-A'); git(d, 'commit', '-q', '-m', 'brand');
  const mutate = (t) => {
    write(t, 'DESIGN.md', '# template brand\n');
    write(t, 'scripts/lib/extra.mjs', 'export const x = 1;\n');
    write(t, 'docs/CORE-CHANGELOG.md', read(t, 'docs/CORE-CHANGELOG.md').replace(`## v${V1}`, `## v${V2}\n\nDesign-layer action: none\n\n* test\n\n## v${V1}`));
    const tj = JSON.parse(read(t, 'template.json')); tj.sharedDesignPaths = ['DESIGN.md', 'BRAND-TOKENS.json'];
    write(t, 'template.json', JSON.stringify(tj, null, 2) + '\n');
  };
  const tpl = makeTemplateCopy(V2, mutate);
  const r = sync(d, tpl, '--yes');
  assert.equal(r.status, 0, r.out);
  assert.equal(read(d, 'DESIGN.md'), '# my brand\n');
  assert.deepEqual(JSON.parse(read(d, 'template.json')).sharedDesignPaths, ['DESIGN.md', 'BRAND-TOKENS.json']);

  const m2 = makeMerchant(); // a hostile template whose locked path covers a shared design path
  const bad = makeTemplateCopy(V2, (t) => {
    mutate(t);
    const tj = JSON.parse(read(t, 'template.json')); tj.lockedPaths.push('DESIGN.md');
    write(t, 'template.json', JSON.stringify(tj, null, 2) + '\n');
  });
  const r2 = sync(m2.dir, bad, '--yes');
  assert.notEqual(r2.status, 0);
  assert.match(r2.out, /overlaps the design-layer path "DESIGN\.md"/);
});

test('every mode refuses a symlink or a submodule (gitlink) entry at a design path, staged or committed', () => {
  for (const [site, file] of [['bundle', 'DESIGN.md'], ['bundle', 'public/styles.css'], ['bundle', 'admin/design/theme.css'], ['storefront', 'public/assets/x.png'], ['admin', 'admin/design/theme.css']]) {
    for (const kind of ['symlink', 'gitlink']) {
      for (const commit of [false, true]) {
        const m = makeMerchant(); const d = m.dir; const base = git(d, 'rev-parse', 'HEAD').out.trim();
        write(d, '.target-blob', '../../etc/passwd');
        const blob = git(d, 'hash-object', '-w', '.target-blob').out.trim();
        require_ok(git(d, 'update-index', '--add', '--cacheinfo', kind === 'symlink' ? '120000' : '160000', kind === 'symlink' ? blob : base, file));
        rmSync(path.join(d, '.target-blob'));
        if (commit) require_ok(git(d, 'commit', '-q', '-m', kind));
        const s = scope(d, site, base);
        assert.equal(s.status, 1, `${site} ${kind} ${file} commit=${commit}: ${s.out}`);
        assert.ok(s.out.includes('x ' + file), s.out);
      }
    }
  }
});
const require_ok = (r) => assert.equal(r.status, 0, r.out);

test('a missing template.json at the base ref is exit 2 (no fallback to the work-tree copy)', () => {
  const m = makeMerchant(); const d = m.dir;
  git(d, 'rm', '-q', 'template.json'); git(d, 'commit', '-q', '-m', 'no tpl');
  const base = git(d, 'rev-parse', 'HEAD').out.trim();
  write(d, 'template.json', read(TEMPLATE, 'template.json'));
  assert.equal(scope(d, 'bundle', base).status, 2);
});
