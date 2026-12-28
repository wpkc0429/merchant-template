// scripts/check-live.mjs: when a site may go online. The texts here are made up for the test; the platform repo compares
// writtenTexts() with the theme converter on every theme.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import { platformFormProblems, sampleProblems, writtenTexts } from '../scripts/check-live.mjs';

const PRESET = fileURLToPath(new URL('../', import.meta.url));
const tmp = mkdtempSync(path.join(os.tmpdir(), 'brochure-live-'));
after(() => rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }));
const json = (v) => `${JSON.stringify(v, null, 2)}\n`;

const LOGO = '<svg viewBox="0 0 1 1"><path d="M0"/></svg>';
const logoText = `svg:${createHash('sha256').update(LOGO).digest('hex').slice(0, 12)}`;
const HOME = `<header><a class="b-brand" href="/">${LOGO}{{text site.name}}</a></header><section data-block="plans"><p>NT$1,200 <strong>起</strong></p><blockquote><p>很好 &amp; 很快</p></blockquote><p>一般說明</p><img src="/assets/a.webp" alt="示範人像"></section>`;
const entry = (id, why, text) => ({ id, why, block: 'plans', text, views: ['home'], confirmation: null });
const REPORT = {
  _doc: 'x', theme: 't', version: '1.0.0', sample_content: true, blocking: ['price', 'testimonial', 'logo', 'person'],
  invented: [entry('a1', 'logo', logoText), entry('a2', 'price', 'NT$1,200 起'), entry('a3', 'testimonial', '很好 & 很快'), entry('a4', 'unchecked', '一般說明'), entry('a5', 'person', '示範人像')],
};
const RECORD = { theme: 'brand-corporate/t', version: '1.0.0', files: { 'setup/theme-report.json': createHash('sha256').update(json(REPORT)).digest('hex') } };
const YES = { by: '王小明', at: '2026-12-27' };
const report = (change = () => {}) => { const r = structuredClone(REPORT); r.sample_content = false; change(r); return json(r); };
const problems = (over = {}) => sampleProblems({ record: json(RECORD), report: report(), views: { home: HOME }, ...over });
const done = report((r) => { for (const e of r.invented) if (e.why !== 'unchecked') e.confirmation = YES; });

test('the texts of a view', () => {
  assert.deepEqual([...writtenTexts(HOME)].sort(), [logoText, 'NT$1,200 起', '一般說明', '很好 & 很快', '示範人像', '{{text site.name}}'].sort());
  assert.deepEqual([...writtenTexts('<p>a <a href="/">b</a> c</p><li><a href="/">d</a></li>{{#if x}}<p>e{{/if}}</p>')].sort(), ['a b c', 'd', 'e']);
});

test('a site right after a theme was applied is refused', () => {
  const p = problems({ report: json(REPORT) });
  assert.match(p[0], /sample_content is true, not false/);
  assert.deepEqual(p.slice(1).map((x) => x.split(' ')[2]), ['a1', 'a2', 'a3', 'a5']);
});

test('only the state and the footer changed: the texts are still listed, one by one', () => {
  assert.deepEqual(problems().map((x) => /^sample text (\S+) \((\S+)\) in home: /.exec(x)?.slice(1)), [['a1', 'logo'], ['a2', 'price'], ['a3', 'testimonial'], ['a5', 'person']]);
  assert.match(problems({ views: { home: `${HOME}<p>本頁為設計示意，內容虛構</p>` } })[0], /home\.html still says/);
});

test('a text stops blocking when it is changed, or confirmed by name and date for itself alone', () => {
  assert.deepEqual(problems({ report: done }), []);
  const ids = (over) => problems(over).map((x) => x.split(' ')[2]);
  assert.deepEqual(ids({ views: { home: HOME.replace('1,200', '1,500') } }), ['a1', 'a3', 'a5']);
  assert.deepEqual(ids({ report: report((r) => { r.invented[1].confirmation = YES; }) }), ['a1', 'a3', 'a5']);
  for (const c of [true, 'yes', {}, { by: '王小明' }, { at: '2026-12-27' }, { by: ' ', at: '2026-12-27' }, { by: 1, at: 1 }, [YES]]) {
    assert.ok(ids({ report: report((r) => { r.invented[1].confirmation = c; }) }).includes('a2'), JSON.stringify(c));
  }
  // Moved to another view, or written with a character reference, it is still the same text.
  assert.ok(ids({ views: { about: '<p>N&#84;$1,200 起</p>' } }).includes('a2'));
});

