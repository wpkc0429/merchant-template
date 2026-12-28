// scripts/release.mjs against a fake wrangler: a program at the same place, with the answers of the real one (4.173.1), whose "Cloudflare" is
// a JSON file. Nothing here reaches the network.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';

const PRESET = fileURLToPath(new URL('../', import.meta.url));
const tmp = mkdtempSync(path.join(os.tmpdir(), 'brochure-release-'));
after(() => rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }));

const WRANGLER = `
const fs = require('node:fs'), path = require('node:path'), { spawnSync } = require('node:child_process');
const file = path.join(__dirname, 'cloud.json'), cloud = JSON.parse(fs.readFileSync(file, 'utf8')), args = process.argv.slice(2);
const save = () => fs.writeFileSync(file, JSON.stringify(cloud)), val = (n) => args[args.indexOf(n) + 1];
const die = (m) => { console.error(m); process.exit(1); };
// As the real one: it asks a person at a terminal, and says yes to itself everywhere else.
const { isatty } = require('node:tty');
const confirm = (q) => {
  const { CI, RUN_ID, BUILD_ID } = process.env;
  if (!isatty(0) || !isatty(1) || (CI !== 'false' && (CI || RUN_ID || BUILD_ID))) { cloud.answeredItself.push(q); save(); return true; }
  const c = Buffer.alloc(1); let a = '';
  while (fs.readSync(0, c, 0, 1) && c[0] !== 10) a += c;
  cloud.asked.push(q); save();
  return a.trim() === 'y';
};
cloud.calls.push(args.join(' ')); if (process.env.CLOUDFLARE_ENV || process.env.WRANGLER_CI_OVERRIDE_NAME) cloud.calls.push('WRONG ENV');
save();
const on = cloud.deployments.at(-1), put = (version) => { cloud.deployments.push({ created_on: new Date(Date.now() - (cloud.age || 0)).toISOString(), versions: [{ version_id: version, percentage: 100 }] }); save(); };
if (args.includes('--json') && isatty(0)) die('a question of status could wait for ever');
if (cloud.mode === 'logged-out') die('You must be logged in');
if (args[0] === 'deployments') { if (!on) die('X [ERROR] This Worker does not exist on your account. [code: 10007]'); console.log(JSON.stringify(on)); }
else if (args[0] === 'versions') console.log(JSON.stringify({ id: args[2], annotations: { 'workers/tag': cloud.versions[args[2]] } }));
else if (args[0] === 'deploy') {
  const b = spawnSync(process.execPath, ['scripts/check-live.mjs', '--build'], { encoding: 'utf8', env: { ...process.env, WRANGLER_COMMAND: 'deploy' } });
  if (b.status !== 0) die(b.stdout);
  if (cloud.mode === 'upload-fails') die('X [ERROR] upload failed');
  if (cloud.mode === 'says-yes-does-nothing') process.exit(0);
  const v = 'v' + (Object.keys(cloud.versions).length + 1);
  cloud.versions[v] = cloud.mode === 'someone-else' ? 'by-hand' : val('--tag'); save(); put(v);
  if (cloud.mode === 'cut-off') { process.kill(process.ppid, 'SIGKILL'); process.exit(1); }
  if (cloud.mode === 'foreign-dns' && !confirm('overwrite the DNS record?')) die('Publishing to Custom Domain was skipped');
  if (cloud.mode === 'domain-fails') die('X [ERROR] the domain is taken');
  if (cloud.mode === 'slow') Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 4000);
  cloud.domain = v; save();
} else if (args[0] === 'rollback') {
  if (cloud.mode === 'rollback-fails') die('X [ERROR] KV namespace not found');
  if (!confirm('deploy this version to 100%?')) process.exit(0);
  if (cloud.mode === 'secrets' && !confirm('secrets have changed, go on?')) process.exit(0);
  put(args[1]);
  if (cloud.mode === 'cut-off') process.kill(process.ppid, 'SIGKILL');
}`;
const DAY = 86_400_000, TTY = `--import=${new URL('./tty.mjs', import.meta.url)}`;
/** The environment of a person at a terminal, also when these tests run in CI. */
const person = (more = {}) => { const { CI, RUN_ID, BUILD_ID, ...env } = process.env; return { ...env, NODE_OPTIONS: TTY, ...more }; };
let n = 0;

