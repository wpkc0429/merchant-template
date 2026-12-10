// D31 (merchant admin settings): the decision record, the changelog section with its four Design-layer actions, what the design layer did and did NOT get, the sealed API modules,
// the guard rule, and the real-browser suite (skips cleanly without Playwright). The offline logic tests are admin/scripts/test-settings.mjs (run by admin/scripts/test-guard.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { TEMPLATE } from './helpers.mjs';

const f = (p) => readFileSync(path.join(TEMPLATE, p), 'utf8').replace(/\r\n/g, '\n');

test('D31 is recorded (newest first) with the owner approval, the secret handling, the one ctx name, the guard rule and what the design layer gets', () => {
  const lines = f('docs/DECISIONS.md').split('\n');
  const ids = lines.map((l) => /^### (D\d+)\./.exec(l)).filter(Boolean).map((m) => m[1]);
  assert.equal(ids[0], 'D40'); assert.equal(ids[1], 'D39'); assert.equal(ids[2], 'D38'); assert.equal(ids[3], 'D37'); assert.equal(ids[4], 'D36'); assert.equal(ids[5], 'D35'); assert.equal(ids[6], 'D34'); assert.equal(ids[7], 'D33'); assert.equal(ids[8], 'D32'); assert.equal(ids[9], 'D31'); assert.equal(ids[10], 'D30'); assert.equal(ids[11], 'D29');
  const start = lines.findIndex((l) => l.startsWith('### D31.'));
  let end = lines.findIndex((l, i) => i > start && /^##/.test(l)); if (end < 0) end = lines.length;
  const body = lines.slice(start + 1, end).join('\n');
  for (const n of ['2026-11-29', 'every recommendation', 'O1c', 'O8', 'ctx.actions.adjustMemberPoints', 'CLOSED shadow root', 'coreRoot()', 'stop those events', 'write-only', 'takeShopSettingsApi', 'takeEcpayApi', 'takeHookApi', 'failure()', 'shown ONCE',
    'unknown_outcome', 'idempotency key', '100,000', 'actor_label', 'check-layers.mjs', 'JSON.stringify', 'WARNED_CONFIRM_IDS', 'CORE_CONFIRM_IDS', 'core/confirm.js', 'adjustPoints', 'changeTimezone', 'saveEcpayCredentials', 'setPublishHook', 'fireHook',
    'deletePublishHook', 'rotateHookSecret', 'ROUTE_IDS', 'ctx.nav.items', 'test-settings.mjs', 'e2e/settings.mjs', 'preview host', 'production_blockers', 'editor']) assert.ok(body.includes(n), n);
  assert.match(body.trim(), /\.$/);
  for (const l of body.split('\n')) assert.ok(l === '' || /^[A-Z0-9*\-|`#>(\[]/.test(l), 'a line starts mid-sentence: ' + l.slice(0, 50));
  assert.match(f('admin/docs/DESIGN-LAYER.md'), /The settings screens \(decision D31/);
  assert.match(f('README.md'), /D31/);
  assert.equal(JSON.parse(f('template.json')).version, '0.14.3', 'template.json carries the release version');
});

test('the v0.6.0 changelog section carries the four Design-layer actions of the OpenSpec change (D31) among the six of the release', async () => {
  const cl = f('docs/CORE-CHANGELOG.md');
  const i = cl.indexOf('## v0.6.0 (2026-11-29)');
  assert.ok(i > 0 && i < cl.indexOf('## v0.5.1 (2026-11-29)'), 'v0.6.0 sits above v0.5.1');
  const section = cl.slice(i, cl.indexOf('\n## v0.5.1 (2026-11-29)'));
  const all = section.split('\n').filter((l) => /^Design-layer action:/.test(l));
  assert.equal(all.length, 6, 'variants 1, accounts 1, settings 4');
  const { designActions } = await import('../scripts/sync-core.mjs');
  assert.equal(designActions({ fromVersion: '0.5.1', toVersion: '0.6.0', changelogText: cl, apiPairs: [] }).length, 6, 'sync-core lists all six');
  const actions = all.slice(2);
  assert.equal(actions.length, 4);
  assert.match(actions[0], /adjustMemberPoints/); assert.match(actions[0], /member\.points\.adjust/);
  assert.match(actions[1], /settings item/); assert.match(actions[1], /TAB_KEYS/);
  assert.match(actions[2], /actor/);
  assert.match(actions[3], /\/settings\/payments/); assert.match(actions[3], /design\/routes\.js/);
  for (const n of ['core/settings.js', 'lib/ecpay.js', 'lib/publish-hook.js', 'lib/shop-settings.js', 'core/confirm.js', 'closed shadow root', 'ctx.actions.adjustMemberPoints', 'listPointTransactions', 'nav.settings', 'check-layers.mjs']) assert.ok(section.includes(n), n);
});

test('the design layer got exactly one function and nothing about ECPay, hooks or shop settings: public-api.json, route ids, copy files, icon names', async () => {
  const api = JSON.parse(f('admin/lib/public-api.json'));
  assert.ok(api['ctx.actions'].includes('adjustMemberPoints'));
  const rest = JSON.stringify({ ...api, 'ctx.actions': api['ctx.actions'].filter((n) => n !== 'adjustMemberPoints') });
  assert.doesNotMatch(rest, /ecpay|hook|secret|hash|credential|setting|timezone|branding/i);
  const { ROUTE_IDS, ICON_NAMES } = await import(pathToFileURL(path.join(TEMPLATE, 'admin/lib/design-schema.js')).href);
  assert.ok(!ROUTE_IDS.some((id) => /^settings/.test(id)));
  assert.ok(ICON_NAMES.includes('settings'));
  for (const file of ['admin/design/copy.js', 'admin/design-defaults/copy.js']) {
    const c = f(file);
    assert.doesNotMatch(c, /"st\.|"adj\.|"cf\.(changeTimezone|saveEcpayCredentials|setPublishHook|fireHook|deletePublishHook|rotateHookSecret)\./, `${file} has no core-owned key`);
    assert.doesNotMatch(c, /confirm\.(changeTimezone|saveEcpayCredentials|setPublishHook|fireHook|deletePublishHook|rotateHookSecret)\./, `${file} has no copy for the core-owned confirmations`);
    assert.match(c, /"nav\.settings": "設定"/);
    assert.doesNotMatch(c, /confirm\.adjustPoints\./); assert.match(c, /"member\.points\.adjust\.title"/); assert.match(c, /"member\.points\.adjust\.err\.unknown"/);
  }
  assert.equal(f('admin/design/views/member-detail.js'), f('admin/design-defaults/views/member-detail.js'), 'the shipped design view is the default view');
  assert.match(f('admin/design-defaults/views/member-detail.js'), /actions\.adjustMemberPoints/);
  assert.doesNotMatch(f('admin/design-defaults/views/shell.js'), /settings/, 'the default shell needs no change: it lists ctx.nav.items');
  for (const file of ['admin/design/routes.js', 'admin/design-defaults/routes.js']) assert.doesNotMatch(f(file), /settings/, `${file} maps no settings route`);
});

test('the settings API modules stay out of reach: capabilities, no export by name, no storage, console or network in core, ui and lib; the screens are mounted by the core only', () => {
  for (const [file, take] of [['admin/lib/shop-settings.js', 'takeShopSettingsApi'], ['admin/lib/ecpay.js', 'takeEcpayApi'], ['admin/lib/publish-hook.js', 'takeHookApi']]) {
    const lib = f(file);
    assert.match(lib, new RegExp(`export const ${take} = capability\\(`), file);
    assert.doesNotMatch(lib, /export (async )?function (get|put|saveTimezone|saveBranding|dryRun|setUrl|setEnabled|test|fire|remove|rotate)\b/, file);
    assert.doesNotMatch(lib, /export const (get|put|saveTimezone|saveBranding|dryRun|setUrl|setEnabled|test|fire|remove|rotate)\b/, file);
  }
  for (const file of ['admin/core/settings.js', 'admin/ui/settings.js', 'admin/ui/settings-payments.js', 'admin/ui/settings-hook.js', 'admin/ui/settings-root.js', 'admin/lib/shop-settings.js', 'admin/lib/ecpay.js', 'admin/lib/publish-hook.js']) {
    assert.doesNotMatch(f(file).replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, ''), /fetch\s*\(|sessionStorage|localStorage|indexedDB|document\.cookie|console\.|\/api\/v1|JSON\.stringify.*(hash|secret)/i, file);
  }
  const app = f('admin/app.js');
  assert.match(app, /CORE_SCREENS\[def\.id\]/);
  assert.match(app, /settingsPayments: mountSettingsPayments/);
  const routes = f('admin/core/routes.js');
  assert.match(routes, /id: "settingsPayments", pattern: "\/settings\/payments", perm: \["payment_credential\.manage"\]/);
  assert.match(routes, /id: "settingsPublishHook", pattern: "\/settings\/publish-hook", perm: \["content\.manage"\]/);
  // the secret inputs live in a closed root and the events are shielded where the core is evaluated
  assert.match(f('admin/ui/kit.js'), /export function coreRoot\(\)/);
  assert.match(f('admin/ui/kit.js'), /attachShadow\(\{ mode: "closed" \}\)/);
  assert.match(f('admin/ui/settings-root.js'), /window\.addEventListener\(type, stop, true\)/);
});

test('the guard rule for the settings modules exists in the admin layer guard', () => {
  const g = f('admin/scripts/check-layers.mjs');
  assert.match(g, /SETTINGS_BANNED/);
  assert.match(g, /lexAll/);
  for (const n of ['console', 'localStorage', 'sessionStorage', 'indexedDB', 'cookie', 'URLSearchParams', 'design-defaults', 'dynamic import', 'JSON.stringify']) assert.ok(g.includes(n), n);
});

test('real Chromium: the settings screens, the secret search, a hostile design view and the point adjustment (skips cleanly without Playwright)', { timeout: 590000 }, () => {
  const r = spawnSync(process.execPath, [path.join(TEMPLATE, 'admin', 'e2e', 'settings.mjs')], { encoding: 'utf8', timeout: 580000 });
  process.stdout.write(r.stdout || '');
  assert.equal(r.status, 0, (r.stdout || '') + (r.stderr || ''));
});