test('a missing, unreadable or altered report or record is refused, also when everything is confirmed', () => {
  const alter = (fn) => { const r = JSON.parse(done); fn(r); return json(r); };
  const cases = {
    'no report': [{ report: null }, /theme-report\.json is missing/],
    'no record': [{ record: null }, /site\.theme\.json is missing/],
    'neither': [{ record: null, report: null }, /made by a theme \(data-block\)/],
    'report is no JSON': [{ report: '{' }, /theme-report\.json cannot be read/],
    'report is null': [{ report: 'null' }, /theme-report\.json cannot be read/],
    'report without a list': [{ report: '{"sample_content":false}' }, /theme-report\.json cannot be read/],
    'an entry that is null': [{ report: alter((r) => { r.invented[0] = null; }) }, /theme-report\.json cannot be read/],
    'record is no JSON': [{ record: '' }, /site\.theme\.json cannot be read/],
    'record without the report': [{ record: '{"files":{}}' }, /site\.theme\.json cannot be read/],
    'an entry taken out': [{ report: alter((r) => r.invented.pop()) }, /not the report the theme was applied with/],
    'a reason changed': [{ report: alter((r) => { r.invented[1].why = 'unchecked'; }) }, /not the report/],
    'a text changed': [{ report: alter((r) => { r.invented[1].text = 'x'; }) }, /not the report/],
    'a reason taken off the list': [{ report: alter((r) => r.blocking.shift()) }, /not the report/],
    'a field added': [{ report: alter((r) => { r.confirm_all = true; }) }, /not the report/],
  };
  for (const [name, [over, message]] of Object.entries(cases)) assert.match(problems({ report: done, ...over }).join('\n'), message, name);
  for (const v of ['false', 0, null, undefined, 'no']) assert.match(problems({ report: alter((r) => { r.sample_content = v; }) }).join('\n'), /sample_content is/, String(v));
  assert.deepEqual(sampleProblems({ record: null, report: null, views: { home: '<p>x</p>' } }), []);
  assert.match(sampleProblems({ record: null, report: null, views: { home: '<p>x</p>' }, traces: ['setup/licenses'] }).join(), /a theme was applied \(setup\/licenses\)/);
});

/* ---- the command, on a copy of the preset made into a site ---- */
const node = (dir, args, env = {}) => {
  const clean = { ...process.env }; delete clean.WRANGLER_COMMAND;
  const r = spawnSync(process.execPath, args, { cwd: dir, encoding: 'utf8', env: { ...clean, ...env } });
  return { code: r.status, out: r.stdout + r.stderr };
};
let n = 0;
function site({ theme = false, real = true, written = real } = {}) {
  const dir = path.join(tmp, String(++n)), at = (f) => path.join(dir, f);
  cpSync(PRESET, dir, { recursive: true, filter: (f) => !/node_modules|\.wrangler|[\\/]tests$/.test(f.slice(PRESET.length)) });
  const set = (f, fn) => writeFileSync(at(f), fn(readFileSync(at(f), 'utf8')));
  set('template.json', (t) => t.replace('"isTemplate": true', '"isTemplate": false'));
  if (real) {
    set('site.config.json', (t) => t.replaceAll('.example.com"', '.brochure-site.dev"').replace('pk_REPLACE_WITH_PUBLISHABLE_KEY', 'pk_testkey123456'));
    set('wrangler.jsonc', (t) => t.replace('REPLACE_WITH_KV_NAMESPACE_ID', '0'.repeat(32)));
  }
  if (written) for (const f of ['views/about.html', 'views/services.html']) set(f, (t) => t.replace(/<p class="lede">[^<]*<\/p>/, '<p class="lede">這是擁有者自己寫的介紹。</p>'));
  if (theme) { writeFileSync(at('site.theme.json'), json(RECORD)); writeFileSync(at('setup/theme-report.json'), json(REPORT)); writeFileSync(at('views/home.html'), HOME); }
  assert.equal(node(dir, ['scripts/render-headers.mjs']).code, 0);
  assert.equal(node(dir, ['scripts/check-layers.mjs', '--update']).code, 0); // the lock of this scratch copy only
  return dir;
}
const live = (dir, env, ...args) => node(dir, ['scripts/check-live.mjs', ...args], env);

