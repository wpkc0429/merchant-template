#!/usr/bin/env node
/* Puts this site online and takes a release back. Run by a person: it changes the public site. No dependencies.

     node scripts/release.mjs deploy      checks the site, uploads it, writes the release into releases.json and commits that
     node scripts/release.mjs rollback    the version before goes online again (within 7 days), and git gets the opposite change
     node scripts/release.mjs status      what is online, and what releases.json says; changes nothing
     node scripts/release.mjs deploy --replace <version id>    only when there is no record and something is online that is not from this repo:
                                          the id of that version says that it is really this site and may go

   deploy and rollback want a person at a terminal. Without one wrangler answers its own questions, and with yes: it takes a DNS record or a
   domain away from what uses it now, and goes back in spite of changed secrets.

   Texts and pictures from the platform are not part of a release: they stay as they are in both directions.
   Which version is online is always asked of Cloudflare, never taken from releases.json or from what wrangler prints. Every upload has its
   commit as its tag, so a run that was cut off is completed by the next one, whichever of its steps was the last.
   Only one run at a time in this repo. Two people with two copies of it are not seen by each other: one person releases.
   It pushes nothing. Exit: 0 done, 1 refused or failed (the text says what is online), 2 usage. */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import tty from 'node:tty';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FILE = 'releases.json', BRANCH = 'main', DAYS = 7, REST = ['--', '.', `:(exclude)${FILE}`];
const WRANGLER = path.join(ROOT, 'node_modules', 'wrangler');

class Stop extends Error {}
const stop = (m) => { throw new Stop(m); };
const say = (m) => console.log(m);
const read = (f) => readFileSync(path.join(ROOT, f), 'utf8');
const day = (at) => at.slice(0, 16).replace('T', ' ');
const name = (e) => `${e.version} (commit ${e.commit.slice(0, 12)}, ${day(e.at)} UTC)`;

/* ---- git ---- */
const git = (args, more) => spawnSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 2 ** 30, ...more });
function must(...args) {
  const r = git(args);
  if (r.status !== 0) stop(`git ${args[0]} failed: ${`${r.stderr}${r.stdout}`.trim()}`);
  return r.stdout.trim();
}
/** Writes the record of what is online already. */
function commit(list, message) {
  writeFileSync(path.join(ROOT, FILE), `${JSON.stringify({ releases: list }, null, 2)}\n`);
  try { must('add', '--', FILE); must('commit', '-q', '-m', message); } catch (e) {
    stop(`${list.at(-1).version} IS ONLINE, only its record is not committed. ${e.message}\nSolve that, then:\n${undo()}\nand run this command again: it completes the record and does not upload a second time.`);
  }
}
/** What takes back the files of a run that did not reach its commit. */
function undo() {
  const has = git(['cat-file', '-e', 'HEAD:' + FILE]).status === 0, staged = git(['diff', '--cached', '--quiet']).status !== 0;
  return [...(has || staged ? ['  git restore --staged --worktree .'] : []), ...(!has && existsSync(path.join(ROOT, FILE)) && !git(['ls-files', '--', FILE]).stdout ? [`  delete the file ${FILE}`] : [])].join('\n');
}
const sameFiles = (a, b) => git(['diff', '--quiet', a, b, ...REST]).status === 0;

