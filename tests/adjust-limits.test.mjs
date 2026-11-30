// The points-adjust form help text must not show raw {max} / {reasonMax} placeholders: the core exposes the two limits read-only as
// ctx.enums.ADJUST_MAX / REASON_MAX and the default view passes them to t(). A generic scan also fails on any static t("key") call in the
// default or shipped design views whose copy text contains {placeholders} but is called without params. Template-only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { TEMPLATE } from './helpers.mjs';

const f = (p) => readFileSync(path.join(TEMPLATE, p), 'utf8').replace(/\r\n/g, '\n');
const walk = (d) => readdirSync(d).flatMap((n) => { const p = path.join(d, n); return statSync(p).isDirectory() ? walk(p) : [p]; });

// copy keys whose text has {placeholders}
function placeholderKeys(copyFile) {
  const out = {};
  for (const m of f(copyFile).matchAll(/^\s*"([^"]+)":\s*"((?:[^"\\]|\\.)*)"/gm)) {
    const ph = [...m[2].matchAll(/\{([A-Za-z][A-Za-z0-9]*)\}/g)].map((x) => x[1]);
    if (ph.length) out[m[1]] = ph;
  }
  return out;
}
// static t("key") calls without a second argument, and static t("key", {...}) calls with the names of the params they pass
function staticCalls(src) {
  const out = [];
  for (const m of src.matchAll(/\bt\(\s*(["'])([^"']+)\1\s*(\)|,\s*\{)/g)) {
    if (m[3] === ')') { out.push({ key: m[2], given: null }); continue; }
    let depth = 1, i = m.index + m[0].length;
    for (; i < src.length && depth > 0; i++) { if (src[i] === '{') depth++; else if (src[i] === '}') depth--; }
    const body = src.slice(m.index + m[0].length, i - 1); // the balanced params object, nested braces included
    out.push({ key: m[2], given: [...body.matchAll(/(?:^|[,{])\s*([A-Za-z_$][\w$]*)\s*(?=[:,]|$)/g)].map((x) => x[1]) });
  }
  return out;
}

for (const dir of ['admin/design-defaults', 'admin/design']) {
  test(`${dir}: no static t() call leaves a {placeholder} of its copy text unfilled`, () => {
    const keys = placeholderKeys(`${dir}/copy.js`);
    assert.ok(Object.keys(keys).length > 50, 'the copy scan found the placeholder keys');
    const bad = [];
    for (const file of walk(path.join(TEMPLATE, dir)).filter((p) => p.endsWith('.js') && !p.endsWith('copy.js'))) {
      for (const c of staticCalls(readFileSync(file, 'utf8'))) {
        if (!keys[c.key]) continue;
        const missing = c.given === null ? keys[c.key] : keys[c.key].filter((n) => !c.given.includes(n));
        if (missing.length) bad.push(`${path.relative(TEMPLATE, file).replace(/\\/g, '/')}: t("${c.key}") lacks ${missing.join(', ')}`);
      }
    }
    assert.deepEqual(bad, []);
  });
}

test('the scan itself catches the original bug (a hint called without params)', () => {
  const calls = staticCalls('field(a, b, { hint: t("member.points.adjust.deltaHint") }); t("x.y", { max: 1, reasonMax });');
  assert.equal(calls[0].given, null);
  assert.deepEqual(calls[1].given, ['max', 'reasonMax']);
});

test('both adjust hints are passed their limits by the default view and its shipped copy, from ctx.enums', () => {
  const keys = placeholderKeys('admin/design-defaults/copy.js');
  assert.deepEqual(keys['member.points.adjust.deltaHint'], ['max']);
  assert.deepEqual(keys['member.points.adjust.reasonHint'], ['reasonMax']);
  for (const p of ['admin/design-defaults/views/member-detail.js', 'admin/design/views/member-detail.js']) {
    const calls = staticCalls(f(p));
    assert.deepEqual(calls.find((c) => c.key === 'member.points.adjust.deltaHint').given, ['max'], p);
    assert.deepEqual(calls.find((c) => c.key === 'member.points.adjust.reasonHint').given, ['reasonMax'], p);
    assert.match(f(p), /enums\.ADJUST_MAX/);
    assert.match(f(p), /enums\.REASON_MAX/);
  }
  assert.equal(f('admin/design/views/member-detail.js'), f('admin/design-defaults/views/member-detail.js'), 'the two copies of the view are identical');
});

test('ctx.enums exposes exactly the core limits (read-only numbers) and public-api.json lists them', async () => {
  const members = f('admin/lib/members.js'); // read as text: the module needs a browser window
  assert.match(members, /^export const ADJUST_MAX = 100000;/m);
  assert.match(members, /^export const REASON_MAX = 200;/m);
  assert.match(f('admin/core/data.js'), /ADJUST_MAX: members\.ADJUST_MAX, REASON_MAX: members\.REASON_MAX,/);
  const api = JSON.parse(f('admin/lib/public-api.json'));
  assert.ok(api['ctx.enums'].includes('ADJUST_MAX') && api['ctx.enums'].includes('REASON_MAX'));
  assert.deepEqual(api['ctx.enums'], [...api['ctx.enums']].sort());
  assert.match(f('admin/docs/DESIGN-LAYER.md'), /ADJUST_MAX REASON_MAX/);
});

test('the changelog describes the fix under the released section with a parseable Design-layer action', async () => {
  const { parseChangelog, designActions } = await import(pathToFileURL(path.join(TEMPLATE, 'scripts/sync-core.mjs')).href);
  const log = f('docs/CORE-CHANGELOG.md');
  const sec = parseChangelog(log).find((s) => /ADJUST_MAX/.test(s.body));
  assert.ok(sec, 'a changelog section mentions ADJUST_MAX');
  assert.match(log, new RegExp(`## v${sec.version.replace(/\./g, '\\.')} \\(\\d{4}-\\d{2}-\\d{2}\\)`));
  const acts = designActions({ fromVersion: '0.8.0', toVersion: sec.version, changelogText: log, apiPairs: [] });
  assert.equal(acts.length, 1);
  assert.match(acts[0], /member-detail/);
  assert.match(acts[0], /ADJUST_MAX/);
});