test('a finished site may go online; the template, placeholders and a broken guard may not', () => {
  const dir = site(), r = live(dir);
  assert.equal(r.code, 0, r.out);
  assert.equal(live(dir, { WRANGLER_COMMAND: 'deploy' }, '--build').code, 0);
  const bare = live(site({ real: false }));
  assert.equal(bare.code, 1);
  for (const m of [/site\.config\.json still holds REPLACE_WITH_/, /wrangler\.jsonc still holds REPLACE_WITH_/, /siteUrl is "https:\/\/www\.example\.com"/, /apiOrigin is/, /imageOrigin is/]) assert.match(bare.out, m);
  const file = path.join(dir, 'site.config.json'), config = readFileSync(file, 'utf8');
  for (const origin of ['http://api.brochure-site.dev', 'http://localhost:8080', 'http://127.0.0.1:8080', 'https://127.0.0.1', 'https://localhost', 'https://api.test']) {
    writeFileSync(file, config.replace('https://api.brochure-site.dev', origin));
    assert.match(live(dir).out, /apiOrigin is/, origin);
  }
  for (const key of ['1x00000000000000000000AA', '2x00000000000000000000AB', '3x00000000000000000000FF']) {
    writeFileSync(file, config.replace('"turnstileSiteKey": ""', `"turnstileSiteKey": "${key}"`));
    assert.match(live(dir).out, /turnstileSiteKey is a public test key/, key);
  }
  writeFileSync(file, config);
  // What the guard only warns about is seen here too: a form without a key may be right, but the owner has to know.
  const contact = path.join(dir, 'views/contact.html'), was = readFileSync(contact, 'utf8');
  writeFileSync(contact, was.replace('</main>', '<form method="post" data-form="contact"><input name="name"><button>送出</button></form></main>'));
  assert.match(live(dir).out, /^WARN  views\/contact\.html: has a form, but turnstileSiteKey[^\n]*\ncheck-live ok/);
  assert.equal(live(dir).code, 0);
  writeFileSync(contact, was);
  writeFileSync(path.join(dir, 'core/urls.js'), `${readFileSync(path.join(dir, 'core/urls.js'), 'utf8')}\n`);
  assert.match(live(dir).out, /the locked core was changed/);
  assert.equal(live(dir).code, 1);
  assert.match(live(PRESET).out, /this is the template/);
  const other = site();
  writeFileSync(path.join(other, 'wrangler.jsonc'), readFileSync(path.join(other, 'wrangler.jsonc'), 'utf8').replace('check-live.mjs --build', 'render-headers.mjs'));
  assert.match(live(other).out, /the layer guard fails:\nFAIL  wrangler\.jsonc needs build to be exactly/);
});

test('a site without a theme is not finished while the preset text is there', () => {
  const r = live(site({ written: false }));
  assert.equal(r.code, 1);
  assert.deepEqual(r.out.match(/^FAIL .*/gm), ['about', 'services'].map((v) => `FAIL  views/${v}.html still holds the text of the preset (套用主題後，這裡會換成主題的內容)`));
});

test('one file of a theme left behind is enough to ask for its report', () => {
  for (const f of ['setup/theme-sample.json', 'setup/theme-licenses.json', 'setup/licenses/OFL.txt']) {
    const dir = site();
    mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    writeFileSync(path.join(dir, f), '{}');
    const r = live(dir);
    assert.equal(r.code, 1, f);
    assert.match(r.out, /a theme was applied \(setup\/[a-z.-]+\), but site\.theme\.json and setup\/theme-report\.json are gone/, f);
  }
});