/* ---- Cloudflare ---- */
/** Runs the wrangler of this repo, never another one. `show`: it changes something, so the person sees it and answers its questions. */
function wrangler(args, show = false) {
  const env = { ...process.env };
  for (const k of ['CLOUDFLARE_ENV', 'WRANGLER_CI_OVERRIDE_NAME']) delete env[k]; // both would name another Worker
  if (show) env.CI = 'false'; // or a variable such as RUN_ID makes it answer its own questions, terminal or not
  else env.FORCE_COLOR = '0'; // its answer is read
  const out = show ? 'inherit' : 'pipe';
  return spawnSync(process.execPath, [path.join(WRANGLER, 'bin', 'wrangler.js'), ...args, '--config', 'wrangler.jsonc'], { cwd: ROOT, env, encoding: 'utf8', stdio: [show ? 'inherit' : 'ignore', out, out] });
}
function ask(what, ...args) {
  const r = wrangler([...args, '--json']);
  if (r.status === 0) try { return JSON.parse(r.stdout.slice(r.stdout.indexOf('{'))); } catch { /* below */ }
  if (/\[code: (?:10007|10090)\]|has no deployments/.test(r.stdout + r.stderr)) return null; // no such Worker, or nothing online yet
  return stop(`Cloudflare did not say ${what}:\n${`${r.stderr}${r.stdout}`.trim()}`);
}
/** { version, at } of what every visitor gets now, or null when nothing was ever online. */
function online() {
  const d = ask('which version is online', 'deployments', 'status');
  if (d === null) return null;
  if (d.versions?.length !== 1 || typeof d.versions[0].version_id !== 'string' || Number.isNaN(Date.parse(d.created_on))) stop('Cloudflare serves more than one version at once, or answered in an unknown way. See: npx wrangler deployments status');
  return { version: d.versions[0].version_id, at: d.created_on };
}
/** The commit that a version was made from, by the tag this script gave it; '' when it was put online in another way. */
function commitOf(version) {
  const tag = ask('what this version is', 'versions', 'view', version)?.annotations?.['workers/tag'];
  const r = /^[0-9a-f]{12}$/.test(tag ?? '') && git(['rev-parse', '--verify', '-q', `${tag}^{commit}`]);
  return r && r.status === 0 ? r.stdout.trim() : '';
}

/* ---- releases.json: { releases: [{ action, commit, version, at, reverted? }] }, the newest last ---- */
function records() {
  if (!existsSync(path.join(ROOT, FILE))) return [];
  let list;
  try { list = JSON.parse(read(FILE)).releases; } catch { /* below */ }
  const ok = (e) => ['deploy', 'rollback'].includes(e?.action) && /^[0-9a-f]{40}$/.test(e.commit) && typeof e.version === 'string' && !Number.isNaN(Date.parse(e.at));
  return Array.isArray(list) && list.every(ok) ? list : stop(`${FILE} cannot be read: restore it from git`);
}

/** The second half of a rollback: `to` is online again, now git gets the opposite of what `from` had brought. */
function finishRollback(list, from, to, at) {
  // As bytes, and with nothing that the settings of the person could change.
  const patch = git(['diff', '--binary', '--full-index', '--no-ext-diff', '--no-textconv', '--no-renames', '--no-color', '--src-prefix=a/', '--dst-prefix=b/', to.commit, from.commit, ...REST], { encoding: 'buffer' });
  const reverted = patch.status === 0 && (!patch.stdout.length || git(['apply', '-R', '--index', '--whitespace=nowarn', '-'], { input: patch.stdout }).status === 0);
  commit([...list, { action: 'rollback', commit: to.commit, version: to.version, at, reverted }], `Roll back to the release of ${day(to.at)} UTC\n\nOnline again: ${to.version}, commit ${to.commit}\nTaken back: ${from.version}, commit ${from.commit}`);
  say(`online again: ${name(to)}`);
  if (!reverted) stop(`The site is rolled back, but git still has the files of the release that was taken back: later commits changed the same lines. Undo them by hand
(git diff ${to.commit.slice(0, 12)} ${from.commit.slice(0, 12)} shows them), then set "reverted" of the last entry in ${FILE} to true and commit. Until then nothing can be deployed.`);
  say(`git has the opposite change in one commit; push it. What was taken back is still in the history: ${from.commit.slice(0, 12)}`);
}

