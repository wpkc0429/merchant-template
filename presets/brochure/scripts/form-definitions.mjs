#!/usr/bin/env node
/* The forms of this site as the platform wants them. No dependencies, writes nothing, sends nothing.

     node scripts/form-definitions.mjs      prints a JSON list: one body of POST /api/v1/admin/sites/{id}/forms per form

   Reads setup/forms.json (a theme writes it), puts the name from site.config.json in the place of {{site.name}} and leaves out
   what is only a note ("views"). A site with a Turnstile key asks for the check against bots. Without a key nothing is said about
   it, and the platform's default (the check is on) holds.
   Exit: 0 printed, 1 a definition the platform would refuse, that no view uses, or that differs from the form in a view. */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { readConfig } from '../core/config.js';
import { VIEWS } from '../core/pages.js';
import { compile } from '../core/template.js';

/** Where the definitions ({ forms }) and the forms in the views (a name -> compiled view) do not fit together. */
export function formProblems({ forms }, views) {
  const out = [];
  if (!Array.isArray(forms) || !forms.every((f) => typeof f?.key === 'string' && Array.isArray(f.fields))) return ['needs "forms", a list of { key, name, fields }'];
  for (const f of forms) if (!Object.values(views).some((v) => v.form === f.key)) out.push(`no view has the form "${f.key}"`);
  for (const [view, { form, fields }] of Object.entries(views)) {
    if (!form) continue;
    const say = (m) => out.push(`form "${form}" in ${view}: ${m}`), definition = forms.find((f) => f.key === form);
    if (!definition) { say('has no definition'); continue; }
    const defined = new Map(definition.fields.map((d) => [d.key, d]));
    for (const { name, type, options } of fields) {
      const d = defined.get(name);
      if (!d) { say(`the field "${name}" is not in the definition`); continue; }
      if (d.type !== type) say(`the field "${name}" is ${type}, but ${d.type} in the definition`);
      else if (d.options) for (const o of options ?? []) if (!d.options.includes(o)) say(`"${o}" is no option of "${name}" in the definition`);
    }
    for (const d of definition.fields) if (d.required && !fields.some((x) => x.name === d.key)) say(`the required field "${d.key}" is missing`);
  }
  return out;
}

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const cfg = readConfig(JSON.parse(read('site.config.json')));
    const setup = JSON.parse(read('setup/forms.json'));
    const problems = formProblems(setup, Object.fromEntries(VIEWS.map((v) => [`views/${v}.html`, compile(read(`views/${v}.html`), `views/${v}.html`)])));
    if (problems.length) throw new Error(problems.join('\n'));
    const fill = (v) => v.replaceAll('{{site.name}}', cfg.site.name);
    const forms = setup.forms.map(({ key, name, fields }) => ({
      key, name: fill(name), fields: fields.map((f) => ({ ...f, label: fill(f.label) })), ...(cfg.turnstileSiteKey ? { turnstile_required: true } : {}),
    }));
    for (const f of forms) for (const { key, label } of f.fields) if ([...label].length > 100 || /[<>]|\{\{/.test(label)) throw new Error(`form "${f.key}": the label of "${key}" must be at most 100 characters without < or >: ${label}`);
    console.log(JSON.stringify(forms, null, 2));
  } catch (e) {
    console.error(`setup/forms.json: ${e.message}`);
    process.exit(1);
  }
}