test('sample content: the local preview only, whatever else calls the build step', () => {
  const dir = site({ theme: true });
  assert.equal(live(dir).code, 1);
  for (const c of ['dev', 'types']) { const r = live(dir, { WRANGLER_COMMAND: c }, '--build'); assert.equal(r.code, 0, c); assert.match(r.out, /^preview: 5 thing\(s\) keep this site offline .*Never with --tunnel or --remote/); }
  for (const c of [undefined, '', 'deploy', 'versions upload', 'Dev', 'dev ', 'preview', 'true']) {
    const r = live(dir, c === undefined ? {} : { WRANGLER_COMMAND: c, NODE_ENV: 'development', CI: '' }, '--build');
    assert.equal(r.code, 1, String(c));
    assert.match(r.out, /sample text a2 \(price\)/);
  }
  assert.equal(live(dir, { WRANGLER_COMMAND: 'dev' }).code, 1, 'without --build the name is not looked at');
  for (const args of [['--force'], ['--api', '--build'], ['--build', '--skip'], ['--confirm-all']]) assert.equal(live(dir, { WRANGLER_COMMAND: 'dev' }, ...args).code, 2, args.join(' '));
  // A folder in the place of the report is not "no report".
  rmSync(path.join(dir, 'setup/theme-report.json')); mkdirSync(path.join(dir, 'setup/theme-report.json'));
  assert.match(live(dir).out, /theme-report\.json cannot be read/);
});

test('the forms are compared with what the platform has; no answer is a warning', async () => {
  const dir = site(), contact = path.join(dir, 'views/contact.html');
  const ask = async (status, body, calls = []) => {
    const warnings = [], out = await platformFormProblems(dir, (w) => warnings.push(w), async (url, init) => { calls.push([url, init.headers['X-Publishable-Key'], init.redirect]); if (!status) throw new TypeError('x'); return new Response(JSON.stringify(body), { status }); });
    return [out, warnings.length, calls];
  };
  assert.deepEqual(await ask(500), [[], 0, []]); // no form, no question
  writeFileSync(contact, readFileSync(contact, 'utf8').replace('</main>', '<form method="post" data-form="contact"><input name="name" required><button>送出</button></form></main>'));
  const field = { key: 'name', label: '姓名', type: 'text', required: true };
  assert.deepEqual(await ask(200, { key: 'contact', fields: [field], turnstile_required: false }), [[], 0, [['https://api.brochure-site.dev/api/v1/site/forms/contact/definition', 'pk_testkey123456', 'manual']]]);
  const [bad] = await ask(200, { key: 'contact', fields: [field, { ...field, key: 'phone', type: 'phone' }], turnstile_required: true });
  assert.equal(bad.length, 2, bad.join('\n'));
  assert.match(bad.join('\n'), /on the platform: .*phone[^]*turnstileSiteKey in site\.config\.json is empty/);
  for (const [status, body] of [[404, {}], [405, {}], [0], [302, {}], [200, {}], [200, null]]) assert.deepEqual((await ask(status, body)).slice(0, 2), [[], 1], String(status));
});

test('wrangler runs the check before every upload', () => {
  const w = JSON.parse(readFileSync(path.join(PRESET, 'wrangler.jsonc'), 'utf8').replace(/^\s*\/\/.*$/gm, ''));
  assert.deepEqual(w.build, { command: 'node scripts/check-live.mjs --build', watch_dir: 'setup' });
  // The keys of a preview in a terminal include one that opens a public tunnel.
  const { scripts } = JSON.parse(readFileSync(path.join(PRESET, 'package.json'), 'utf8'));
  assert.equal(scripts.dev, 'wrangler dev --show-interactive-dev-session=false');
  assert.equal(scripts.deploy, 'node scripts/release.mjs deploy');
  assert.equal(scripts.rollback, 'node scripts/release.mjs rollback');
});
