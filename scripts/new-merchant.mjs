#!/usr/bin/env node
/* ============================================================
   new-merchant.mjs: creates a merchant repo from this template. No dependencies (Node 18+).

     node scripts/new-merchant.mjs <target-dir> --name "<Shop name>" --slug <slug>
          [--api-base <url>] [--publishable-key <pk_...>] [--site-url <storefront origin>]
          [--image-origin <product image origin>] [--admin-origin <admin origin>] [--no-git] [--preset brochure]

   RUN BY A HUMAN. It writes the merchant's real config.js values and re-locks the hash manifests, which are
   steps that AI design sessions must never do. It never pushes anything and creates no GitHub repo.

   What it does
     * refuses to touch a non-empty target directory (an existing EMPTY directory is fine)
     * copies the template files (no .git, no tags, no node_modules, no template-only files: see
       template.json "templateOnlyPaths")
     * sets the brand name in the storefront metadata (index.html title / og tags), the storefront copy
       (content.js brand + store name), the admin copy (admin/design/copy.js app.name, shop fallback) and
       wrangler.jsonc (worker name = slug)
     * writes apiBase / publishableKey into public/config.js when given, otherwise leaves the clearly marked
       REPLACE_WITH_* placeholders (check-layers then warns until a human fills them in)
     * (D20) writes merchant.headers.json (the shop's own API origin from --api-base and image origin from --image-origin; whatever
       is not given keeps the replace-with-* placeholder, which check-layers reports as an ERROR in a merchant repo until a human
       fills it in) and renders public/_headers from it with scripts/render-headers.mjs
     * sets "isTemplate": false, records the template version in .template-version and template.json
     * re-locks the hash manifests (check-layers --update, admin check-design --update) after all edits
     * records provenance (version, tag, commit) in .template-version
     * writes a short merchant README.md, runs `git init -b main` and makes the initial commit
   Next steps are printed at the end (platform provisioning, origins, key, catalogue import, hosting).

   --preset brochure makes a site that sells nothing (presets/brochure): the preset becomes the root of the repo, and SHARED below names
   what it takes from the template root. The values go to site.config.json. Its lock is COPIED, never rewritten: no file under it differs
   from site to site, so a preset that does not match its own lock is refused before anything is written.
   ============================================================ */
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, copyFileSync, realpathSync, rmSync, rmdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { originProblem } from './render-headers.mjs';
import { readJson, inPaths, listFiles, sourceInfo, withHistory } from './lib/template.mjs';

const TEMPLATE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const die = (m, code = 2) => { console.error(`new-merchant: ${m}`); process.exit(code); };

function parseArgs(argv) {
  const a = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t === '--no-git') a.noGit = true;
    else if (t.startsWith('--')) { a[t.slice(2)] = argv[++i]; if (a[t.slice(2)] === undefined) die(`${t} needs a value`); }
    else a._.push(t);
  }
  return a;
}

const escHtml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
function replaceOnce(text, from, to, what) {
  if (!text.includes(from)) throw new Error(`template text not found for ${what}: ${JSON.stringify(from.slice(0, 60))} (did the template change?)`);
  return text.replace(from, () => to);
}
const jsStr = (s) => JSON.stringify(s);   // a double-quoted JS/JSON string literal (escapes quotes and backslashes)

/** What a brochure site takes from the template root; all else is presets/brochure. */
const SHARED = ['admin/', 'fonts/', 'scripts/lib/', 'scripts/check-scope.mjs', 'scripts/check-locked.mjs', 'scripts/check-design-md.mjs', 'scripts/check-uiux.mjs',
  'DESIGN.md', 'LICENSE', '.gitattributes'];

/** Runs a script of the new site; throws with its output when it fails. */
const run = (cwd, args) => {
  const r = spawnSync(process.execPath, args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`${args.join(' ')} failed in ${cwd}:\n${r.stdout}${r.stderr}`);
  return r.stdout;
};

