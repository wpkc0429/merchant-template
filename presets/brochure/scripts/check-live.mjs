#!/usr/bin/env node
/* May this site go online? No dependencies. Writes nothing.

     node scripts/check-live.mjs           every reason why not
     node scripts/check-live.mjs --build   the same, as the build step of wrangler (wrangler.jsonc, "build")

   Sample content of a theme is for a preview on this machine only. What may run is decided by what wrangler itself says it is
   doing: it runs the build step with WRANGLER_COMMAND set, over any value from outside. Only "dev" (the local
   preview) and "types" (writes a type file) may go on with sample content. A deploy, an upload of a version, a command that
   is not known here and a missing name all need the full check. No setting, argument or host name turns it off.
   NOT stopped here: "wrangler dev --tunnel" (or the key t in its terminal session), which opens a public address, and
   "wrangler dev --remote", which runs on Cloudflare. wrangler calls all of them "dev" and does not tell the build step more, and
   the key comes after it. Never use them with sample content; "npm run dev" starts without the keys.

   Refused: the template itself; a site that fails its layer guard (that includes a wrangler.jsonc without exactly
   this build step, or other settings that wrangler would read instead); placeholders, example origins and Turnstile test
   keys; the text of the preset;
   and sample content:
     * site.theme.json without a readable setup/theme-report.json, or the report without the record
     * views that a theme made (data-block), or any other file of one in setup/, without either file
     * sample_content other than false; a report that is not the one the theme was applied with (sample_content and the
       confirmations may differ, nothing else)
     * the words 本頁為設計示意 in a view
     * a text of the report whose reason is in "blocking", still in a view, without its own { by, at }
   It sees whether a text was changed, not whether the new one is true, and it cannot see what a picture shows.
   Exit: 0 yes, 1 no, 2 usage. */
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { decodeRefs, tokenize } from '../core/html.js';
import { VIEWS } from '../core/pages.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RECORD = 'site.theme.json', REPORT = 'setup/theme-report.json', MARKER = '本頁為設計示意', PRESET_TEXT = '套用主題後，這裡會換成主題的內容';
// What a theme leaves in setup/ besides the report. setup/forms.json is not listed: a site without a theme may have its own.
const TRACES = ['setup/theme-sample.json', 'setup/theme-licenses.json', 'setup/licenses'];
const sha = (s) => createHash('sha256').update(s).digest('hex');

/* ---- the texts of a view ----
   Which pieces make one text has to be decided exactly as the theme converter does (writtenText() in the platform repo,
   themes/scripts/lib/brochure.mjs); a test there compares the two on every theme. */
const VOID = new Set(['br', 'hr', 'img', 'input', 'wbr', 'col']);
const TEXT_ATTRS = ['alt', 'aria-label', 'placeholder', 'title', 'data-label'];
const INLINE = new Set(['span', 'strong', 'em', 'b', 'i', 'small', 'tspan']);
const LINKS = new Set(['a', 'time', 'button', 'label']);
const plain = (s) => decodeRefs(s).replace(/\s+/g, ' ').trim();

