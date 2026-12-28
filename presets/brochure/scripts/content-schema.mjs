#!/usr/bin/env node
/* content.schema.json: which texts and pictures of the views the owner of the site edits on the platform. No dependencies.

     node scripts/content-schema.mjs           does the file fit the views? (scripts/check-layers.mjs asks the same)
     node scripts/content-schema.mjs --write   puts the texts that the views have now into the file as the default values

   The views are the source: a part with data-edit holds its own default text, and the page shows that text as long as the owner
   has not published another one. The file tells the platform's form the same thing in the platform's format, "format": 2
   (docs/content-schema.md there). After a text was changed in a view, run --write; the names, labels and limits stay as they are.
   Nothing is sent anywhere: a person registers the file on the platform, first as a dry run.
   Exit: 0 ok, 1 the file does not fit, 2 usage. */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SECTIONS, VIEWS } from '../core/pages.js';
import { compile } from '../core/template.js';

export const FILE = 'content.schema.json';
const PICTURE = 'image';
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const own = (o, k) => (isObject(o) && Object.hasOwn(o, k) ? o[k] : undefined);

/** Every editable part of the compiled views as { type, section, name, ...edit }: `type` is the content type on the platform, the page's
    own name or "global". `problems` gets what cannot be edited there. */
function parts(views, problems) {
  const out = new Map();
  for (const [view, { edits }] of Object.entries(views)) for (const e of edits) {
    const at = e.path.split('.'), [section, name] = at.slice(-2), type = at[0] === 'page' ? view : 'global';
    if (at[0] === 'page' && !SECTIONS.includes(view)) { problems.push(`views/${view}.html: ${e.path}: only ${SECTIONS.join(', ')} have a document of their own; use global`); continue; }
    const key = `${type}.${section}.${name}`, same = ({ kind, text, items, kinds }) => JSON.stringify([kind, text, items, kinds]);
    const old = out.get(key);
    if (old && same(old) !== same(e)) problems.push(`views/${view}.html: ${e.path} has another text than in views/${old.view}.html`);
    if (!old) out.set(key, { type, section, name, view, ...e });
  }
  return [...out.values()];
}

/** The defaults that the views give a list: one entry for every pattern, with all fields of an entry. */
const rows = (e, fields) => e.items.map((item) => Object.fromEntries(Object.keys(fields).map((k) => {
  const picture = k.endsWith('_alt') && own(e.kinds, k.slice(0, -4)) === PICTURE ? k.slice(0, -4) : '';
  return [k, picture ? item[picture] ?? '' : own(e.kinds, k) === PICTURE ? '' : item[k] ?? ''];
})));

/** What does not fit, line by line. `views` is { name: compile() of it }, `schema` the file, or null when there is none. With `fix` the
    defaults are written into `schema` instead of compared. */
