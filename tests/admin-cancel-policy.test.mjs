// Admin shop settings, customer order cancel policy (v0.11.0, unreleased). The offline logic tests are in admin/scripts/test-settings.mjs (a normal page and a preview host);
// this file runs them and checks the changelog, the wiring of the card, and that the design layer did NOT get anything (D31: shop settings are core-owned, no ctx function).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { TEMPLATE } from './helpers.mjs';

const f = (p) => readFileSync(path.join(TEMPLATE, p), 'utf8').replace(/\r\n/g, '\n');

test('admin/scripts/test-settings.mjs passes with the cancel policy cases (validation, only {customer_cancel_policy} is sent, cutoff carried over, fixed errors, read-only host)', () => {
  const r = spawnSync(process.execPath, [path.join(TEMPLATE, 'admin/scripts/test-settings.mjs')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /\[normal\] test-settings: \d+ passed, 0 failed/);
  assert.match(r.stdout, /\[preview\] test-settings: \d+ passed, 0 failed/);
  // the pre-change suite had 193 normal / 75 preview cases (216 / 76 now): the cancel policy cases must still be in
  assert.ok(Number(/\[normal\] test-settings: (\d+) passed/.exec(r.stdout)[1]) >= 216 && Number(/\[preview\] test-settings: (\d+) passed/.exec(r.stdout)[1]) >= 76);
});

test('the changelog has an UNRELEASED v0.11.0 section above v0.10.0 with the API contract and an accurate Design-layer action', () => {
  const log = f('docs/CORE-CHANGELOG.md');
  const i = log.search(/^## v0\.11\.0 \(UNRELEASED\)/m);
  assert.ok(i >= 0 && i < log.indexOf('## v0.10.0'));
  const body = log.slice(i, log.indexOf('\n## v0.10.0'));
  for (const n of ['customer_cancel_policy', 'unpaid_and_unshipped', 'shop.update', 'cutoff_hours_before_delivery', 'no confirmation', 'no `ctx` function', 'core.manifest.json']) assert.ok(body.includes(n), n);
  assert.match(body, /^Design-layer action: none/m);
  assert.equal(JSON.parse(f('template.json')).version, '0.10.0', 'the version is bumped by the release PR, not by this change');
});

test('the policy card is wired in the core: lib (enum, sealed capability), controller (permission, validation, no confirmation), ui (select, busy guard), fixed text', async () => {
  const lib = f('admin/lib/shop-settings.js');
  assert.match(lib, /export const CANCEL_MODES = Object\.freeze\(\["off", "unpaid_only", "unpaid_and_unshipped"\]\)/);
  assert.match(lib, /const saveCancelPolicy = async/);
  assert.match(lib, /api\("PUT", base\(shopID\), \{ customer_cancel_policy: policy \}\)/);
  assert.doesNotMatch(lib, /export (async )?function saveCancelPolicy|export const saveCancelPolicy/);
  const core = f('admin/core/settings.js');
  assert.match(core, /saveCancelPolicy: async \(mode\) => \{\n\s+need\("shop\.update"\); mustWrite\(\);/);
  assert.doesNotMatch(core.slice(core.indexOf('saveCancelPolicy: async'), core.indexOf('// ── /settings/payments')), /ask\(/);
  const ui = f('admin/ui/settings.js');
  assert.match(ui, /await busy\(save, async \(\) => \{\n\s+try \{\n\s+const r = await ctl\.saveCancelPolicy/);
  assert.match(ui, /settings-cancel-card/);
  const { CORE_TEXT } = await import(pathToFileURL(path.join(TEMPLATE, 'admin/lib/fixed-text.js')).href);
  for (const k of ['st.cancel.title', 'st.cancel.label', 'st.cancel.mode.off', 'st.cancel.mode.unpaid_only', 'st.cancel.mode.unpaid_and_unshipped', 'st.cancel.help', 'st.cancel.save', 'st.cancel.saved', 'st.err.cancel', 'st.v.cancel']) assert.ok(typeof CORE_TEXT[k] === 'string' && CORE_TEXT[k], k);
});

test('the design layer got nothing for it: no ctx name, no enum, no copy key, no route id, no change to public-api.json', async () => {
  const api = f('admin/lib/public-api.json');
  assert.doesNotMatch(api, /cancel_?polic|CancelPolicy|CANCEL_POLICY/i);
  for (const file of ['admin/design/copy.js', 'admin/design-defaults/copy.js']) assert.doesNotMatch(f(file), /st\.cancel|cancel_policy|setCustomerCancelPolicy/, file);
  const { ROUTE_IDS } = await import(pathToFileURL(path.join(TEMPLATE, 'admin/lib/design-schema.js')).href);
  assert.ok(!ROUTE_IDS.some((id) => /settings|cancelPolicy/i.test(id)));
  assert.match(f('admin/docs/DESIGN-LAYER.md'), /customer order cancel policy/);
});
