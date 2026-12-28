// sync-core.mjs --site: the core update of a brochure site. One scratch template repo with two releases: V1 without content.schema.json, as
// the first brochure sites were, and V2 with today's files and some changes.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { TEMPLATE, V1, V2, cleanup, git, makeMerchant, node, read, snap, tmp, write } from './helpers.mjs';
import { createMerchant } from '../scripts/new-merchant.mjs';
import { listFiles } from '../scripts/lib/template.mjs';

after(cleanup);
const P = 'presets/brochure/';
const must = (r) => { assert.equal(r.status, 0, r.out); return r.out; };
const TPL = path.join(tmp('mt-tpl-'), 'template');
const json = (dir, f, fn) => { const v = JSON.parse(read(dir, f)); fn(v); write(dir, f, `${JSON.stringify(v, null, 2)}\n`); };
const checkout = (ref) => must(git(TPL, 'checkout', '-q', ref));
function release(version, change) {
  json(TPL, 'template.json', (t) => { t.version = version; });
  change();
  must(node(['scripts/check-layers.mjs', '--update'], path.join(TPL, P))); // the lock of this scratch copy only
  must(git(TPL, 'add', '-A')); must(git(TPL, 'commit', '-q', '-m', version)); must(git(TPL, 'tag', '-a', `v${version}`, '-m', version));
}
for (const f of listFiles(TEMPLATE)) { mkdirSync(path.dirname(path.join(TPL, f)), { recursive: true }); copyFileSync(path.join(TEMPLATE, f), path.join(TPL, f)); }
must(git(TPL, 'init', '-q', '-b', 'main'));
const NOW = read(TPL, `${P}template.json`), log = read(TPL, 'docs/CORE-CHANGELOG.md').replace(/^## v\d+\.\d+\.\d+ \(UNRELEASED[\s\S]*?(?=^## v\d)/gm, '' + '');
release(V1, () => {
  json(TPL, `${P}template.json`, (t) => { t.sites.storefront.designPaths = t.sites.storefront.designPaths.filter((p) => p !== 'content.schema.json'); t.merchantOwnedPaths = t.merchantOwnedPaths.filter((p) => p !== 'releases.json'); delete t.keepExtraPaths; });
  rmSync(path.join(TPL, P, 'content.schema.json'));
  write(TPL, `${P}core/gone.js`, 'export {};\n');
  write(TPL, 'docs/CORE-CHANGELOG.md', log);
});
release(V2, () => {
  write(TPL, `${P}template.json`, NOW);
  copyFileSync(path.join(TEMPLATE, P, 'content.schema.json'), path.join(TPL, P, 'content.schema.json'));
  rmSync(path.join(TPL, P, 'core/gone.js'));
  write(TPL, `${P}core/new.js`, 'export {};\n');
  write(TPL, `${P}.claude/settings.json`, '{}\n');
  json(TPL, `${P}template.json`, (t) => { t.lockedPaths.push('tools/'); });
  write(TPL, `${P}tools/a.mjs`, '\n');
  write(TPL, `${P}core/urls.js`, `${read(TPL, `${P}core/urls.js`)}// next\n`);
  write(TPL, `${P}views/home.html`, read(TPL, `${P}views/home.html`).replace('</main>', '<p>新的預設</p></main>'));
  write(TPL, `${P}public/styles.css`, `${read(TPL, `${P}public/styles.css`)}/* next */\n`);
});
const LATEST = git(TPL, 'rev-parse', 'HEAD').out.trim();
checkout(`v${V1}`);
const FIRST = createMerchant({ target: path.join(tmp(), 'site'), preset: 'brochure', templateRoot: TPL, name: '測試公司', slug: 'test-site', apiBase: 'https://api.brochure-site.dev', publishableKey: ['pk', 'testkey123456'].join('_'), siteUrl: 'https://www.brochure-site.dev', imageOrigin: 'https://img.brochure-site.dev' }).dest;
// What its owner has done since.
write(FIRST, 'views/about.html', read(FIRST, 'views/about.html').replace('<main', '<main class="own"'));
write(FIRST, 'public/styles.css', `${read(FIRST, 'public/styles.css')}.own { color: var(--ink); }\n`);
write(FIRST, 'releases.json', '{ "releases": [] }\n');
write(FIRST, '.claude/notes.md', 'own notes\n');
write(FIRST, 'setup/own.txt', 'x\n');
must(git(FIRST, 'add', '-A')); must(git(FIRST, 'commit', '-q', '-m', 'own work'));
checkout(`v${V2}`);

const site = () => { const d = path.join(tmp(), 'site'); cpSync(FIRST, d, { recursive: true }); return d; };
const commit = (d) => { must(git(d, 'add', '-A')); must(git(d, 'commit', '-q', '-m', 'x')); };
const update = (d, ...flags) => node(['scripts/sync-core.mjs', '--site', d, ...flags], TPL);
const clean = (d) => assert.equal(git(d, 'status', '--porcelain', '--untracked-files=all').out, '');
const refused = (d, message, ...flags) => { const r = update(d, '--yes', ...flags); assert.equal(r.status, 2, r.out); assert.match(r.out, message); };

test('an older site gets the new core, content.schema.json and the new lists; nothing of its own is touched', () => {
  const d = site(), mine = ['views/home.html', 'views/about.html', 'public/styles.css', 'releases.json', '.claude/notes.md', 'setup/own.txt', 'site.config.json', 'wrangler.jsonc', 'admin/design/copy.js', 'README.md', 'DESIGN.md'];
  const before = snap(d, mine), was = JSON.parse(read(d, 'template.json'));
  assert.ok(!existsSync(path.join(d, 'content.schema.json')) && !was.sites.storefront.designPaths.includes('content.schema.json'));
  const dry = update(d, '--dry-run');
  assert.match(must(dry), /added \(4\):\n {2}\+ \.claude\/settings\.json\n {2}\+ core\/new\.js\n {2}\+ tools\/a\.mjs\n {2}\+ content\.schema\.json[^]*changed \(2\):\n {2}~ core\/urls\.js\n {2}~ scripts\/core\.manifest\.json[^]*removed \(1\):\n {2}- core\/gone\.js[^]*nothing changed/);
  clean(d);
  const r = update(d, '--yes');
  must(r);
  assert.deepEqual(snap(d, mine), before);
  for (const f of ['core/urls.js', 'core/new.js', 'content.schema.json', 'scripts/core.manifest.json', 'scripts/release.mjs']) assert.equal(read(d, f), read(TPL, P + f), f);
  assert.ok(!existsSync(path.join(d, 'core/gone.js')));
  const t = JSON.parse(read(d, 'template.json')), now = JSON.parse(read(TPL, `${P}template.json`));
  assert.deepEqual([t.version, t.presetVersion, t.isTemplate, t.merchant, t.description, t.templateOnlyPaths], [V2, now.version, false, was.merchant, undefined, undefined]);
  for (const k of ['sites', 'lockedPaths', 'merchantOwnedPaths', 'keepExtraPaths', 'manifests']) assert.deepEqual(t[k], now[k], k);
  const history = read(d, '.template-version').split('\n');
  assert.equal(history[0], V2);
  assert.match(history[2], new RegExp(`sync ${V1} -> ${V2} from tag v${V2} \\(commit ${LATEST.slice(0, 12)}\\)`));
  must(node(['scripts/check-layers.mjs', '--check'], d));
  commit(d);
  refused(d, /is not newer than/);
});

test('a content.schema.json that the site has stays', () => {
  const d = site(), own = '{ "format": 2, "types": {}, "documents": {}, "note": "" }\n';
  write(d, 'content.schema.json', own.replace(', "note": ""', '')); commit(d);
  const kept = read(d, 'content.schema.json');
  must(update(d, '--yes'));
  assert.equal(read(d, 'content.schema.json'), kept);
});

test('a changed core is refused and named, also where no manifest looks, also when the site locked it again', () => {
  const cases = {
    'a file in the manifest': [(d) => write(d, 'core/urls.js', `${read(d, 'core/urls.js')}// mine\n`), /changed the locked core[^]*\n {2}core\/urls\.js/],
    'and locked again': [(d) => { write(d, 'core/urls.js', `${read(d, 'core/urls.js')}// mine\n`); must(node(['scripts/check-layers.mjs', '--update'], d)); }, /\n {2}core\/urls\.js\n {2}scripts\/core\.manifest\.json/],
    'a script of the template root': [(d) => write(d, 'scripts/lib/template.mjs', '// mine\n'), /\n {2}scripts\/lib\/template\.mjs/],
    'the rules': [(d) => write(d, 'CLAUDE.md', 'mine\n'), /\n {2}CLAUDE\.md/],
    'a file of the core that is gone': [(d) => rmSync(path.join(d, 'fonts/README.md')), /\n {2}fonts\/README\.md/],
    'a file that is not of the core': [(d) => write(d, 'scripts/mine.mjs', '\n'), /\n {2}scripts\/mine\.mjs/],
    'the core of the admin': [(d) => write(d, 'admin/app.js', '// mine\n'), /\n {2}admin\/app\.js/],
  };
  for (const [name, [change, message]] of Object.entries(cases)) {
    const d = site(); change(d); commit(d);
    refused(d, message);
    clean(d);
    assert.equal(read(d, '.template-version').split('\n')[0], V1, name);
  }
});

test('a file of the site where the new version has one, or in a folder that it locks, is refused and named', () => {
  const cases = {
    '.claude/settings.json': (d) => write(d, '.claude/settings.json', '{ "mine": 1 }\n'),
    'tools/a.mjs': (d) => { write(d, '.git/info/exclude', 'tools/\n'); write(d, 'tools/a.mjs', '// mine, and git does not know it\n'); },
    'tools/mine.mjs': (d) => write(d, 'tools/mine.mjs', '// mine\n'),
  };
  for (const [file, change] of Object.entries(cases)) {
    const d = site(); change(d); git(d, 'add', '-A'); git(d, 'commit', '-q', '-m', 'mine');
    const mine = read(d, file);
    refused(d, new RegExp(`brings files where the site has its own, or takes over the folder[^]*\\n {2}${file.replaceAll('.', '\\.')}`));
    assert.equal(read(d, file), mine); clean(d);
  }
  // The workflow of the template, changed by the site.
  const d = site(), flow = '.github/workflows/guards.yml';
  write(d, flow, `${read(d, flow)}# mine\n`); commit(d);
  refused(d, /\n {2}\.github\/workflows\/guards\.yml/);
  // One that is the same already is no conflict, and an own workflow with another name stays.
  const same = site(); write(same, '.claude/settings.json', '{}\n'); write(same, '.github/workflows/ci.yml', 'mine\n'); commit(same);
  must(update(same, '--yes'));
  assert.equal(read(same, '.github/workflows/ci.yml'), 'mine\n');
});

test('the version of the site is found by its commit or its tag; without both nothing is written over', () => {
  const d = site(); write(d, '.template-version', `${V1}\n`); commit(d);
  must(update(d, '--dry-run')); // by the tag
  write(d, 'scripts/lib/template.mjs', '// mine\n'); commit(d);
  refused(d, /\n {2}scripts\/lib\/template\.mjs/);
  const e = site(); write(e, '.template-version', `${V1}\n`); commit(e);
  const old = git(TPL, 'rev-parse', `v${V1}`).out.trim();
  must(git(TPL, 'tag', '-d', `v${V1}`));
  try { refused(e, /is not in this checkout, so nothing tells its files from what you wrote yourself[^]*fetch --tags/); clean(e); } finally { must(git(TPL, 'update-ref', `refs/tags/v${V1}`, old)); }
});

test('refused: a shop, open changes, no release tag, a --from, a shop\'s own copy of the script', () => {
  const d = site();
  write(d, 'views/home.html', `${read(d, 'views/home.html')}\n`);
  refused(d, /not committed:\n M views\/home\.html/);
  must(git(d, 'checkout', '-q', '.'));
  refused(d, /without --from/, '--from', TPL);
  refused('', /needs the folder/);
  const shop = makeMerchant().dir;
  refused(shop, /is not a brochure site\. A shop is updated from inside its own repo/);
  const r = node(['scripts/sync-core.mjs', '--site', d, '--yes'], shop);
  assert.deepEqual([r.status, /run the sync-core\.mjs of the template checkout/.test(r.out)], [2, true]);
  must(git(TPL, 'tag', '-d', `v${V2}`));
  try {
    refused(d, /not at a release tag/);
    assert.match(must(update(d, '--dry-run', '--allow-untagged')), /UNTAGGED/);
  } finally { must(git(TPL, 'tag', '-a', `v${V2}`, '-m', V2)); }
  clean(d);
});

test('a guard that fails afterwards puts every file back; a design-layer action needs its own yes', () => {
  try {
    checkout('main');
    write(TPL, `${P}scripts/check-layers.mjs`, read(TPL, `${P}scripts/check-layers.mjs`).replace("const template = ", "if (read('public/styles.css').includes('.own')) fail('no longer allowed');\nconst template = "));
    write(TPL, 'docs/CORE-CHANGELOG.md', `## v${V2} (2027-01-01)\n\nDesign-layer action: only for shops.\nBrochure design-layer action: write the new part.\n\n${log}`);
    must(node(['scripts/check-layers.mjs', '--update'], path.join(TPL, P))); must(git(TPL, 'commit', '-qam', 'later'));
    const d = site(), ask = update(d, '--yes', '--allow-untagged');
    assert.equal(ask.status, 3, ask.out);
    assert.match(ask.out, /write the new part\./);
    assert.doesNotMatch(ask.out, /only for shops/);
    const r = update(d, '--yes', '--allow-untagged', '--ack-design-actions');
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /UPDATE FAILED, every file is as it was:[^]*no longer allowed/);
    clean(d);
  } finally { checkout(`v${V2}`); }
});
