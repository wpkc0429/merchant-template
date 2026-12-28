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
  'a wrangler.json, which wrangler would read instead': [(d) => put(d, 'wrangler.json', '{}'), /wrangler\.json: wrangler would read it/],
  'the same in other letters': [(d) => put(d, 'Wrangler.JSON', '{}'), /Wrangler\.JSON: wrangler would read it/],
  'a wrangler.toml': [(d) => put(d, 'wrangler.toml', ''), /wrangler\.toml: wrangler would read it/],
  'a settings file of the new kind': [(d) => put(d, 'cloudflare.config.ts', ''), /cloudflare\.config\.ts: wrangler would read it/],
  'a redirect to other settings': [(d) => put(d, '.wrangler/deploy/config.json', '{"configPath":"../../x.json"}'), /\.wrangler\/deploy\/config\.json: wrangler would read it/],
  'no build step': [(d) => edit(d, 'wrangler.jsonc', '"build": {', '"bild": {'), /wrangler\.jsonc needs build to be exactly/],
  'another build step': [(d) => edit(d, 'wrangler.jsonc', 'check-live.mjs --build', 'render-headers.mjs'), /needs build to be exactly/],
  'the build step in another folder': [(d) => edit(d, 'wrangler.jsonc', '"watch_dir": "setup"', '"watch_dir": "setup", "cwd": "other"'), /needs build to be exactly/],
  'another watched folder': [(d) => edit(d, 'wrangler.jsonc', '"watch_dir": "setup"', '"watch_dir": "views"'), /needs build to be exactly/],
  'an environment with its own build step': [(d) => edit(d, 'wrangler.jsonc', '"main":', '"env": { "live": { "build": { "command": "exit 0" } } },\n  "main":'), /wrangler\.jsonc needs no "env" section/],
  'a core module replaced while bundling': [(d) => edit(d, 'wrangler.jsonc', '"main":', '"alias": { "./app.js": "./other.js" },\n  "main":'), /wrangler\.jsonc needs no "alias"/],
  'runtime dependency': [(d) => edit(d, 'package.json', '"devDependencies"', '"dependencies": { "x": "1.0.0" },\n  "devDependencies"'), /no runtime dependencies/],
  'version range': [(d) => edit(d, 'package.json', '"wrangler": "', '"wrangler": "^'), /one exact version/],
  'changed core': [(d) => appendFileSync(path.join(d, 'core/urls.js'), '\n'), /core\/urls\.js: the locked core was changed/],
  'extra core file': [(d) => put(d, 'core/extra.js', '1'), /core\/extra\.js: the locked core has no such file/],
  'removed core file': [(d) => rmSync(path.join(d, 'public/_core/preview.css')), /preview\.css: the locked core lost this file/],
  'a form without a key': [(d) => edit(d, 'views/contact.html', '</main>', '<form method="post"></form></main>'), /contact\.html:\d+: a form needs data-form/],
  'a Turnstile key that is none': [(d) => edit(d, 'site.config.json', '"turnstileSiteKey": ""', '"turnstileSiteKey": "https://evil.test"'), /turnstileSiteKey/],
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