/** A finished site in a git repo of its own, with the fake in node_modules. */
function site({ sample = false } = {}) {
  const dir = path.join(tmp, String(++n)), at = (f) => path.join(dir, f), read = (f) => readFileSync(at(f), 'utf8');
  cpSync(PRESET, dir, { recursive: true, filter: (f) => !/node_modules|\.wrangler|[\\/]tests$/.test(f.slice(PRESET.length)) });
  const set = (f, fn) => writeFileSync(at(f), fn(read(f)));
  const run = (cmd, args) => { const r = spawnSync(cmd, args, { cwd: dir, encoding: 'utf8' }); return { code: r.status, out: r.stdout + r.stderr }; };
  const must = (cmd, args) => { const r = run(cmd, args); assert.equal(r.code, 0, `${args.join(' ')}: ${r.out}`); return r.out.trim(); };
  set('template.json', (t) => t.replace('"isTemplate": true', '"isTemplate": false'));
  set('site.config.json', (t) => t.replaceAll('.example.com"', '.brochure-site.dev"').replace(/pk_REPLACE_[A-Z_]+/, 'pk_' + 'testkey123456'));
  set('wrangler.jsonc', (t) => t.replace('REPLACE_WITH_KV_NAMESPACE_ID', '0'.repeat(32)));
  if (!sample) for (const f of ['views/about.html', 'views/services.html']) set(f, (t) => t.replace(/<p class="lede">[^<]*<\/p>/, '<p class="lede">自己寫的介紹。</p>'));
  must(process.execPath, ['scripts/render-headers.mjs']);
  must(process.execPath, ['scripts/check-layers.mjs', '--update']); // the lock of this scratch copy only
  const w = 'node_modules/wrangler/';
  mkdirSync(at(`${w}bin`), { recursive: true });
  writeFileSync(at(`${w}package.json`), JSON.stringify({ version: JSON.parse(read('package.json')).devDependencies.wrangler, type: 'commonjs' }));
  writeFileSync(at(`${w}bin/wrangler.js`), WRANGLER);
  writeFileSync(at(`${w}bin/cloud.json`), JSON.stringify({ calls: [], asked: [], answeredItself: [], versions: {}, deployments: [], mode: '' }));
  const git = (...a) => must('git', a);
  git('init', '-q', '-b', 'main'); git('config', 'user.name', 't'); git('config', 'user.email', 't@localhost'); git('config', 'core.autocrlf', 'false');
  git('add', '-A'); git('commit', '-q', '-m', 'site');
  const s = {
    dir, at, read, git, set,
    /** Runs release.mjs as a person who types `answers`. `env: null` = without a terminal. */
    release: (command, { answers = 'y\ny\n', env } = {}) => {
      const r = spawnSync(process.execPath, ['scripts/release.mjs', ...command.split(' ')], { cwd: dir, encoding: 'utf8', input: answers, env: env === null ? { ...person(), NODE_OPTIONS: '' } : person(env) });
      return { code: r.status, out: r.stdout + r.stderr };
    },
    cloud: (change) => { const f = `${w}bin/cloud.json`, c = JSON.parse(read(f)); if (change) { change(c); writeFileSync(at(f), JSON.stringify(c)); } return c; },
    online: () => s.cloud().deployments.at(-1)?.versions[0].version_id,
    list: () => (existsSync(at('releases.json')) ? JSON.parse(read('releases.json')).releases.map((e) => `${e.action} ${e.version}`) : []),
    /** A committed change of one text; returns its commit. */
    write: (text, f = 'views/about.html') => { set(f, (t) => t.replace(/<p class="lede">[^<]*<\/p>/, `<p class="lede">${text}</p>`)); git('commit', '-qam', text); return git('rev-parse', 'HEAD'); },
    clean: () => assert.equal(git('status', '--porcelain', '--untracked-files=all'), ''),
    lock: () => existsSync(at('.git/brochure-release.lock')),
  };
  return s;
}
const ok = (r) => { assert.equal(r.code, 0, r.out); return r; };
const no = (r, message) => { assert.equal(r.code, 1, r.out); assert.match(r.out, message); return r; };
/** first, then second online */
function two() {
  const s = site();
  s.write('第一版'); ok(s.release('deploy'));
  s.write('第二版'); ok(s.release('deploy'));
  assert.deepEqual([s.online(), s.list()], ['v2', ['deploy v1', 'deploy v2']]);
  return s;
}

