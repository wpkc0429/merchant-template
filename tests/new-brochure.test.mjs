// new-merchant.mjs --preset brochure. The sites are made from a scratch copy of the template whose preset is locked as it is on
// disk, so these tests also run while a reviewed core change waits for its new lock.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { TEMPLATE, V1, tmp, cleanup, node, git, read, write, makeMerchant } from './helpers.mjs';
import { createMerchant } from '../scripts/new-merchant.mjs';
import { listFiles } from '../scripts/lib/template.mjs';

after(cleanup);
const templateCopy = () => {
  const dir = path.join(tmp('mt-tpl-'), 'template');
  for (const f of listFiles(TEMPLATE)) { mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); copyFileSync(path.join(TEMPLATE, f), path.join(dir, f)); }
  const r = node(['scripts/check-layers.mjs', '--update'], path.join(dir, 'presets/brochure'));
  assert.equal(r.status, 0, r.out);
  return dir;
};
const TPL = templateCopy();
const VALUES = { name: '測試公司 "A" <i>', slug: 'test-site', apiBase: 'https://api.brochure-site.dev', publishableKey: 'pk_testkey123456', siteUrl: 'https://www.brochure-site.dev', imageOrigin: 'https://img.brochure-site.dev', adminOrigin: 'https://admin.brochure-site.dev' };
const make = (over = {}) => createMerchant({ target: path.join(tmp(), 'site'), preset: 'brochure', templateRoot: TPL, ...VALUES, ...over }).dest;

test('a brochure site: values, records, one clean commit and every guard', () => {
  const d = make(), json = (f) => JSON.parse(read(d, f));
  const c = json('site.config.json');
  assert.deepEqual([c.name, c.description, c.siteUrl, c.apiOrigin, c.imageOrigin, c.publishableKey], [VALUES.name, '', VALUES.siteUrl, VALUES.apiBase, VALUES.imageOrigin, VALUES.publishableKey]);
  assert.ok(Object.values(c.contact).every((v) => v === ''), 'no example contact details');
  assert.match(read(d, 'public/_headers'), /img-src .self. https:\/\/img\.brochure-site\.dev;/);
  assert.match(read(d, 'wrangler.jsonc'), /"name": "test-site"/);
  assert.match(read(d, 'admin/design/copy.js'), /"app\.name": "測試公司 \\"A\\" <i>後台"/);
  const t = json('template.json');
  assert.deepEqual([t.preset, t.isTemplate, t.version, t.merchant.slug, t.description, t.templateOnlyPaths], ['brochure', false, V1, 'test-site', undefined, undefined]);
  assert.match(read(d, '.template-version'), /; preset brochure \d/);
  assert.equal(git(d, 'status', '--porcelain').out, '');
  assert.equal(git(d, 'rev-list', '--count', 'HEAD').out.trim(), '1');
  assert.equal(git(d, 'remote').out, '');
  for (const mode of ['storefront', 'admin', 'bundle']) { const r = node(['scripts/check-scope.mjs', mode, '--base', 'HEAD'], d); assert.equal(r.status, 0, r.out); }
  for (const s of ['check-layers.mjs', 'check-design-md.mjs', 'check-uiux.mjs']) { const r = node([`scripts/${s}`, ...(s === 'check-layers.mjs' ? ['--check'] : [])], d); assert.equal(r.status, 0, r.out); }
  // The site's workflow calls only scripts that are there.
  const called = [...read(d, '.github/workflows/guards.yml').matchAll(/node (\S+\.mjs)/g)].map((m) => m[1]);
  assert.ok(called.length >= 6);
  for (const f of called) assert.ok(existsSync(path.join(d, f)), f);
  // What is left before it may go online is the KV id, and the texts of the preset.
  const live = node(['scripts/check-live.mjs'], d);
  assert.deepEqual(live.out.match(/^FAIL .*/gm), ['FAIL  wrangler.jsonc still holds REPLACE_WITH_ values', ...['about', 'services'].map((v) => `FAIL  views/${v}.html still holds the text of the preset (套用主題後，這裡會換成主題的內容)`)]);
});