test('texts for the platform\'s form: the guard wants content.schema.json to fit, and --write brings the texts over', () => {
  const d = copy(), run = (...a) => node(d, 'scripts/content-schema.mjs', ...a), guard = () => node(d, 'scripts/check-layers.mjs');
  assert.match(run().out, /nothing in the views is edited/);
  rmSync(path.join(d, 'content.schema.json')); // as in a site made before the preset had one
  assert.match(run().out, /nothing in the views is edited/);
  edit(d, 'views/home.html', '<p class="lede">', '<h2 data-edit="page.content.hero.title">新的標題</h2><p class="lede">');
  assert.match(guard().out, /FAIL {2}content\.schema\.json: missing, but 1 part/);
  const field = { type: 'string', title: '標題', maxLength: 60, default: '舊的標題' }, object = (properties) => ({ type: 'object', additionalProperties: false, properties });
  put(d, 'content.schema.json', JSON.stringify({ format: 2, types: { home: { title: '首頁', schema: object({ hero: { title: '頁首', ...object({ title: field }) } }) } }, documents: { home: { type: 'home' } }, collections: {} }));
  assert.equal(guard().code, 1);
  assert.match(guard().out, /home\.hero\.title: its default is not the text in the view/);
  assert.equal(run('--write').code, 0);
  assert.equal(guard().code, 0, guard().out);
  assert.match(readFileSync(path.join(d, 'content.schema.json'), 'utf8'), /"default": "新的標題"/);
  put(d, 'setup/theme-report.json', '{"sample_content":true}');
  assert.match(run().out, /do not register content\.schema\.json/);
  assert.equal(run('--other').code, 2);
});

const FORM = readFileSync(new URL('fixtures/form.html', import.meta.url), 'utf8');
const OTHERS = [['email', 'email', true], ['phone', 'phone'], ['day', 'date'], ['topic', 'select', true, ['1\u00a0到\u00a02\u00a0位', '其他']], ['times', 'multiselect', false, ['上午', '下午']], ['message', 'textarea', true]]
  .map(([key, type, required = false, options]) => ({ key, label: key, type, required, ...(options ? { options } : {}) }));
const FORMS = { _doc: 'x', forms: [{ key: 'contact', name: '{{site.name}}聯絡表單', views: ['contact'], fields: [{ key: 'name', label: '姓名', type: 'text', required: true }, ...OTHERS, { key: 'consent', label: '我同意{{site.name}}使用資料', type: 'consent', required: true }] }] };
function withForm() {
  const d = copy();
  edit(d, 'views/contact.html', '</main>', `${FORM}</main>`);
  assert.equal(node(d, 'scripts/check-layers.mjs').code, 0); // a site may have its forms in the platform only
  put(d, 'setup/forms.json', JSON.stringify(FORMS));
  return d;
}

test('a site with a form but no Turnstile key: the guard passes and says what is missing', () => {
  const d = withForm(), run = () => node(d, 'scripts/check-layers.mjs');
  edit(d, 'template.json', '"isTemplate": true', '"isTemplate": false');
  assert.equal(run().code, 0);
  assert.match(run().out, /views\/contact\.html: has a form, but turnstileSiteKey in site\.config\.json is empty/);
  edit(d, 'site.config.json', '"turnstileSiteKey": ""', '"turnstileSiteKey": "1x00000000000000000000AA"');
  assert.doesNotMatch(run().out, /turnstileSiteKey/);
});

test('a form that differs from its definition would never be accepted: the guard and the definitions refuse it', () => {
  const d = withForm(), setup = JSON.stringify(FORMS), view = readFileSync(path.join(d, 'views/contact.html'), 'utf8');
  const both = (message) => { for (const f of ['check-layers', 'form-definitions']) { const r = node(d, `scripts/${f}.mjs`); assert.equal(r.code, 1, `${f} ${message}`); assert.match(r.out, message); } };
  for (const [from, to, message] of [
    ['name="email" type="email"', 'name="mail" type="email"', /views\/contact\.html: the field "mail" is not in the definition\n.*the required field "email" is missing/],
    ['name="phone" type="tel"', 'name="phone" type="text"', /the field "phone" is text, but phone in the definition/],
    ['value="上午"', 'value="早上"', /"早上" is no option of "times"/],
    ['<option>其他<', '<option>別的<', /"別的" is no option of "topic"/],
    ['data-form="contact"', 'data-form="other"', /form "other" in views\/contact\.html: has no definition/],
  ]) { edit(d, 'views/contact.html', from, to); both(message); put(d, 'views/contact.html', view); }
  for (const [from, to, message] of [['"key":"phone","label":"phone","type":"phone","required":false', '"key":"fax","label":"fax","type":"phone","required":true', /the required field "fax" is missing/], [setup, '{}', /needs "forms"/]]) {
    put(d, 'setup/forms.json', setup.replace(from, to));
    both(message);
  }
  put(d, 'setup/forms.json', setup);
  assert.equal(node(d, 'scripts/check-layers.mjs').code, 0);
});