/** Brings releases.json up to what is online. Returns { list, on, done }: `done` says which step of a run that was cut off was completed here. */
function catchUp(list) {
  const on = online(), last = list.at(-1);
  if (!on && last) stop(`Cloudflare has nothing online under the name in wrangler.jsonc, but ${FILE} says ${name(last)}. Another account, or another name?`);
  if (!on || on.version === last?.version) return { list, on };
  const known = list.findLast((e) => e.version === on.version);
  if (known) {
    finishRollback(list, last, known, on.at);
    return { list: records(), on, done: 'rollback' };
  }
  const made = commitOf(on.version);
  if (!made) return { list, on, unknown: true };
  const next = [...list, { action: 'deploy', commit: made, version: on.version, at: on.at }];
  commit(next, `Release ${on.version}\n\nCommit ${made}`);
  return { list: next, on, done: 'deploy' };
}

/* ---- the commands ---- */
function ready() {
  if (!tty.isatty(0) || !tty.isatty(1) || !['', 'false'].includes(process.env.CI ?? '')) stop(`This needs a person at a terminal (and no CI). Without one wrangler answers its own questions with yes, for example whether to
overwrite a DNS record or to take the domain of another Worker; the old value is gone then. Nothing was changed.
On Windows use PowerShell: the window of Git Bash is often no terminal for wrangler.`);
  const { devDependencies } = JSON.parse(read('package.json'));
  let have = '';
  try { have = JSON.parse(readFileSync(path.join(WRANGLER, 'package.json'), 'utf8')).version; } catch { /* below */ }
  if (have !== devDependencies.wrangler) stop(`wrangler ${devDependencies.wrangler} is not installed here${have && ` (but ${have})`}: npm ci --ignore-scripts`);
  if (must('rev-parse', '--abbrev-ref', 'HEAD') !== BRANCH) stop(`only the branch ${BRANCH} goes online: merge your work into it first`);
  must('var', 'GIT_COMMITTER_IDENT'); // or the record could not be committed afterwards
  const dirty = must('status', '--porcelain', '--untracked-files=all');
  if (dirty) stop(`there are changes that are not committed:\n${dirty}\nIf they come from a run of this script that was cut off, take them back and start again:\n${undo() || '  (these do not come from this script)'}`);
  const list = records();
  if (list.at(-1)?.reverted === false) stop(`git still has the files of a release that was taken back. Undo them by hand, set "reverted" of the last entry in ${FILE} to true and commit`);
  return list;
}

const DOMAIN = () => `Whether that run also got as far as the domain is not known. Open ${JSON.parse(read('site.config.json')).siteUrl} and see. If the site is not there: npm run deploy, which uploads the same files again and sets the domain.`;

function deploy(replace) {
  const before = ready();
  if (spawnSync(process.execPath, ['scripts/check-live.mjs', '--api'], { cwd: ROOT, stdio: 'inherit' }).status !== 0) stop('nothing was uploaded');
  const { list, on, unknown, done } = catchUp(before);
  if (done === 'rollback') return say('A rollback had been cut off and is complete now. Nothing was uploaded: look at the files, then deploy again.');
  const head = must('rev-parse', 'HEAD'), tag = head.slice(0, 12);
  if (done === 'deploy' && sameFiles(list.at(-1).commit, head)) return say(`A run had been cut off after its upload. Its record is complete now, online: ${name(list.at(-1))}\n${DOMAIN()}`);
  if (replace && !(unknown && !list.length)) stop('--replace is only for a site that is online and has no record. Leave it out');
  if (unknown && !list.length && replace !== on.version) stop(`${on.version} is online under the name in wrangler.jsonc, but there is no ${FILE}, and that version is not from this repo.
Probably the name belongs to another site: an upload would replace it, and no rollback leads back. Look at "name" in wrangler.jsonc and at npx wrangler deployments list.
If ${FILE} got lost, take it out of git again: git log --all -- ${FILE}
If this is really your site and what is online may go: node scripts/release.mjs deploy --replace ${on.version}`);
  if (unknown) say(`WARN  ${on.version} is online, but this script did not put it there. A rollback will not lead back to it`);
  const ran = wrangler(['deploy', '--tag', tag, '--message', `release.mjs ${head}`], true);
  const now = online();
  if (!now || now.version === on?.version) stop(`Nothing new is online${ran.status === 0 ? ', although wrangler reported success. In a minute, start again: that completes the record, or uploads again' : ''}.`);
  if (commitOf(now.version) !== head) stop(`${now.version} is online, and it is not this upload: somebody else released at the same time. See: node scripts/release.mjs status`);
  const entry = { action: 'deploy', commit: head, version: now.version, at: now.at };
  commit([...list, entry], `Release ${now.version}\n\nCommit ${head}`);
  say(`online: ${name(entry)}\nwritten into ${FILE} and committed; push it. To take it back within ${DAYS} days: npm run rollback`);
  if (ran.status !== 0) stop('But wrangler reported an error after that, for example with the domain. See its message above; when it is solved, deploy again.');
}