export function schemaProblems(schema, views, { fix = false } = {}) {
  const out = [], all = parts(views, out), expected = new Set();
  if (schema === null) return all.length ? [...out, `missing, but ${all.length} part(s) of the views have data-edit`] : out;
  if (schema?.format !== 2 || !isObject(schema.types)) return [...out, 'needs "format": 2 and "types"'];
  const strings = (node, where, limit, kind = 'text') => {
    if (node?.type !== 'string') { out.push(`${where}: must be a string`); return; }
    const editor = node['x-editor'] ?? 'text';
    if (kind === PICTURE ? editor !== PICTURE : !['text', 'textarea'].includes(editor)) out.push(`${where}: is ${kind === PICTURE ? 'a picture' : 'a text'} in the view, so its x-editor must be ${kind === PICTURE ? '"image"' : '"text" or "textarea"'}`);
    for (const k of ['enum', 'const', 'pattern', 'format', 'oneOf', '$ref']) if (Object.hasOwn(node, k)) out.push(`${where}: "${k}" is not possible here: the view shows any text`);
    if (typeof node.default !== 'string') { out.push(`${where}: needs a default`); return; }
    if (limit !== undefined && (node.maxLength ?? 0) < [...limit].length) out.push(`${where}: the text in the view is longer than maxLength`);
  };
  const compare = (node, value, where) => {
    if (fix) node.default = value;
    else if (JSON.stringify(node.default) !== JSON.stringify(value)) out.push(`${where}: its default is not the text in the view; run node scripts/content-schema.mjs --write`);
  };
  for (const e of all) {
    const where = `${e.type}.${e.section}.${e.name}`;
    const fields = own(own(own(own(schema.types, e.type)?.schema, 'properties'), e.section), 'properties'), node = own(fields, e.name);
    expected.add(where);
    if (!node) { out.push(`${where}: is in views/${e.view}.html but not in the file`); continue; }
    if (e.kind === 'list') {
      const props = own(own(node, 'items'), 'properties');
      if (node.type !== 'array' || !isObject(props)) { out.push(`${where}: must be a list of objects`); continue; }
      const names = new Set(Object.entries(e.kinds).flatMap(([k, kind]) => (kind === PICTURE ? [k, `${k}_alt`] : [k])));
      for (const k of names) if (!own(props, k)) out.push(`${where}: an entry has no "${k}" in the file`);
      for (const k of Object.keys(props)) if (!names.has(k)) out.push(`${where}: no entry in the view has "${k}"`);
      for (const [k, p] of Object.entries(props)) strings(p, `${where}[].${k}`, own(e.kinds, k) === PICTURE ? undefined : e.items.map((i) => i[k] ?? '').sort((a, b) => b.length - a.length)[0], own(e.kinds, k));
      if ((node.maxItems ?? 0) < e.items.length) out.push(`${where}: the view has more entries than maxItems`);
      compare(node, rows(e, props), where);
    } else {
      strings(node, where, e.kind === PICTURE ? undefined : e.text, e.kind);
      compare(node, e.kind === PICTURE ? '' : e.text, where);
      if (e.kind !== PICTURE) continue;
      const alt = own(fields, `${e.name}_alt`);
      expected.add(`${where}_alt`);
      if (!alt) out.push(`${where}_alt: a picture needs its text`); else { strings(alt, `${where}_alt`, e.text); compare(alt, e.text, `${where}_alt`); }
    }
  }
  for (const [type, t] of Object.entries(schema.types)) for (const [section, s] of Object.entries(own(t?.schema, 'properties') ?? {})) {
    if (type !== 'global' && !SECTIONS.includes(type)) continue; // a type of the site's own (an article with more fields) is not about the views
    for (const name of Object.keys(own(s, 'properties') ?? { '': 0 })) if (!expected.has(`${type}.${section}.${name}`)) out.push(`${type}.${section}${name && `.${name}`}: no view shows it`);
  }
  for (const type of new Set(all.map((e) => e.type))) if (own(own(schema.documents, type), 'type') !== type) out.push(`documents needs "${type}": { "type": "${type}" }`);
  // The core asks for the document of a page by the name of the page.
  for (const [k, d] of Object.entries(schema.documents ?? {})) if ([...SECTIONS, 'global'].some((name) => name === k || name === own(d, 'type')) && own(d, 'type') !== k) out.push(`documents.${k} must be { "type": "${k}" }: a page has the document of its own name`);
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), file = path.join(root, FILE);
  if (args.length > 1 || (args[0] && args[0] !== '--write')) { console.error('usage: node scripts/content-schema.mjs [--write]'); process.exit(2); }
  const views = Object.fromEntries(VIEWS.map((v) => [v, compile(readFileSync(path.join(root, 'views', `${v}.html`), 'utf8'), `views/${v}.html`)]));
  const before = existsSync(file) ? readFileSync(file, 'utf8') : null, schema = before === null ? null : JSON.parse(before);
  const problems = schemaProblems(schema, views, { fix: Boolean(args[0]) });
  if (args[0] && schema && !problems.length) {
    const now = `${JSON.stringify(schema, null, 2)}\n`;
    if (now !== before.replace(/\r\n/g, '\n')) writeFileSync(file, now);
    console.log(now === before.replace(/\r\n/g, '\n') ? `${FILE}: nothing to change` : `${FILE}: defaults written; register it on the platform again (first a dry run)`);
  }
  for (const p of problems) console.log(`FAIL  ${p}`);
  // Registered now, the made-up texts of the theme would become the first draft of every page on the platform.
  const report = path.join(root, 'setup', 'theme-report.json');
  if (schema && !problems.length && existsSync(report) && JSON.parse(readFileSync(report, 'utf8')).sample_content !== false) console.log(`NOTE  the views still hold the sample texts of the theme (setup/theme-report.json): do not register ${FILE} on the platform yet`);
  if (!problems.length && !args[0]) console.log(Object.keys(schema?.types ?? {}).length ? `${FILE} fits the views` : 'nothing in the views is edited on the platform');
  process.exit(problems.length ? 1 : 0);
}
