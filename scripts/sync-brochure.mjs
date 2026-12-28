/* Core update of a BROCHURE site, the counterpart of what sync-core.mjs does for a shop. Template-only: such a site has no copy of it.
   No dependencies (Node 18+). Run by a person, from the template checkout at the annotated tag that the update comes from:

     node <template>/scripts/sync-core.mjs --site <the site's repo> [--dry-run] [--yes] [--ack-design-actions] [--allow-untagged]

   1. Refuses unless the target is a brochure site with a clean work tree and an older version, and this checkout is at its tag.
   2. Refuses when the site changed anything in the locked core: with the site's own guards, and file by file against the version it has now
      (the commit in .template-version, else the tag of its version). It writes over a file or removes it only when it is byte for byte what
      that version put there; anything else is somebody's work, and is named. Without that version nothing tells the two apart: refused.
   3. Replaces the locked core as a whole, with the template's hash manifests as they are. Nothing is merged and nothing is re-locked here.
   4. Writes the new lists of paths into template.json and renders public/_headers again. content.schema.json is added when the site has none.
      Everything else of the site stays: views, styles, pictures, texts, site.config.json, wrangler.jsonc, setup/, the theme record, releases.
   5. Runs the site's guards. If one fails, every file is as it was before.
   A line "Brochure design-layer action: ..." in docs/CORE-CHANGELOG.md stops it until --ack-design-actions is given.
   Exit like sync-core.mjs: 0 ok, 1 failed (and rolled back), 2 refused, 3 a design-layer action needs acknowledgement. */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Refuse, confirm, designActions, parseChangelog, runGuard } from './sync-core.mjs';
import { brochureFiles } from './new-merchant.mjs';
import { cmpSemver, inPaths, isSafeListedPath, isSymlink, listFiles, normBytes, pathsOverlap, readJson, sourceInfo, trackedFiles, withHistory } from './lib/template.mjs';

const PRESET = 'presets/brochure', SCHEMA = 'content.schema.json';
const guardsOf = (root) => [
  [root, ['scripts/check-layers.mjs', '--check']], [path.join(root, 'admin'), ['scripts/check-design.mjs']],
  [root, ['scripts/check-design-md.mjs']], [root, ['scripts/check-uiux.mjs']],
].map(([cwd, args]) => runGuard(cwd, args, args.join(' ')));
const failed = (guards) => guards.filter((g) => !g.ok).map((g) => `${g.label}:\n${g.out}`).join('\n\n');