test('a release: checked, uploaded, written down with commit, version and time, and committed', () => {
  const s = site(), commit = s.write('第一版');
  process.env.CLOUDFLARE_ENV = 'other';
  try { ok(s.release('deploy')); } finally { delete process.env.CLOUDFLARE_ENV; }
  const [e] = JSON.parse(s.read('releases.json')).releases;
  assert.deepEqual([e.action, e.commit, e.version, e.at], ['deploy', commit, 'v1', s.cloud().deployments[0].created_on]);
  s.clean();
  assert.equal(s.lock(), false);
  assert.equal(s.git('diff', '--name-only', 'HEAD~1', 'HEAD'), 'releases.json');
  assert.ok(s.cloud().calls.every((c) => c.endsWith('--config wrangler.jsonc')), s.cloud().calls.join('\n'));
  ok(s.release('status'));
});

test('a rollback: the version before is online, git gets the opposite change, later work stays', () => {
  const s = two(), config = s.read('site.config.json');
  s.set('site.config.json', (t) => t.replace('"hours": ""', '"hours": "週一到週五"')); s.git('commit', '-qam', 'later work');
  ok(s.release('rollback'));
  assert.deepEqual([s.online(), s.list()], ['v1', ['deploy v1', 'deploy v2', 'rollback v1']]);
  assert.match(s.read('views/about.html'), /第一版/);
  assert.notEqual(s.read('site.config.json'), config);
  s.clean();
  assert.match(s.git('log', '-1', '--format=%s'), /^Roll back to the release of/);
  no(s.release('rollback'), /is the first release/);
  // The next release does not bring the old design back, and its rollback goes to what was online, not to what was taken back.
  s.write('第三版'); ok(s.release('deploy'));
  assert.match(s.read('views/about.html'), /第三版/);
  ok(s.release('rollback'));
  assert.equal(s.online(), 'v1');
});

test('the same files uploaded again are the same release; a release that was taken back never returns by a rollback', () => {
  const s = two();
  ok(s.release('deploy'));
  assert.equal(s.online(), 'v3');
  ok(s.release('rollback'));
  assert.equal(s.online(), 'v1');
  ok(s.release('deploy')); // the files of v1 again
  assert.equal(s.online(), 'v4');
  no(s.release('rollback'), /is the first release/);
});

test('files that are not text, new, or gone come back as they were', () => {
  const s = site(), old = Buffer.from([0, 255, 10, 13, 200]), latin = Buffer.from([0x2f, 0x2a, 0xe9, 0x2a, 0x2f, 10]);
  mkdirSync(s.at('public/assets'), { recursive: true });
  writeFileSync(s.at('public/assets/a.png'), old);
  writeFileSync(s.at('public/styles.css'), Buffer.concat([readFileSync(s.at('public/styles.css')), latin]));
  s.git('add', '-A'); s.git('commit', '-qm', 'one'); ok(s.release('deploy'));
  const css = readFileSync(s.at('public/styles.css'));
  // What the person has set up for reading differences must not get into the opposite change.
  const other = (f, code) => { writeFileSync(s.at(`.git/${f}`), code); return `"${process.execPath.replaceAll('\\', '/')}" "${s.at(`.git/${f}`).replaceAll('\\', '/')}"`; };
  s.git('config', 'diff.loud.textconv', other('textconv.cjs', "process.stdout.write(require('node:fs').readFileSync(process.argv[2], 'latin1').toUpperCase())"));
  mkdirSync(s.at('.git/info'), { recursive: true }); writeFileSync(s.at('.git/info/attributes'), '*.css diff=loud\n');
  rmSync(s.at('public/assets/a.png')); writeFileSync(s.at('public/assets/b.png'), Buffer.from([1, 0, 2]));
  writeFileSync(s.at('public/styles.css'), css.subarray(0, css.length - latin.length));
  s.git('config', 'diff.noprefix', 'true'); s.git('config', 'color.ui', 'always'); s.git('config', 'diff.external', other('external.cjs', "console.log('not a patch')"));
  s.git('add', '-A'); s.git('commit', '-qm', 'two'); ok(s.release('deploy'));
  ok(s.release('rollback'));
  assert.deepEqual([readFileSync(s.at('public/assets/a.png')), existsSync(s.at('public/assets/b.png')), readFileSync(s.at('public/styles.css'))], [old, false, css]);
});