test('a brochure site has nothing of a shop in front, and nothing of the template', () => {
  const d = make(), files = listFiles(d);
  assert.deepEqual(files.filter((f) => /cart|checkout|catalog|commerce/i.test(f) && !f.startsWith('admin/')), []);
  for (const f of files.filter((x) => /^(?:core|views|public|setup)\/|^site\.config\.json$|^CLAUDE\.md$/.test(x))) assert.doesNotMatch(readFileSync(path.join(d, f), 'latin1'), /cart\b|checkout/i, f);
  assert.deepEqual(files.filter((f) => /^(?:presets|tests|catalog|docs|\.claude|fonts\/tools)\/|new-merchant|sync-core|sync-brochure|import-catalog/.test(f)), []);
  assert.deepEqual(readdirSync(path.join(d, 'scripts')).sort(), ['check-design-md.mjs', 'check-layers.mjs', 'check-live.mjs', 'check-locked.mjs', 'check-scope.mjs', 'check-uiux.mjs', 'content-schema.mjs', 'core.manifest.json', 'form-definitions.mjs', 'lib', 'release.mjs', 'render-headers.mjs', 'uiux.config.json']);
  // Line ends: the lock and the headers compare bytes, so the site needs the template's rule.
  assert.equal(read(d, '.gitattributes'), read(TPL, '.gitattributes'));
  assert.match(git(d, 'check-attr', 'eol', 'core/app.js').out, /eol: lf/);
});

test('the lock of a site is the template\'s own; a preset that does not match it makes no site', () => {
  const d = make();
  assert.equal(read(d, 'scripts/core.manifest.json'), read(TPL, 'presets/brochure/scripts/core.manifest.json'));
  assert.equal(read(d, 'admin/scripts/core.manifest.json'), read(TPL, 'admin/scripts/core.manifest.json'));
  const bad = templateCopy(), target = path.join(tmp(), 'site');
  appendFileSync(path.join(bad, 'presets/brochure/core/app.js'), '\n// not reviewed\n');
  assert.throws(() => make({ templateRoot: bad, target }), /core\/app\.js: the locked core was changed/);
  assert.equal(existsSync(target), false);
});

test('without values the placeholders stay, the guards pass and the site may not go online', () => {
  const d = make({ apiBase: undefined, publishableKey: undefined, siteUrl: undefined, imageOrigin: undefined, adminOrigin: undefined, git: false });
  assert.equal(existsSync(path.join(d, '.git')), false);
  const r = node(['scripts/check-live.mjs'], d);
  assert.equal(r.status, 1);
  assert.match(r.out, /site\.config\.json still holds REPLACE_WITH_[^]*siteUrl is "https:\/\/www\.example\.com"/);
});

test('bad input is refused before anything is written', () => {
  const target = path.join(tmp(), 'site');
  for (const preset of ['', 'shop', 'Brochure', '../brochure', true]) assert.throws(() => make({ preset, target }), /--preset must be brochure/, String(preset));
  assert.throws(() => make({ siteUrl: 'http://www.brochure-site.dev', target }), /https/);
  // A platform on this machine: the core takes it too. No other http address, and never for the pictures.
  for (const apiBase of ['http://api.brochure-site.dev', 'http://127.0.0.2:8080', 'http://localhost.evil.test', 'http://[::1]:8080', 'http://0.0.0.0:8080', 'http://192.168.1.2']) assert.throws(() => make({ apiBase, target }), /https|origin/, apiBase);
  assert.throws(() => make({ imageOrigin: 'http://127.0.0.1:9000', target }), /https/);
  assert.throws(() => make({ target: path.join(TPL, 'x') }), /outside the template/);
  assert.equal(existsSync(target), false);
  write(target, 'keep.txt', 'mine');
  assert.throws(() => make({ target }), /not empty/);
  assert.deepEqual(readdirSync(target), ['keep.txt']);
});