export function writtenTexts(html) {
  const out = new Set(), lines = new Map(), root = { children: [] };
  let at = root;
  const add = (raw) => { const s = plain(raw.replace(/\{\{(?:[#/][^}]*|else)\}\}/g, '')); if (s) out.add(s); };
  const close = (end) => {
    if (at.name === 'svg' && at.brand) add(`svg:${sha(html.slice(at.start, end)).slice(0, 12)}`);
    at = at.parent;
  };
  for (const t of tokenize(html)) {
    if (t.type === 'text' || t.type === 'raw') at.children.push({ text: html.slice(t.start, t.end), parent: at });
    else if (t.type === 'start') {
      const attrs = new Map(t.attrs.map((a) => [a.name, a.value]));
      for (const k of TEXT_ATTRS) if (attrs.get(k)) add(attrs.get(k));
      const n = { name: t.name, parent: at, children: [], start: t.start, brand: at.brand || (attrs.get('class') ?? '').split(/\s+/).includes('b-brand') };
      at.children.push(n);
      if (VOID.has(t.name)) continue;
      at = n;
      if (t.selfClosing) close(t.end);
    } else if (t.type === 'end' && at.parent) close(t.end);
  }
  // A text belongs to the line around it, a link inside a sentence to the sentence.
  (function walk(n) {
    for (const c of n.children) {
      if (c.name) { walk(c); continue; }
      if (!c.text.trim()) continue;
      let line = c.parent;
      while (line.parent && (INLINE.has(line.name) || (LINKS.has(line.name) && line.parent.children.some((x) => x.text?.replace(/\{\{[^}]*\}\}/g, '').trim())))) line = line.parent;
      lines.set(line, (lines.get(line) ?? '') + c.text);
    }
  }(root));
  for (const raw of lines.values()) add(raw);
  return out;
}

/* ---- sample content ---- */
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The report with sample_content and the confirmations as the converter wrote them has the hash of the record. */
function isWhole(report, record) {
  const first = { ...report, sample_content: true, invented: report.invented.map((e) => ({ ...e, confirmation: null })) };
  return sha(`${JSON.stringify(first, null, 2)}\n`) === record.files[REPORT];
}

/** Every reason why sample content keeps the site offline. `record` and `report` are the texts of the two files, or null;
    `views` is { name: html }, `traces` the names of TRACES that exist. */
export function sampleProblems({ record, report, views, traces = [] }) {
  const out = [];
  for (const [v, html] of Object.entries(views)) if (html.includes(MARKER)) out.push(`views/${v}.html still says ${MARKER}`);
  if (record === null && report === null) {
    const made = Object.keys(views).filter((v) => /\sdata-block\s*=/i.test(views[v]));
    if (made.length) out.push(`${made.map((v) => `views/${v}.html`).join(', ')}: made by a theme (data-block), but ${RECORD} and ${REPORT} are gone: restore them from git`);
    if (traces.length) out.push(`a theme was applied (${traces.join(', ')}), but ${RECORD} and ${REPORT} are gone: restore them from git`);
    return out;
  }
  const read = (name, text, ok) => {
    if (text === null) { out.push(`${name} is missing: restore it from git`); return null; }
    try { const v = JSON.parse(text); if (ok(v)) return v; } catch { /* below */ }
    out.push(`${name} cannot be read: restore it from git`);
    return null;
  };
  const rec = read(RECORD, record, (r) => isObject(r) && isObject(r.files) && typeof r.files[REPORT] === 'string');
  const rep = read(REPORT, report, (r) => isObject(r) && Array.isArray(r.blocking) && Array.isArray(r.invented) && r.invented.every((e) => isObject(e) && typeof e.text === 'string'));
  if (!rep) return out;
  if (rep.sample_content !== false) out.push(`${REPORT}: sample_content is ${JSON.stringify(rep.sample_content)}, not false`);
  if (rec && !isWhole(rep, rec)) out.push(`${REPORT} is not the report the theme was applied with (only sample_content and the confirmations may be changed)`);
  const now = new Map();
  for (const [v, html] of Object.entries(views)) for (const s of writtenTexts(html)) now.set(s, [...(now.get(s) ?? []), v]);
  const confirmed = (c) => [c?.by, c?.at].every((v) => typeof v === 'string' && v.trim());
  for (const e of rep.invented) {
    const where = now.get(e.text) ?? now.get(plain(e.text));
    if (where && rep.blocking.includes(e.why) && !confirmed(e.confirmation)) out.push(`sample text ${e.id} (${e.why}) in ${where.join(', ')}: ${e.text}`);
  }
  return out;
}

/* ---- the site ---- */
const EXAMPLE = /(?:^|\.)(?:example(?:\.(?:com|net|org))?|test|invalid|localhost|local)$/i;

/** Every reason why this site may not go online. `warn` gets what the guard only warns about. */
export function liveProblems(root, warn = () => {}) {
  const read = (f) => {
    const s = lstatSync(path.join(root, f), { throwIfNoEntry: false });
    if (!s) return null;
    return s.isFile() ? readFileSync(path.join(root, f), 'utf8').replace(/\r\n/g, '\n') : ''; // '' is no readable file of any kind
  };
  const out = [];
  let template = {}, config = {};
  try { template = JSON.parse(read('template.json')); } catch { /* not false below */ }
  if (template?.isTemplate !== false) out.push('template.json: this is the template, not a site made by scripts/new-merchant.mjs --preset brochure');
  const guard = spawnSync(process.execPath, ['scripts/check-layers.mjs', '--check'], { cwd: root, encoding: 'utf8' });
  for (const [line] of guard.stdout.matchAll(/^WARN .*$/gm)) warn(line);
  if (guard.status !== 0) out.push(`the layer guard fails:\n${`${guard.stdout}${guard.stderr}`.replace(/^WARN .*\n/gm, '').trimEnd()}`);
  for (const f of ['site.config.json', 'wrangler.jsonc']) if (/REPLACE_WITH_/.test(read(f) ?? '')) out.push(`${f} still holds REPLACE_WITH_ values`);
  try { config = JSON.parse(read('site.config.json')) ?? {}; } catch { /* the guard says so */ }
  for (const k of ['siteUrl', 'apiOrigin', 'imageOrigin']) {
    let u = null;
    try { u = new URL(config[k]); } catch { /* refused below */ }
    if (u?.protocol !== 'https:' || EXAMPLE.test(u.hostname) || /^[\d.]+$|^\[/.test(u.hostname)) out.push(`site.config.json: ${k} is ${JSON.stringify(config[k])}, not a public https origin`);
  }
  // Cloudflare's public test keys let every bot through (or no one), and the platform's real secret refuses their tokens.
  if (/^[123]x0+/.test(config.turnstileSiteKey ?? '')) out.push('site.config.json: turnstileSiteKey is a public test key');
  const views = Object.fromEntries(VIEWS.map((v) => [v, read(`views/${v}.html`) ?? '']));
  for (const v of VIEWS) if (views[v].includes(PRESET_TEXT)) out.push(`views/${v}.html still holds the text of the preset (${PRESET_TEXT})`);
  out.push(...sampleProblems({ record: read(RECORD), report: read(REPORT), views, traces: TRACES.filter((f) => read(f) !== null) }));
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args[0] && args[0] !== '--build')) { console.error('usage: node scripts/check-live.mjs [--build]'); process.exit(2); }
  const warnings = [], problems = liveProblems(ROOT, (w) => warnings.push(w));
  if (args[0] && ['dev', 'types'].includes(process.env.WRANGLER_COMMAND)) {
    console.log(problems.length ? `preview: ${problems.length} thing(s) keep this site offline (node scripts/check-live.mjs). Never with --tunnel or --remote: they make it reachable from outside` : 'check-live ok');
    process.exit(0);
  }
  for (const w of warnings) console.log(w);
  for (const p of problems) console.log(`FAIL  ${p}`);
  console.log(problems.length ? `check-live: this site may not go online, ${problems.length} reason(s)` : 'check-live ok');
  process.exit(problems.length ? 1 : 0);
}