test('older than 7 days: refused, nothing is touched', () => {
  const s = two();
  for (const [age, refused] of [[7 * DAY + 60_000, true], [7 * DAY - 60_000, false]]) {
    s.set('releases.json', (t) => { const r = JSON.parse(t); r.releases[1].at = new Date(Date.now() - age).toISOString(); return JSON.stringify(r); });
    s.git('commit', '-qam', 'time passes');
    if (refused) { no(s.release('rollback'), /went online more than 7 days ago/); assert.equal(s.online(), 'v2'); s.clean(); } else ok(s.release('rollback'));
  }
  assert.equal(s.online(), 'v1');
});

test('the same files uploaded again do not start the 7 days anew', () => {
  const s = two(), old = (n) => s.set('releases.json', (t) => { const r = JSON.parse(t); r.releases[n].at = new Date(Date.now() - 8 * DAY).toISOString(); return JSON.stringify(r); });
  old(1); s.git('commit', '-qam', 'time passes');
  ok(s.release('deploy'));
  no(s.release('rollback'), /went online more than 7 days ago: v2/);
  assert.equal(s.online(), 'v3');
  s.write('第三版'); ok(s.release('deploy')); // other files are a release of their own
  ok(s.release('rollback'));
  assert.equal(s.online(), 'v3');
});

test('nobody at a terminal, or CI: refused before anything is asked or uploaded; the reason is said', () => {
  const s = two(); s.write('第三版');
  s.cloud((c) => { c.mode = 'foreign-dns'; c.calls = []; });
  for (const command of ['deploy', 'rollback']) for (const env of [null, { CI: 'true' }, { CI: '1' }]) no(s.release(command, { env }), /needs a person at a terminal[^]*DNS record[^]*Nothing was changed/);
  assert.deepEqual([s.cloud().calls, s.online()], [[], 'v2']);
  s.clean();
  ok(s.release('status', { env: null })); // only looks
});

test('wrangler asks the person, never itself; no is no', () => {
  const s = two(); s.write('第三版');
  s.cloud((c) => { c.mode = 'foreign-dns'; c.asked = []; });
  no(s.release('deploy', { answers: 'n\n' }), /Custom Domain was skipped[^]*wrangler reported an error after that/);
  assert.deepEqual([s.cloud().asked, s.cloud().domain], [['overwrite the DNS record?'], 'v2']);
  ok(s.release('deploy', { answers: 'y\n', env: { RUN_ID: '1', BUILD_ID: '2' } })); // which wrangler takes for CI
  assert.equal(s.cloud().domain, 'v4');
  s.cloud((c) => { c.mode = 'secrets'; });
  for (const answers of ['n\n', 'y\nn\n']) no(s.release('rollback', { answers }), /did not happen, online is still v4/);
  ok(s.release('rollback', { env: { RUN_ID: '1' } }));
  assert.deepEqual([s.online(), s.cloud().answeredItself], ['v2', []]);
});

test('something is online and there is no record: refused, unless its version is named', () => {
  const s = site(); s.write('第一版');
  s.cloud((c) => { c.versions.v1 = 'by-hand'; c.deployments.push({ created_on: new Date().toISOString(), versions: [{ version_id: 'v1', percentage: 100 }] }); });
  for (const command of ['deploy', 'deploy --replace v9']) no(s.release(command), /v1 is online under the name[^]*belongs to another site[^]*git log --all -- releases\.json[^]*deploy --replace v1/);
  assert.deepEqual([s.online(), s.list()], ['v1', []]);
  ok(s.release('deploy --replace v1'));
  assert.deepEqual([s.online(), s.list()], ['v2', ['deploy v2']]);
  no(s.release('deploy --replace v2'), /only for a site that is online and has no record/);
  no(s.release('rollback'), /is the first release/);
  // The record is lost, but what is online is from this repo: it is found by its commit.
  s.git('rm', '-q', 'releases.json'); s.git('commit', '-qm', 'lost');
  ok(s.release('deploy'));
  assert.deepEqual([s.online(), s.list()], ['v2', ['deploy v2']]);
});

