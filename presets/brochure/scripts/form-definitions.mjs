#!/usr/bin/env node
/* The forms of this site as the platform wants them. No dependencies, writes nothing, sends nothing.

     node scripts/form-definitions.mjs      prints a JSON list: one body of POST /api/v1/admin/sites/{id}/forms per form

   Reads setup/forms.json (a theme writes it), puts the name from site.config.json in the place of {{site.name}} and leaves out
   what is only a note ("views"). A site with a Turnstile key asks for the check against bots. Without a key nothing is said about
   it, and the platform's default (the check is on) holds.
   Exit: 0 printed, 1 a definition the platform would refuse or that no view uses. */
import { readFileSync } from 'node:fs';
import { readConfig } from '../core/config.js';
import { VIEWS } from '../core/pages.js';
import { compile } from '../core/template.js';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
try {
  const cfg = readConfig(JSON.parse(read('site.config.json')));
  const used = new Set(VIEWS.map((v) => compile(read(`views/${v}.html`), `views/${v}.html`).form));
  const fill = (v) => v.replaceAll('{{site.name}}', cfg.site.name);
  const forms = JSON.parse(read('setup/forms.json')).forms.map(({ key, name, fields }) => ({
    key, name: fill(name), fields: fields.map((f) => ({ ...f, label: fill(f.label) })), ...(cfg.turnstileSiteKey ? { turnstile_required: true } : {}),
  }));
  for (const f of forms) {
    if (!used.has(f.key)) throw new Error(`no view has the form "${f.key}"`);
    for (const { key, label } of f.fields) if ([...label].length > 100 || /[<>]|\{\{/.test(label)) throw new Error(`form "${f.key}": the label of "${key}" must be at most 100 characters without < or >: ${label}`);
  }
  console.log(JSON.stringify(forms, null, 2));
} catch (e) {
  console.error(`setup/forms.json: ${e.message}`);
  process.exit(1);
}