/** What the template version of the site put into it: path in the site -> git's hash of the content. Null when that version is not here. */
function filesBefore(templateRoot, site, version) {
  const last = readFileSync(path.join(site, '.template-version'), 'utf8').split('\n').find((l) => /^# \d{4}-/.test(l)) ?? '';
  const git = (...a) => execFileSync('git', a, { cwd: templateRoot, encoding: 'utf8', maxBuffer: 2 ** 26, stdio: ['ignore', 'pipe', 'ignore'] });
  for (const ref of [/commit ([0-9a-f]{12})/.exec(last)?.[1], `refs/tags/v${version}`]) if (ref) try {
    const blobs = new Map(git('ls-tree', '-r', '-z', ref).split('\0').filter(Boolean).map((l) => { const [head, f] = l.split('\t'); return [f, head.split(' ')[2]]; }));
    const [tpl, own] = ['', `${PRESET}/`].map((d) => JSON.parse(git('show', `${ref}:${d}template.json`)));
    return new Map(brochureFiles([...blobs.keys()], tpl, own).map(([from, to]) => [to, blobs.get(from)]));
  } catch { /* the next one */ }
  return null;
}
const hashOf = (file, rel) => { if (!existsSync(file)) return ''; const b = normBytes(file, rel); return createHash('sha1').update(`blob ${b.length}\0`).update(b).digest('hex'); };

export async function main({ templateRoot, site: target, dry, yes, ack, allowUntagged }) {
  if (!target || target.startsWith('--')) throw new Refuse('--site needs the folder of the site');
  const site = path.resolve(target), at = (f) => path.join(site, f), from = (f) => path.join(templateRoot, f);
  const tpl = readJson(from('template.json')), own = readJson(from(`${PRESET}/template.json`));
  if (tpl.isTemplate !== true) throw new Refuse('this is not the template checkout');

  /* ---- 1. is it a site that can be updated from here? ---- */
  if (!existsSync(at('template.json'))) throw new Refuse(`${site} has no template.json: it is not a site made by new-merchant.mjs`);
  const mine = readJson(at('template.json'));
  if (mine.preset !== 'brochure' || mine.isTemplate !== false) throw new Refuse(`${site} is not a brochure site. A shop is updated from inside its own repo: node scripts/sync-core.mjs --from ${templateRoot}`);
  if (mine.name !== own.name && !(own.formerNames ?? tpl.formerNames ?? []).includes(mine.name)) throw new Refuse(`the site follows the template "${mine.name}", this one is "${own.name}"`);
  if (cmpSemver(tpl.version, mine.version) <= 0) throw new Refuse(`the template version ${tpl.version} is not newer than the site's ${mine.version}: nothing to update`);
  const st = spawnSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: site, encoding: 'utf8' });
  if (st.status !== 0) throw new Refuse(`${site} is not a git work tree`);
  if (st.stdout.trim()) throw new Refuse(`the site has changes that are not committed:\n${st.stdout.trimEnd()}`);

  const src = sourceInfo(templateRoot, tpl.version), commit = String(src.commit ?? 'none').slice(0, 12);
  if (!src.tagged && !allowUntagged) throw new Refuse(`this template checkout is not at a release tag: ${src.reason}.\n  Check out the tag first: git -C ${templateRoot} checkout v${tpl.version}`);
  if (!src.tagged) console.log(`!!!!!!!! --allow-untagged: updating from an UNTAGGED template checkout (${src.reason}) !!!!!!!!`);
  const source = src.tagged ? `tag v${tpl.version} (commit ${commit})` : `UNTAGGED checkout via --allow-untagged (${src.reason}; commit ${commit}${src.dirty ? ', dirty' : ''})`;

  const design = [mine, own].flatMap((t) => [...Object.values(t.sites).flatMap((s) => s.designPaths), ...(t.sharedDesignPaths ?? [])]);
  const owned = [...new Set([...mine.merchantOwnedPaths, ...own.merchantOwnedPaths])];
  for (const p of [...own.lockedPaths, ...own.merchantOwnedPaths]) if (!isSafeListedPath(p)) throw new Refuse(`the template lists an unsafe path: ${JSON.stringify(p)}`);
  for (const p of own.lockedPaths) for (const d of [...design, '.git/', 'template.json', '.template-version']) if (pathsOverlap(p, d)) throw new Refuse(`the template's locked path "${p}" overlaps "${d}", which an update never touches`);

  /* ---- 2. are both cores what they should be? ---- */
  const theirs = failed([runGuard(from(PRESET), ['scripts/check-layers.mjs', '--check'], 'preset check-layers --check'), runGuard(from('admin'), ['scripts/check-design.mjs'], 'admin check-design')]);
  if (theirs) throw new Refuse(`the template checkout does not pass its own guards:\n${theirs}`);
  const locked = (f) => inPaths(f, mine.lockedPaths) && !inPaths(f, owned);
  const was = filesBefore(templateRoot, site, mine.version);
  if (!was) throw new Refuse(`template v${mine.version}, which this site has now, is not in this checkout, so nothing tells its files from what you wrote yourself, and an update would write over both. Nothing was changed.
  Get it: git -C ${templateRoot} fetch --tags`);
  const asItWas = (f) => was.has(f) && hashOf(at(f), f) === was.get(f);
  const extra = trackedFiles(site).filter((f) => locked(f) && !was.has(f) && !inPaths(f, ['.claude/', '.github/', ...(mine.keepExtraPaths ?? [])]));
  const changed = [...[...was.keys()].filter((f) => locked(f) && !asItWas(f)), ...extra].sort();
  if (changed.length) throw new Refuse(`the site changed the locked core, and an update would throw that away. Nothing was changed. Take these back to what template v${mine.version} has, or bring the change into the template first:\n  ${changed.join('\n  ')}`);
  const before = failed(guardsOf(site));
  if (before) throw new Refuse(`the site does not pass its own guards. Repair that first, nothing was changed:\n${before}`);

  /* ---- 3. what would change ---- */
  const files = brochureFiles(listFiles(templateRoot), tpl, own), core = files.filter(([, to]) => inPaths(to, own.lockedPaths) && !inPaths(to, owned));
  for (const [f] of core) if (isSymlink(from(f))) throw new Refuse(`the template has a symbolic link in its core: ${f}`);
  const incoming = new Set(core.map(([, to]) => to));
  const add = core.filter(([, to]) => !existsSync(at(to)));
  if (!existsSync(at(SCHEMA))) add.push(...files.filter(([, to]) => to === SCHEMA));
  const change = core.filter(([f, to]) => existsSync(at(to)) && !normBytes(from(f), to).equals(normBytes(at(to), to)));
  const remove = trackedFiles(site).filter((f) => (locked(f) || inPaths(f, own.lockedPaths)) && !inPaths(f, owned) && !incoming.has(f) && !inPaths(f, own.keepExtraPaths ?? []));
  // The new version may bring a file, or lock a folder, where the site has something of its own.
  const theirsNow = [...change.map(([, to]) => to), ...remove].filter((f) => !asItWas(f)).sort();
  if (theirsNow.length) throw new Refuse(`template v${tpl.version} brings files where the site has its own, or takes over the folder they are in. Nothing was changed. Move or remove yours, commit, and run it again:\n  ${theirsNow.join('\n  ')}`);
  const text = (f) => (existsSync(f) ? readFileSync(f, 'utf8') : '');
  const api = (f) => JSON.parse(text(f) || '{}');
  const actions = [
    ...parseChangelog(text(from('docs/CORE-CHANGELOG.md'))).filter((s) => cmpSemver(s.version, mine.version) > 0 && cmpSemver(s.version, tpl.version) <= 0)
      .flatMap((s) => [...s.body.matchAll(/^[-*\s]*Brochure design-layer action:\**\s*(?!none\b)(.+)$/gim)].map((m) => `v${s.version}: ${m[1].trim()}`)),
    ...designActions({ fromVersion: mine.version, toVersion: tpl.version, changelogText: '', apiPairs: [{ label: 'admin ctx', before: api(at('admin/lib/public-api.json')), after: api(from('admin/lib/public-api.json')) }] }),
  ];

  console.log(`core update of a brochure site: ${mine.version} -> ${tpl.version}   (${site})\nsource: ${source}`);
  for (const [title, sign, list] of [['added', '+', add.map(([, to]) => to)], ['changed', '~', change.map(([, to]) => to)], ['removed', '-', remove]]) if (list.length) console.log(`\n${title} (${list.length}):\n${list.map((f) => `  ${sign} ${f}`).join('\n')}`);
  console.log(`\nwritten again: template.json (lists and version), .template-version, public/_headers\nnever touched: ${[...new Set([...design, ...owned])].filter((f) => f !== 'public/_headers').join(', ')}`);
  if (actions.length) console.log(`\n!! DESIGN-LAYER ACTION NEEDED, in a branch of its own after this update !!\n${actions.map((a) => `  * ${a}`).join('\n')}`);
  if (dry) { console.log('\n[dry-run] nothing changed'); return actions.length ? 3 : 0; }
  if (actions.length && !ack) { console.error('\nrefused: run it again with --ack-design-actions as well. Nothing was changed.'); return 3; }
  if (!yes && !(await confirm('\napply this update? [y/N] '))) { console.log('aborted, nothing changed'); return 2; }

  /* ---- 4. apply, and take all of it back when a guard fails ---- */
  const kept = new Map([...add.map(([, to]) => to), ...change.map(([, to]) => to), ...remove, 'template.json', '.template-version', 'public/_headers'].map((f) => [f, existsSync(at(f)) ? readFileSync(at(f)) : null]));
  try {
    for (const [f, to] of [...add, ...change]) { mkdirSync(path.dirname(at(to)), { recursive: true }); writeFileSync(at(to), readFileSync(from(f))); }
    for (const f of remove) rmSync(at(f), { force: true });
    const { description, templateOnlyPaths, isTemplate, version, ...lists } = own;
    writeFileSync(at('template.json'), `${JSON.stringify({ ...mine, ...lists, version: tpl.version, presetVersion: own.version }, null, 2)}\n`);
    writeFileSync(at('.template-version'), withHistory(text(at('.template-version')), tpl.version, `${new Date().toISOString().slice(0, 10)} sync ${mine.version} -> ${tpl.version} from ${source}; preset brochure ${own.version}`));
    const bad = failed([runGuard(site, ['scripts/render-headers.mjs'], 'scripts/render-headers.mjs')]) || failed(guardsOf(site));
    if (bad) throw new Error(bad);
  } catch (e) {
    for (const [f, was] of kept) if (was === null) rmSync(at(f), { force: true }); else { mkdirSync(path.dirname(at(f)), { recursive: true }); writeFileSync(at(f), was); }
    console.error(`\nUPDATE FAILED, every file is as it was:\n${e.message}`);
    return 1;
  }
  console.log(`\ndone: the core is at v${tpl.version} and the site's guards pass. Look at git diff, commit it on a branch, and see the pages with npm run dev before you merge and deploy.`);
  if (kept.has('package-lock.json')) console.log('The tools changed: npm ci --ignore-scripts');
  return 0;
}