test('the record cannot be committed: it says what is online, and the way out it names works', () => {
  const hook = (s, on) => (on ? (mkdirSync(s.at('.git/hooks'), { recursive: true }), writeFileSync(s.at('.git/hooks/pre-commit'), '#!/bin/sh\necho no commits today >&2\nexit 1\n', { mode: 0o755 })) : rmSync(s.at('.git/hooks/pre-commit')));
  const restore = (s) => s.git('restore', '--staged', '--worktree', '.');
  const s = site(); s.write('第一版');
  hook(s, true);
  no(s.release('deploy'), /v1 IS ONLINE, only its record is not committed\.[^]*no commits today[^]*\n {2}git restore --staged --worktree \.\nand run this command again/);
  hook(s, false); restore(s); s.clean();
  ok(s.release('deploy'));
  assert.deepEqual([s.online(), s.list()], ['v1', ['deploy v1']]);
  // A rollback that also adds, changes and removes files.
  mkdirSync(s.at('public/assets'), { recursive: true });
  writeFileSync(s.at('public/assets/a.svg'), '<svg></svg>'); s.git('add', '-A'); s.write('第二版'); ok(s.release('deploy'));
  rmSync(s.at('public/assets/a.svg')); writeFileSync(s.at('public/assets/b.svg'), '<svg></svg>'); s.git('add', '-A'); s.write('第三版'); ok(s.release('deploy'));
  hook(s, true);
  no(s.release('rollback'), /v2 IS ONLINE, only its record/);
  hook(s, false); restore(s); s.clean();
  ok(s.release('rollback'));
  assert.deepEqual([s.online(), s.list().at(-1), existsSync(s.at('public/assets/a.svg')), existsSync(s.at('public/assets/b.svg'))], ['v2', 'rollback v2', true, false]);
});

test('cut off between writing the first record and git add: the hint is to delete the file', () => {
  const s = site(); s.write('第一版'); ok(s.release('deploy'));
  s.git('reset', '-q', '--mixed', 'HEAD~1'); // as if the run had ended there
  assert.match(no(s.release('deploy'), /\?\? releases\.json[^]*start again:\n {2}delete the file releases\.json\n$/).out, /not committed/);
  rmSync(s.at('releases.json'));
  ok(s.release('deploy'));
  assert.deepEqual([s.online(), s.list()], ['v1', ['deploy v1']]);
});