test('a platform on this machine can be the API', () => {
  for (const apiBase of ['http://127.0.0.1:8080', 'http://localhost']) {
    const d = make({ apiBase, git: false });
    assert.equal(JSON.parse(read(d, 'site.config.json')).apiOrigin, apiBase);
    const r = node(['scripts/check-layers.mjs', '--check'], d);
    assert.equal(r.status, 0, r.out);
  }
});

test('a name with braces is refused before anything is written; the admin copy reads them as placeholders', () => {
  const target = path.join(tmp(), 'a', 'site');
  for (const name of ['{x}', 'A {', '} B']) assert.throws(() => make({ name, target }), /--name must not contain \{ or \}/, name);
  assert.equal(existsSync(path.dirname(target)), false);
});

test('a run that fails halfway leaves nothing behind, and an empty folder that was there stays', () => {
  const bad = templateCopy();
  write(bad, 'scripts/check-design-md.mjs', 'console.log("no contrast"); process.exit(1);');
  const outer = tmp(), fresh = path.join(outer, 'a', 'b', 'site'), empty = path.join(tmp(), 'site');
  mkdirSync(empty);
  assert.throws(() => make({ templateRoot: bad, target: fresh }), /no contrast/);
  assert.deepEqual(readdirSync(outer), []);
  assert.throws(() => make({ templateRoot: bad, target: empty }), /no contrast/);
  assert.deepEqual(readdirSync(empty), []);
  // The last step: git, whose object files are read-only.
  const hooks = path.join(tmp(), 'hooks'), was = { ...process.env };
  write(hooks, 'pre-commit', '#!/bin/sh\necho not today >&2\nexit 1\n');
  chmodSync(path.join(hooks, 'pre-commit'), 0o755);
  Object.assign(process.env, { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.hooksPath', GIT_CONFIG_VALUE_0: hooks });
  try { for (const target of [fresh, empty]) assert.throws(() => make({ target }), /git .*not today/s); }
  finally { for (const k of ['GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0']) if (k in was) process.env[k] = was[k]; else delete process.env[k]; }
  assert.deepEqual([readdirSync(outer), readdirSync(empty)], [[], []]);
  assert.ok(existsSync(path.join(make({ target: empty }), 'core/app.js')), 'and then it works');
});

test('the contrast check of a brochure site: the admin part is the template\'s, no pair is left unchecked', () => {
  const [own, shop] = ['presets/brochure/scripts/uiux.config.json', 'scripts/uiux.config.json'].map((f) => JSON.parse(read(TEMPLATE, f)));
  assert.deepEqual(own.sites.admin, shop.sites.admin);
  assert.equal(own.maxUnresolvedPairs, 0);
  const d = make({ git: false }), css = read(d, 'public/styles.css');
  write(d, 'public/styles.css', css.replace(/--muted: #[0-9a-f]{6}/, '--muted: #c0c0c0'));
  const r = node(['scripts/check-uiux.mjs'], d);
  assert.equal(r.status, 1);
  assert.match(r.out, /FAIL .*--muted on --paper/);
});

test('a shop gets nothing of the preset; the command line makes both', () => {
  const shop = makeMerchant();
  assert.deepEqual(listFiles(shop.dir).filter((f) => /^(?:core|views|presets|setup)\/|site\.config|check-live/.test(f)), []);
  assert.equal(JSON.parse(read(shop.dir, 'template.json')).preset, undefined);
  const d = path.join(tmp(), 'cli');
  const r = node(['scripts/new-merchant.mjs', d, '--name', '公司', '--slug', 'cli-site', '--preset', 'brochure', '--no-git'], TPL);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /preset brochure[^]*PRIVATE GitHub repo/);
  assert.notEqual(node(['scripts/new-merchant.mjs', `${d}2`, '--name', '公司', '--slug', 'cli-site', '--preset'], TPL).status, 0);
  assert.equal(existsSync(`${d}2`), false);
});