function firstCommit(dest, message) {
  const g = (...a) => { const r = spawnSync('git', a, { cwd: dest, encoding: 'utf8' }); if (r.status !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr}`); return r.stdout; };
  g('init', '-b', 'main');
  g('add', '-A');
  const has = (k) => spawnSync('git', ['config', k], { cwd: dest, encoding: 'utf8' }).stdout.trim();
  const ident = has('user.name') && has('user.email') ? [] : ['-c', 'user.name=merchant-template', '-c', 'user.email=merchant-template@localhost'];
  g(...ident, 'commit', '-q', '-m', message);
}

/** The first text of .template-version: what the site was made from. */
function provenance(templateRoot, version, what = '') {
  const prov = sourceInfo(templateRoot, version);
  const note = prov.tagged ? `tag v${version} (commit ${String(prov.commit).slice(0, 12)})` : `template checkout NOT at tag v${version} (${prov.reason}${prov.commit ? `; commit ${String(prov.commit).slice(0, 12)}` : ''})`;
  return withHistory('', version, `${new Date().toISOString().slice(0, 10)} created by new-merchant.mjs from ${note}${what}`);
}

export function createMerchant({ target, name, slug, apiBase, publishableKey, siteUrl, adminOrigin, imageOrigin, git = true, preset, templateRoot = TEMPLATE_ROOT }) {
  if (preset !== undefined && preset !== 'brochure') throw new Error('--preset must be brochure (leave it out for a shop)');
  const tpl = readJson(path.join(templateRoot, 'template.json'));
  if (tpl.isTemplate !== true) throw new Error('this checkout is not the template (template.json isTemplate is not true)');
  if (!name || !name.trim() || name.length > 60 || /[\r\n]/.test(name)) throw new Error('--name is required (1 to 60 characters, one line)');
  if (!slug || !/^[a-z0-9][a-z0-9-]{1,40}$/.test(slug)) throw new Error('--slug is required: lowercase letters, digits and hyphens (2 to 41 characters)');
  const origin = (v, flag, https = false) => {
    if (v === undefined) return null;
    let u; try { u = new URL(v); } catch { throw new Error(`${flag} must be an absolute URL`); }
    if (!/^https?:$/.test(u.protocol) || (https && u.protocol !== 'https:' && !/^(localhost|127\.0\.0\.1)$/.test(u.hostname))) throw new Error(`${flag} must be https (http only for localhost)`);
    return u;
  };
  const api = origin(apiBase, '--api-base', true);
  const site = origin(siteUrl, '--site-url', true);
  const admin = origin(adminOrigin, '--admin-origin', true);
  const img = origin(imageOrigin, '--image-origin', true);
  for (const [u, flag] of [[api, '--api-base'], [img, '--image-origin']]) {
    // The brochure core talks to a platform on this machine as well (core/config.js, originOf); the shop's CSP does not.
    const local = preset && flag === '--api-base' && u && /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/.test(u.origin);
    const p = u && !local ? originProblem(u.origin) : '';
    if (p) throw new Error(`${flag} ${u.origin} ${p} (it goes into the storefront Content-Security-Policy)`);
  }
  if (publishableKey !== undefined && !/^pk_[A-Za-z0-9_]{8,}$/.test(publishableKey)) throw new Error('--publishable-key must look like pk_... (letters, digits, underscore)');

  const dest = path.resolve(target);
  if (existsSync(dest)) {
    if (readdirSync(dest).length) throw new Error(`refusing to use ${dest}: it exists and is not empty`);
  }
  const realTpl = realpathSync(templateRoot).toLowerCase();
  const probe = existsSync(dest) ? realpathSync(dest).toLowerCase() : path.resolve(dest).toLowerCase();
  if (probe === realTpl || probe.startsWith(realTpl + path.sep)) throw new Error('the target must be outside the template directory');
  if (preset) return createBrochure({ dest, tpl, name: name.trim(), slug, api, site, admin, img, publishableKey, git, templateRoot });
  mkdirSync(dest, { recursive: true });

  // ---- copy
  const skip = [...(tpl.templateOnlyPaths || []), '.template-version'];
  let n = 0;
  for (const f of listFiles(templateRoot)) {
    if (inPaths(f, skip) || /(^|\/)config\.local\.js$/.test(f)) continue;
    const to = path.join(dest, f);
    mkdirSync(path.dirname(to), { recursive: true });
    copyFileSync(path.join(templateRoot, f), to);
    n++;
  }

  const edit = (rel, fn) => { const f = path.join(dest, rel); writeFileSync(f, fn(readFileSync(f, 'utf8'))); };
  const shopName = name.trim();

  // ---- storefront metadata and copy
  edit('public/index.html', (t) => {
    t = replaceOnce(t, '<title>你的商店</title>', `<title>${escHtml(shopName)}</title>`, 'index.html title');
    t = replaceOnce(t, '<meta name="description" content="你的商店 — 這是商店的簡短介紹，請換成自己的文字。">', `<meta name="description" content="${escHtml(shopName)}：歡迎選購。">`, 'index.html description');
    t = replaceOnce(t, '<meta property="og:title" content="你的商店">', `<meta property="og:title" content="${escHtml(shopName)}">`, 'og:title');
    t = replaceOnce(t, '<meta property="og:description" content="這是商店的簡短介紹，請換成自己的文字。">', `<meta property="og:description" content="${escHtml(shopName)}：歡迎選購。">`, 'og:description');
    t = replaceOnce(t, '<meta property="og:site_name" content="你的商店">', `<meta property="og:site_name" content="${escHtml(shopName)}">`, 'og:site_name');
    if (site) {
      const base = site.origin + '/';
      t = replaceOnce(t, 'content="https://shop.example.com/">', `content="${escHtml(base)}">`, 'og:url');
      t = replaceOnce(t, 'content="https://shop.example.com/assets/og-cover.png">', `content="${escHtml(base)}assets/og-cover.png">`, 'og:image');
    }
    return t;
  });
  edit('public/content.js', (t) => {
    t = replaceOnce(t, "brand: { name: '你的商店', footer: '你的商店' },", `brand: { name: ${jsStr(shopName)}, footer: ${jsStr(shopName)} },`, 'content.js brand');
    t = replaceOnce(t, "store: {\n    name: '你的商店',", `store: {\n    name: ${jsStr(shopName)},`, 'content.js store name');
    // title fields are plain text; a newline becomes <br> at render time (app.js lines()), see public/content.schema.json
    t = replaceOnce(t, 'title: \'關於\\n你的商店\',\n    lede: \'用幾句話介紹你的品牌與理念。\'', `title: ${jsStr('關於\n' + shopName)},\n    lede: '用幾句話介紹你的品牌與理念。'`, 'storyTeaser');
    t = replaceOnce(t, 'title: \'關於\\n你的商店\',\n    paragraphs', `title: ${jsStr('關於\n' + shopName)},\n    paragraphs`, 'story');
    return t;
  });

  // ---- admin copy (design layer; design-defaults stays neutral, it is the locked fallback)
  edit('admin/design/copy.js', (t) => {
    t = replaceOnce(t, '"app.name": "商店後台"', `"app.name": ${jsStr(shopName + '後台')}`, 'admin app.name');
    t = replaceOnce(t, '"home.shopFallback": "商店"', `"home.shopFallback": ${jsStr(shopName)}`, 'admin shop fallback');
    return t;
  });

  // ---- wrangler worker name (merchant-owned)
  edit('wrangler.jsonc', (t) => replaceOnce(t, '"name": "merchant-template"', `"name": ${jsStr(slug)}`, 'wrangler name'));

  // ---- config.js (locked + merchant-owned): real values, or the marked placeholders
  if (api || publishableKey !== undefined) {
    edit('public/config.js', (t) => {
      if (api) t = replaceOnce(t, "apiBase: 'REPLACE_WITH_PLATFORM_API_BASE',", `apiBase: ${jsStr(api.origin)},`, 'apiBase');
      if (publishableKey !== undefined) t = replaceOnce(t, "publishableKey: 'REPLACE_WITH_PUBLISHABLE_KEY',", `publishableKey: ${jsStr(publishableKey)},`, 'publishableKey');
      return t;
    });
  }

  // ---- merchant.headers.json (HUMAN-owned CSP origins; D20): this shop's API and image origins, rendered into public/_headers below
  {
    const f = path.join(dest, 'merchant.headers.json');
    const cfg = JSON.parse(readFileSync(f, 'utf8'));
    cfg._comment = "HUMAN-OWNED. This shop's own origins for the storefront Content-Security-Policy (decision D20): apiOrigin is the platform API, imageOrigin the product image host, extra* are optional additions. After editing run: node scripts/render-headers.mjs (the guard fails when public/_headers is not its exact rendering). Never edited by a design session; sync-core preserves it. A replace-with-* value is a placeholder and an ERROR here.";
    if (api) cfg.apiOrigin = api.origin;
    if (img) cfg.imageOrigin = img.origin;
    writeFileSync(f, JSON.stringify(cfg, null, 2) + '\n');
  }

  // ---- template.json and .template-version
  const next = { ...tpl, isTemplate: false, merchant: { name: shopName, slug, siteUrl: site ? site.origin : null, adminOrigin: admin ? admin.origin : null } };
  delete next.description;
  writeFileSync(path.join(dest, 'template.json'), JSON.stringify(next, null, 2) + '\n');
  writeFileSync(path.join(dest, '.template-version'), provenance(templateRoot, tpl.version));

  // ---- merchant README (the template's README is template-only)
  writeFileSync(path.join(dest, 'README.md'), merchantReadme({ shopName, slug, version: tpl.version, site, admin }));

  // ---- re-lock the hash manifests (the human step), then verify
  run(dest, ['scripts/render-headers.mjs']);
  // --allow-placeholders: only this scripted verification tolerates a replace-with-* origin (not given on the command line); CI and humans do not
  run(dest, ['scripts/check-layers.mjs', '--update', '--allow-placeholders']);
  run(path.join(dest, 'admin'), ['scripts/check-design.mjs', '--update']);
  run(dest, ['scripts/check-layers.mjs', '--check', '--allow-placeholders']);
  run(path.join(dest, 'admin'), ['scripts/check-design.mjs']);
  run(dest, ['scripts/check-design-md.mjs']);

  // ---- git
  if (git) firstCommit(dest, `Initial commit from merchant-template v${tpl.version}\n\nCreated by scripts/new-merchant.mjs for "${shopName}" (${slug}).`);
  return { dest, files: n, version: tpl.version, hasConfig: !!(api && publishableKey !== undefined), hasOrigins: !!(api && img) };
}

function createBrochure({ dest, tpl, name, slug, api, site, admin, img, publishableKey, git, templateRoot }) {
  const root = path.join(templateRoot, 'presets', 'brochure');
  const own = readJson(path.join(root, 'template.json'));
  if (own.preset !== 'brochure' || own.isTemplate !== true) throw new Error('presets/brochure/template.json is not the brochure preset');
  if (/[{}]/.test(name)) throw new Error('--name must not contain { or } (the admin copy reads them as placeholders)');
  // The lock of the new site is the reviewed one of the template: a changed core must not become valid by making a site from it.
  run(root, ['scripts/check-layers.mjs', '--check']);
  const made = []; // the folders that were not there, the innermost first
  for (let d = dest; !existsSync(d); d = path.dirname(d)) made.push(d);
  mkdirSync(dest, { recursive: true });
  try { return fillBrochure({ dest, tpl, own, name, slug, api, site, admin, img, publishableKey, git, templateRoot }); }
  catch (e) {
    // The target was empty or not there, so all of it is ours; a folder above goes only when nothing else is in it.
    try {
      for (const f of readdirSync(dest)) rmSync(path.join(dest, f), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      for (const d of made) rmdirSync(d);
    } catch (e2) { throw new Error(`${e.message}\nCould not remove everything that was written to ${dest}: ${e2.message}`); }
    throw e;
  }
}

/** What a brochure site is made of: [path in the template, path in the site]. Also for scripts/sync-brochure.mjs. */
export function brochureFiles(all, tpl, own) {
  const at = 'presets/brochure/';
  return [
    ...all.filter((f) => inPaths(f, SHARED) && !inPaths(f, tpl.templateOnlyPaths || [])).map((f) => [f, f]),
    ...all.filter((f) => f.startsWith(at) && !inPaths(f.slice(at.length), own.templateOnlyPaths || [])).map((f) => [f, f.slice(at.length)]),
  ].filter(([f]) => !/(^|\/)config\.local\.js$/.test(f));
}

function fillBrochure({ dest, tpl, own, name, slug, api, site, admin, img, publishableKey, git, templateRoot }) {
  const files = brochureFiles(listFiles(templateRoot), tpl, own);
  for (const [from, to] of files) {
    if (existsSync(path.join(dest, to))) throw new Error(`${to} is in the template root and in presets/brochure`);
    mkdirSync(path.dirname(path.join(dest, to)), { recursive: true });
    copyFileSync(path.join(templateRoot, from), path.join(dest, to));
  }

  // ---- the site's own values. What is not given stays a marked placeholder, which scripts/check-live.mjs refuses to put online.
  const json = (rel, fn) => { const f = path.join(dest, rel); writeFileSync(f, JSON.stringify(fn(readJson(f)), null, 2) + '\n'); };
  json('site.config.json', (c) => ({
    ...c, name, description: '', siteUrl: site?.origin ?? c.siteUrl, apiOrigin: api?.origin ?? c.apiOrigin, imageOrigin: img?.origin ?? c.imageOrigin,
    publishableKey: publishableKey ?? c.publishableKey, contact: Object.fromEntries(Object.keys(c.contact).map((k) => [k, ''])),
  }));
  const { description, templateOnlyPaths, ...kept } = own;
  json('template.json', () => ({
    ...kept, version: tpl.version, presetVersion: own.version, isTemplate: false,
    merchant: { name, slug, siteUrl: site ? site.origin : null, adminOrigin: admin ? admin.origin : null },
  }));
  const edit = (rel, from, to) => { const f = path.join(dest, rel); writeFileSync(f, replaceOnce(readFileSync(f, 'utf8'), from, to, rel)); };
  edit('wrangler.jsonc', '"name": "brochure-site"', `"name": ${jsStr(slug)}`);
  edit('admin/design/copy.js', '"app.name": "商店後台"', `"app.name": ${jsStr(name + '後台')}`);
  edit('admin/design/copy.js', '"home.shopFallback": "商店"', `"home.shopFallback": ${jsStr(name)}`);
  writeFileSync(path.join(dest, '.template-version'), provenance(templateRoot, tpl.version, `; preset brochure ${own.version}`));
  writeFileSync(path.join(dest, 'README.md'), brochureReadme({ name, version: tpl.version, admin }));

  run(dest, ['scripts/render-headers.mjs']);
  run(dest, ['scripts/check-layers.mjs', '--check']);
  run(path.join(dest, 'admin'), ['scripts/check-design.mjs']);
  run(dest, ['scripts/check-design-md.mjs']);
  run(dest, ['scripts/check-uiux.mjs']);
  if (git) firstCommit(dest, `Initial commit from merchant-template v${tpl.version}, preset brochure\n\nCreated by scripts/new-merchant.mjs for "${name}" (${slug}).`);
  return { dest, files: files.length, version: tpl.version, hasConfig: !!(api && publishableKey !== undefined), hasOrigins: !!(api && img && site) };
}

function brochureReadme({ name, version, admin }) {
  return `# ${name}

形象官網，由 merchant-template v${version} 的 brochure preset 建立。各層與規則見 \`CLAUDE.md\`。

這個 repo 會放主題檔，請設為**私有**。

| 位置 | 誰可以改 |
|---|---|
| \`views/\`、\`public/styles.css\`、\`public/assets/\`、\`DESIGN.md\` | 設計層（可交給 AI） |
| \`site.config.json\`、\`wrangler.jsonc\`、\`setup/\`、\`site.theme.json\` | 網站擁有者 |
| \`releases.json\` | \`scripts/release.mjs\` 自己寫，不要手改 |
| \`core/\`、\`public/_core/\`、\`scripts/\`、\`admin/\`（\`admin/design/\` 除外） | 鎖定核心，由範本更新 |

\`\`\`bash
node scripts/check-layers.mjs --check   # 守門
node scripts/render-headers.mjs         # 改了 site.config.json 的來源後執行
npm ci --ignore-scripts                 # 只有要跑 wrangler 時才需要
npm run dev                             # 本機預覽，示範內容可以用
npm run deploy                          # 先檢查再部署（正式環境動作，由人執行）
npm run rollback                        # 退回上一個版本（7 天內，正式環境動作，由人執行）
node scripts/check-live.mjs             # 現在能不能上線；不能時列出每一項原因
\`\`\`

上線前檢查由 \`wrangler.jsonc\` 的 \`build\` 執行：所有上傳到 Cloudflare 的指令都會先跑，沒過就停止，沒有略過的選項。
請不要更動那一段設定，也不要另外放 \`wrangler.json\` 或 \`wrangler.toml\`。

預覽示範內容只用 \`npm run dev\`。不要用 \`wrangler dev --tunnel\` 或 \`--remote\`：外人會看得到，而檢查擋不住。
${admin ? `\n後台網址：${admin.origin}\n` : ''}`;
}

function merchantReadme({ shopName, slug, version, site, admin }) {
  return `# ${shopName}

Merchant site (storefront + admin) created from **merchant-template v${version}** (\`${slug}\`).
Layout, layers, guards and rules are the template's; see \`CLAUDE.md\` (rules for design sessions) and \`admin/README.md\`.

\`\`\`
public/   storefront (the only directory Cloudflare publishes)      scripts/  guards, sync-core, import-catalog
admin/    merchant back office (served separately, same origin as the API, behind Cloudflare Access)
catalog/  catalogue data for scripts/import-catalog.mjs
\`\`\`

- Storefront: \`python3 -m http.server 8080 --directory public\` (local API override: \`public/config.local.js\`, copy \`public/config.local.js.example\`).
- Admin: \`cd admin && node scripts/serve.mjs --proxy <API>\` (local override: \`admin/config.local.js\`).
- Guards: \`node scripts/check-layers.mjs --check\`, \`node admin/scripts/check-design.mjs --base <ref>\`, \`node scripts/check-scope.mjs <storefront|admin|bundle> --base <ref>\`.
- \`public/config.js\` holds this shop's real \`apiBase\` and \`publishableKey\` (locked and hash-protected; a human edits it, then runs \`node scripts/check-layers.mjs --update\`).
- \`merchant.headers.json\` holds this shop's own API and image origins for the storefront CSP (a human edit; \`node scripts/render-headers.mjs\` re-renders \`public/_headers\`, which is DERIVED: never edit it by hand). \`sync-core\` preserves the file and re-renders.
- Strict CSP is a deployment requirement: \`public/_headers\` (storefront) and \`admin/deploy/nginx.conf.template\` (admin) carry it; AI-edit previews must serve it too (\`docs/DECISIONS.md\`).
- \`public/content.schema.json\` describes the shop's editable content (design layer). Editing it registers nothing: registration on the platform is a HUMAN step (dry run with \`node scripts/check-content-schema.mjs\`, then register; never CI or an AI session).
- Core updates: a human runs \`node scripts/sync-core.mjs --from <template checkout> --dry-run\` (never an AI session).
${site ? `\nStorefront origin: ${site.origin}\n` : ''}${admin ? `Admin origin: ${admin.origin}\n` : ''}`;
}

function brochureSteps(r) {
  console.log(`
created ${r.dest}
  ${r.files} files copied from merchant-template v${r.version} (preset brochure); the lock is the template's own. No remote, nothing pushed.

Next steps:
  1. ${r.hasConfig && r.hasOrigins ? 'site.config.json holds the origins and the publishable key.' : 'site.config.json still has placeholders (REPLACE_WITH_*, example.com): fill them in, then run  node scripts/render-headers.mjs'}
     Fill in the contact details too; what is empty is not shown.
  2. Apply a theme (themes/scripts/apply-theme.mjs in the platform repo). It works on a new branch and never deploys.
  3. Preview on this machine:  npm ci --ignore-scripts && npm run dev
  4. Create a PRIVATE GitHub repo (it will hold theme files) and the KV namespace; put the namespace id into wrangler.jsonc.
  5. Replace the sample texts. node scripts/check-live.mjs lists what still keeps the site from going live; every upload to Cloudflare runs it.`);
}

function nextSteps(r, name, slug, flags) {
  console.log(`
created ${r.dest}
  ${r.files} files copied from merchant-template v${r.version}, manifests re-locked, initial commit made (no remote, nothing pushed).

Next steps (see .claude/skills/merchant-onboarding for the platform side):
  1. ${r.hasConfig ? 'config.js already holds apiBase and publishableKey.' : 'public/config.js still has REPLACE_WITH_* placeholders: after the platform provisions the shop and issues a publishable key, a human edits apiBase / publishableKey and runs  node scripts/check-layers.mjs --update  (check-layers warns until then).'}
  1b. ${r.hasOrigins ? 'merchant.headers.json holds the API and image origins; public/_headers is rendered from it.' : 'merchant.headers.json still has replace-with-* placeholders (the guard reports an ERROR until a human sets apiOrigin and imageOrigin, then runs  node scripts/render-headers.mjs).'}
  2. Register the storefront origin${flags.siteUrl ? ` (${flags.siteUrl})` : ''} as purpose=storefront and the admin origin${flags.adminOrigin ? ` (${flags.adminOrigin})` : ''} as purpose=admin on the platform; add the admin origin to the R2 bucket CORS.
  3. Import the catalogue: copy catalog/catalog.sample.json to catalog/catalog.json, edit it, then
       IMPORT_API_BASE=... IMPORT_ADMIN_EMAIL=... IMPORT_ADMIN_PASSWORD=... node scripts/import-catalog.mjs catalog/catalog.json --dry-run
  4. Create the GitHub repo and Cloudflare / hosting setup yourself (this script never does).
  5. Deploy with the strict CSP (a deployment requirement, docs/DECISIONS.md): the storefront gets it from public/_headers
     (Cloudflare reads it from the assets directory); the admin gets it from admin/deploy/nginx.conf.template (on by default).
     An AI-edit preview must serve the same policy.
  6. CONTENT SCHEMA (HUMAN ONLY, never CI / an AI session / a script run unattended). public/content.schema.json describes the
     shop's editable content; editing the file registers NOTHING. Someone who holds content.manage (the shop owner or a platform
     admin) does, in this order, once the shop exists on the platform:
       a. dry run (writes nothing):  CONTENT_API_BASE=... CONTENT_SHOP_ID=<id> CONTENT_ADMIN_EMAIL=... CONTENT_ADMIN_PASSWORD=... \\
                                       node scripts/check-content-schema.mjs        (offline lint only: add --lint)
          Read the report: ok / needs_attention / orphaned, removed_paths.
       b. register for real: in the merchant's admin, screen "內容結構" (dry-run report, then the core's confirmation dialog;
          needs ADMIN_SITE_ORIGIN on the admin host), or PUT /api/v1/admin/sites/<id>/content/schema (curl recipe: platform
          docs/content-schema.md; the merchant-onboarding skill step 11a)
       c. only if the platform answers 409 removals_require_confirmation: review what would be dropped, then repeat with
          ?confirm_removals=true.
     Until documents are registered and published, the storefront shows the defaults in public/content.js; afterwards it overlays the
     published platform content (ShopCommerce.content). Edit and publish documents in the admin content screens.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const a = parseArgs(process.argv.slice(2));
  if (a._.length !== 1 || !a.name || !a.slug) die('usage: node scripts/new-merchant.mjs <target-dir> --name "<Shop name>" --slug <slug> [--api-base <url>] [--publishable-key <key>] [--site-url <url>] [--image-origin <url>] [--admin-origin <url>] [--no-git] [--preset brochure]');
  try {
    const r = createMerchant({ target: a._[0], name: a.name, slug: a.slug, apiBase: a['api-base'], publishableKey: a['publishable-key'], siteUrl: a['site-url'], imageOrigin: a['image-origin'], adminOrigin: a['admin-origin'], git: !a.noGit, preset: a.preset });
    if (a.preset) brochureSteps(r); else nextSteps(r, a.name, a.slug, { siteUrl: a['site-url'], adminOrigin: a['admin-origin'] });
  } catch (e) { die(e.message, 1); }
}
