// The guard on broken copies of the preset, and the template's own scope checks on an assembled site repository.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, appendFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';

const PRESET = fileURLToPath(new URL('../', import.meta.url));
const TEMPLATE = fileURLToPath(new URL('../../../', import.meta.url));
const tmp = mkdtempSync(path.join(os.tmpdir(), 'brochure-guard-'));
after(() => rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }));

let n = 0;
function copy() {
  const dir = path.join(tmp, String(++n));
  cpSync(PRESET, dir, { recursive: true, filter: (f) => !/node_modules|\.wrangler|[\\/]tests$/.test(f.slice(PRESET.length)) });
  return dir;
}
const node = (dir, ...args) => { const r = spawnSync(process.execPath, args, { cwd: dir, encoding: 'utf8' }); return { code: r.status, out: r.stdout + r.stderr }; };
const put = (dir, f, text) => { mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); writeFileSync(path.join(dir, f), text); };
const edit = (dir, f, from, to) => { const t = readFileSync(path.join(dir, f), 'utf8'); assert.ok(t.includes(from), `${f}: ${from}`); writeFileSync(path.join(dir, f), t.replace(from, () => to)); };

test('the preset passes its own guard', () => {
  const r = node(PRESET, 'scripts/check-layers.mjs', '--check');
  assert.equal(r.code, 0, r.out);
});

const BROKEN = {
  'script in a view': [(d) => appendFileSync(path.join(d, 'views/home.html'), '<script>1</script>'), /views\/home\.html:\d+: element <script>/],
  'slot in a wrong place': [(d) => edit(d, 'views/news.html', 'class="skip"', 'class="{{text site.name}}"'), /no slot is allowed in class/],
  'missing view': [(d) => rmSync(path.join(d, 'views/article.html')), /views\/article\.html: missing/],
  'unknown view': [(d) => put(d, 'views/extra.html', '<p>x</p>'), /unknown view/],
  'script file in public': [(d) => put(d, 'public/assets/x.js', '1'), /assets\/x\.js: only/],
  'page in public': [(d) => put(d, 'public/index.html', '<p>x</p>'), /public\/index\.html: only/],
  'script in an SVG': [(d) => put(d, 'public/assets/x.svg', '<svg><script>1</script></svg>'), /<script> is not allowed in an SVG/],
  'on* in an SVG': [(d) => put(d, 'public/assets/x.svg', '<svg onload="x()"/>'), /onload is not allowed in an SVG/],
  '@import': [(d) => appendFileSync(path.join(d, 'public/styles.css'), '@import "x.css";'), /@import/],
  'remote url()': [(d) => appendFileSync(path.join(d, 'public/styles.css'), 'a{background:url(//evil.test/x.png)}'), /url\(\/\/evil/],
  'weaker headers file': [(d) => edit(d, 'public/_headers', "script-src 'self'", "script-src 'self' 'unsafe-inline'"), /_headers differs/],
  'origin changed without rendering': [(d) => edit(d, 'site.config.json', 'images.example.com', 'img.example.com'), /_headers differs/],
  'origin that opens the CSP': [(d) => edit(d, 'site.config.json', 'https://images.example.com', 'https:'), /imageOrigin must be an origin/],
  'public version URLs': [(d) => edit(d, 'wrangler.jsonc', '"preview_urls": false', '"preview_urls": true'), /preview_urls/],
  'usage reports': [(d) => edit(d, 'wrangler.jsonc', '"send_metrics": false', '"send_metrics": true'), /send_metrics/],
  'other entry file': [(d) => edit(d, 'wrangler.jsonc', 'core/worker.js', 'other.js'), /wrangler\.jsonc needs main/],
  'runtime dependency': [(d) => edit(d, 'package.json', '"devDependencies"', '"dependencies": { "x": "1.0.0" },\n  "devDependencies"'), /no runtime dependencies/],
  'version range': [(d) => edit(d, 'package.json', '"wrangler": "', '"wrangler": "^'), /one exact version/],
  'changed core': [(d) => appendFileSync(path.join(d, 'core/urls.js'), '\n'), /core\/urls\.js: the locked core was changed/],
  'extra core file': [(d) => put(d, 'core/extra.js', '1'), /core\/extra\.js: the locked core has no such file/],
  'removed core file': [(d) => rmSync(path.join(d, 'public/_core/preview.css')), /preview\.css: the locked core lost this file/],
  'broken seed': [(d) => put(d, 'setup/seed.json', '{}'), /seed\.json/],
};
test('the guard refuses', async (t) => {
  for (const [name, [breakIt, message]] of Object.entries(BROKEN)) {
    await t.test(name, () => {
      const dir = copy();
      breakIt(dir);
      const r = node(dir, 'scripts/check-layers.mjs', '--check');
      assert.equal(r.code, 1, r.out);
      assert.match(r.out, message);
    });
  }
});

test('an assembled site: the template\'s scope, lock and brand checks work unchanged', () => {
  const dir = copy();
  for (const f of ['admin', 'fonts', 'DESIGN.md', 'scripts/check-scope.mjs', 'scripts/check-locked.mjs', 'scripts/check-design-md.mjs', 'scripts/check-uiux.mjs', 'scripts/uiux.config.json', 'scripts/lib']) {
    cpSync(path.join(TEMPLATE, f), path.join(dir, f), { recursive: true, filter: (p) => !p.includes('node_modules') });
  }
  const git = (...a) => { const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', '-c', 'core.autocrlf=false', ...a], { cwd: dir, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); };
  git('init', '-q', '-b', 'main'); git('add', '-A'); git('commit', '-qm', 'site');

  for (const mode of ['storefront', 'admin', 'bundle']) { const r = node(dir, 'scripts/check-scope.mjs', mode, '--base', 'HEAD'); assert.equal(r.code, 0, `${mode}\n${r.out}`); }

  edit(dir, 'views/about.html', '關於我們</h1>', '認識我們</h1>');
  appendFileSync(path.join(dir, 'public/styles.css'), '.x { color: var(--ink); }\n');
  let r = node(dir, 'scripts/check-scope.mjs', 'storefront', '--base', 'HEAD');
  assert.equal(r.code, 0, r.out);
  assert.equal(node(dir, 'scripts/check-locked.mjs', '--base', 'HEAD').code, 0);

  edit(dir, 'views/about.html', '<h1>', '<h1 onclick="x()">');
  r = node(dir, 'scripts/check-scope.mjs', 'storefront', '--base', 'HEAD');
  assert.equal(r.code, 1);
  assert.match(r.out, /attribute onclick is not allowed/);
  edit(dir, 'views/about.html', ' onclick="x()"', '');

  for (const f of ['core/app.js', 'site.config.json', 'wrangler.jsonc', 'public/_headers', 'scripts/core.manifest.json', 'template.json', 'package.json']) {
    const before = readFileSync(path.join(dir, f));
    appendFileSync(path.join(dir, f), '\n');
    r = node(dir, 'scripts/check-scope.mjs', 'storefront', '--base', 'HEAD');
    assert.equal(r.code, 1, f);
    assert.match(r.out, new RegExp(`x ${f.replaceAll('.', '\\.')}`), f);
    assert.equal(node(dir, 'scripts/check-locked.mjs', '--base', 'HEAD').code, 1, f);
    writeFileSync(path.join(dir, f), before);
  }
});