test('the forms for the platform: the name filled in, the notes left out, and only what the platform takes', () => {
  const d = withForm(), run = () => node(d, 'scripts/form-definitions.mjs');
  const { name } = JSON.parse(readFileSync(path.join(d, 'site.config.json'), 'utf8'));
  const [{ fields }] = FORMS.forms, consent = fields.at(-1);
  const want = { key: 'contact', name: `${name}聯絡表單`, fields: [...fields.slice(0, -1), { ...consent, label: `我同意${name}使用資料` }] };
  assert.deepEqual(JSON.parse(run().out), [want]);
  edit(d, 'site.config.json', '"turnstileSiteKey": ""', '"turnstileSiteKey": "1x00000000000000000000AA"');
  assert.deepEqual(JSON.parse(run().out), [{ ...want, turnstile_required: true }]);
  for (const [from, to, message] of [['我同意', '長'.repeat(100), /at most 100 characters/], ['我同意', '<b>', /without < or >/], ['"key":"contact"', '"key":"other"', /no view has the form "other"/]]) {
    put(d, 'setup/forms.json', JSON.stringify(FORMS).replace(from, to));
    assert.equal(run().code, 1);
    assert.match(run().out, message);
  }
  assert.equal(node(copy(), 'scripts/form-definitions.mjs').code, 1);
});

test('a wrangler.json in a folder above is refused: wrangler looks there before it takes wrangler.jsonc', () => {
  const outer = path.join(tmp, 'outer'), dir = path.join(outer, 'a', 'site');
  mkdirSync(path.dirname(dir), { recursive: true });
  cpSync(copy(), dir, { recursive: true });
  assert.equal(node(dir, 'scripts/check-layers.mjs').code, 0);
  put(outer, 'wrangler.json', '{}');
  const r = node(dir, 'scripts/check-layers.mjs');
  assert.equal(r.code, 1);
  assert.match(r.out, /wrangler\.json: wrangler would read it/);
});

test('the lock holds the deploy check and the contrast settings; without --check the guard says that it did not compare', () => {
  for (const f of ['scripts/check-live.mjs', 'scripts/uiux.config.json']) {
    const dir = copy();
    assert.equal(node(dir, 'scripts/check-layers.mjs', '--update').code, 0); // this scratch copy only
    let r = node(dir, 'scripts/check-layers.mjs', '--check');
    assert.deepEqual([r.code, r.out], [0, 'layer guard ok\n']);
    appendFileSync(path.join(dir, f), '\n');
    r = node(dir, 'scripts/check-layers.mjs');
    assert.deepEqual([r.code, r.out], [0, 'layer guard ok (locked core NOT compared; use --check)\n']);
    r = node(dir, 'scripts/check-layers.mjs', '--check');
    assert.equal(r.code, 1);
    assert.match(r.out, new RegExp(`FAIL  ${f.replaceAll('.', '\\.')}: the locked core was changed`));
    rmSync(path.join(dir, f));
    assert.match(node(dir, 'scripts/check-layers.mjs', '--check').out, new RegExp(`FAIL  ${f.replaceAll('.', '\\.')}: the locked core lost this file`));
  }
});

test('an assembled site: the template\'s scope, lock and brand checks work unchanged', () => {
  const dir = copy();
  for (const f of ['admin', 'fonts', 'DESIGN.md', 'scripts/check-scope.mjs', 'scripts/check-locked.mjs', 'scripts/check-design-md.mjs', 'scripts/check-uiux.mjs', 'scripts/lib']) {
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