test('sample content, open changes, another branch or no wrangler: nothing is uploaded', () => {
  const sample = site({ sample: true });
  no(sample.release('deploy'), /still holds the text of the preset[^]*nothing was uploaded/);
  assert.deepEqual(sample.cloud().calls, []);
  const s = site();
  writeFileSync(s.at('note.txt'), 'x');
  no(s.release('deploy'), /not committed:\n\?\? note\.txt/);
  no(s.release('rollback'), /not committed/);
  rmSync(s.at('note.txt'));
  s.git('switch', '-qc', 'theme/x');
  no(s.release('deploy'), /only the branch main/);
  s.git('switch', '-q', 'main');
  no(s.release('rollback'), /nothing is online/);
  s.set('node_modules/wrangler/package.json', (t) => t.replace(/"version":"[^"]*"/, '"version":"9.9.9"'));
  no(s.release('deploy'), /is not installed here \(but 9\.9\.9\): npm ci/);
  assert.ok(!s.cloud().calls.some((c) => /^(?:deploy|rollback) /.test(c)));
  for (const a of [[], ['deploy', '--force'], ['deploy', '--replace'], ['rollback', '--replace', 'v1'], ['constructor']]) assert.equal(spawnSync(process.execPath, ['scripts/release.mjs', ...a], { cwd: s.dir }).status, 2);
});

test('wrangler fails: what is said is what Cloudflare says, and the record follows it', () => {
  const s = two(), mode = (m) => s.cloud((c) => { c.mode = m; });
  s.write('第三版');
  mode('upload-fails'); no(s.release('deploy'), /Nothing new is online\./);
  mode('says-yes-does-nothing'); no(s.release('deploy'), /although wrangler reported success/);
  mode('logged-out'); no(s.release('deploy'), /did not say which version is online:\nYou must be logged in/);
  mode('rollback-fails'); no(s.release('rollback'), /KV namespace not found[^]*online is still v2/);
  assert.deepEqual([s.online(), s.list()], ['v2', ['deploy v1', 'deploy v2']]);
  s.clean();
  mode('domain-fails'); no(s.release('deploy'), /online: v3 [^]*wrangler reported an error after that/);
  assert.deepEqual(s.list(), ['deploy v1', 'deploy v2', 'deploy v3']);
  mode(''); ok(s.release('rollback'));
  assert.equal(s.online(), 'v2');
  s.cloud((c) => { c.deployments = []; });
  no(s.release('deploy'), /Another account, or another name\?/);
});

test('cut off after the upload: the lock says so, and the next run completes the record', () => {
  const s = two(), commit = s.write('第三版');
  s.cloud((c) => { c.mode = 'cut-off'; });
  assert.notEqual(s.release('deploy').code, 0);
  s.cloud((c) => { c.mode = ''; });
  assert.deepEqual([s.online(), s.list().length, s.lock()], ['v3', 2, true]);
  assert.match(ok(s.release('status')).out, /These differ/);
  no(s.release('deploy'), /another release is at work here \(process \d+\)[^]*delete .*brochure-release\.lock/);
  rmSync(s.at('.git/brochure-release.lock'));
  assert.match(ok(s.release('deploy')).out, /had been cut off after its upload\. Its record is complete now[^]*as far as the domain is not known\. Open https:\/\/www\.brochure-site\.dev and see[^]*npm run deploy/);
  assert.equal(s.cloud().domain, 'v2', 'the run was cut off before the domain');
  assert.deepEqual([s.online(), s.list(), JSON.parse(s.read('releases.json')).releases[2].commit], ['v3', ['deploy v1', 'deploy v2', 'deploy v3'], commit]);
  ok(s.release('deploy')); // what the message says: again, and this time with the domain
  assert.deepEqual([s.online(), s.cloud().domain], ['v4', 'v4']);
  ok(s.release('rollback'));
  assert.equal(s.online(), 'v2');
  // Cut off, and then straight to a rollback: the same is said.
  s.write('第四版');
  s.cloud((c) => { c.mode = 'cut-off'; }); s.release('deploy'); s.cloud((c) => { c.mode = ''; });
  rmSync(s.at('.git/brochure-release.lock'));
  assert.match(ok(s.release('rollback')).out, /as far as the domain is not known/);
});

test('cut off in a rollback: the next run gives git the opposite change, and goes back only once', () => {
  for (const command of ['rollback', 'deploy']) {
    const s = two();
    s.cloud((c) => { c.mode = 'cut-off'; });
    s.release('rollback');
    s.cloud((c) => { c.mode = ''; });
    rmSync(s.at('.git/brochure-release.lock'));
    assert.match(s.read('views/about.html'), /第二版/);
    ok(s.release(command));
    assert.deepEqual([s.online(), s.list()], ['v1', ['deploy v1', 'deploy v2', 'rollback v1']], command);
    assert.match(s.read('views/about.html'), /第一版/);
    s.clean();
  }
});

test('the opposite change does not fit: the site is back all the same, and nothing can be deployed before git is right', () => {
  const s = two();
  s.write('第二版，又改了');
  no(s.release('rollback'), /online again: v1[^]*Undo them by hand/);
  assert.equal(s.online(), 'v1');
  s.clean();
  no(s.release('deploy'), /git still has the files of a release that was taken back/);
  s.write('第一版');
  s.set('releases.json', (t) => t.replace('"reverted": false', '"reverted": true')); s.git('commit', '-qam', 'by hand');
  ok(s.release('deploy'));
});

test('a version that this script did not upload: no guess about what was before it', () => {
  const s = two();
  s.cloud((c) => { c.mode = 'someone-else'; });
  s.write('第三版');
  no(s.release('deploy'), /it is not this upload/);
  s.cloud((c) => { c.mode = ''; });
  no(s.release('rollback'), /did not put it there/);
  assert.equal(s.online(), 'v3');
  assert.match(ok(s.release('deploy')).out, /WARN {2}v3 is online/);
  assert.deepEqual(s.list(), ['deploy v1', 'deploy v2', 'deploy v4']);
});

test('two at once: the second is refused and changes nothing', async () => {
  const s = two();
  s.write('第三版');
  s.cloud((c) => { c.mode = 'slow'; });
  const first = spawn(process.execPath, ['scripts/release.mjs', 'deploy'], { cwd: s.dir, stdio: 'pipe', env: person() });
  for (const o of [first.stdout, first.stderr]) o.resume();
  const ended = new Promise((r) => { first.on('exit', r); });
  for (let i = 0; i < 100 && !s.lock(); i++) await new Promise((r) => { setTimeout(r, 50); });
  no(s.release('deploy'), /another release is at work here/);
  no(s.release('rollback'), /another release is at work here/);
  assert.equal(await ended, 0);
  assert.deepEqual([s.list(), s.lock()], [['deploy v1', 'deploy v2', 'deploy v3'], false]);
});