function rollback() {
  const { list, on, unknown, done } = catchUp(ready());
  if (done === 'rollback') return;
  if (!on) stop('nothing is online');
  if (unknown) stop(`${on.version} is online, and this script did not put it there, so it does not know what was there before. See: npx wrangler deployments list`);
  if (done === 'deploy') say(`An upload had been cut off; it is in the record now. ${DOMAIN()}`);
  const deployOf = (version, end) => list.slice(0, end).findLastIndex((e) => e.action === 'deploy' && e.version === version);
  let i = deployOf(on.version);
  const from = list[i];
  // What was online before that upload: the entry before it, also when that is a rollback. The same files uploaded again are the same
  // release, so then it is what was online before their first upload; never a release that was itself taken back.
  while (i > 0 && sameFiles(list[i - 1].commit, from.commit)) i = deployOf(list[i - 1].version, i);
  const first = list[i], to = list[i - 1];
  if (!(Date.now() - Date.parse(first.at) <= DAYS * 86_400_000)) stop(`What is online now went online more than ${DAYS} days ago: ${name(first)}. Undo the change in git instead and deploy that as a new release`);
  if (!to) stop(`${name(from)} is the first release: there is nothing before it`);
  wrangler(['rollback', to.version, '--message', `release.mjs from ${from.version}`], true);
  const now = online();
  if (now?.version !== to.version) stop(`The rollback did not happen, online is still ${now?.version ?? 'nothing'}. See the message of wrangler above`);
  finishRollback(list, from, to, now.at);
}

function status() {
  const list = records(), on = online(), last = list.at(-1);
  say(`online:        ${on ? `${on.version} since ${day(on.at)} UTC` : 'nothing'}`);
  say(`${FILE}: ${last ? `${last.action} ${name(last)}` : 'no release yet'}`);
  if (on?.version !== last?.version) say('These differ: a run was cut off, or something was put online in another way. The next deploy or rollback completes what it can.');
}

/** Runs fn unless another run is at work in this repo, in any of its work trees. */
function alone(fn) {
  const file = path.resolve(ROOT, must('rev-parse', '--git-common-dir'), 'brochure-release.lock');
  try { writeFileSync(file, `${process.pid}\n`, { flag: 'wx' }); } catch (e) {
    if (e.code !== 'EEXIST') throw e;
    stop(`another release is at work here (process ${readFileSync(file, 'utf8').trim() || 'unknown'}). If that process is gone, the run was cut off: delete ${file} and start again`);
  }
  process.on('SIGINT', () => {}); // Ctrl+C ends wrangler; this script still has to see and to write down what is online
  try { fn(); } finally { rmSync(file, { force: true }); }
}

const [command, ...more] = process.argv.slice(2), commands = { deploy, rollback, status };
const replace = command === 'deploy' && more[0] === '--replace' && more.length === 2 && more[1];
if ((more.length && !replace) || !Object.hasOwn(commands, command ?? '')) { console.error('usage: node scripts/release.mjs deploy [--replace <version id>] | rollback | status'); process.exit(2); }
try { if (command === 'status') status(); else alone(() => commands[command](replace)); } catch (e) {
  if (!(e instanceof Stop)) throw e;
  console.error(e.message);
  process.exitCode = 1;
}
