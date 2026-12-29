// Admin refund support (v0.10.0, unreleased): the offline logic tests are admin/scripts/test-refund.mjs (a normal page and a preview host); this file runs them and checks the
// release notes, the new copy keys and that the default views and the design/ copies agree.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { TEMPLATE } from './helpers.mjs';

const f = (p) => readFileSync(path.join(TEMPLATE, p), 'utf8').replace(/\r\n/g, '\n');

test('admin/scripts/test-refund.mjs passes (cancel flow, mark refund handled, refund filter, read-only host)', () => {
  const r = spawnSync(process.execPath, [path.join(TEMPLATE, 'admin/scripts/test-refund.mjs')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /\[normal\] test-refund: \d+ passed, 0 failed/);
  assert.match(r.stdout, /\[preview\] test-refund: \d+ passed, 0 failed/);
});

test('the changelog has a v0.10.0 section above v0.9.0 with an accurate Design-layer action', () => {
  const log = f('docs/CORE-CHANGELOG.md');
  const i = log.search(/^## v0\.10\.0 \((UNRELEASED|\d{4}-\d{2}-\d{2})\)/m);
  assert.ok(i >= 0 && i < log.indexOf('## v0.9.0'));
  const next = log.indexOf('## v', i + 5);
  const body = log.slice(i, next);
  for (const n of ['markRefundHandled', 'order.refund', 'refund_not_needed', 'refund_already_handled', 'can_cancel', 'CANCEL_REASON', 'REFUND_NOTE_MAX', 'refund_needed_count', 'core.manifest.json']) assert.ok(body.includes(n), n);
  assert.match(body, /^Design-layer action: /m);
  assert.doesNotMatch(body, /Design-layer action: none/);
  assert.equal(JSON.parse(f('template.json')).version, '0.15.0', 'template.json carries the release version');
});

test('the default views use the new copy keys, every key is defined in both copy files, and design/ matches design-defaults/ for the changed views', () => {
  const keys = (s) => new Set([...s.matchAll(/^ {2}"([^"]+)":/gm)].map((m) => m[1]));
  const d = keys(f('admin/design-defaults/copy.js')), m = keys(f('admin/design/copy.js'));
  for (const k of ['refund.badge.needed', 'refund.mark.button', 'refund.err.alreadyHandled', 'refund.err.notNeeded', 'refund.err.countChanged', 'refund.err.changed', 'refund.titleOnly', 'refund.pending.extra', 'refund.pending.extraCancelled', 'refund.pending.extraReturned', 'orders.refund.1', 'reports.refund.label', 'order.cancel.paidWarn', 'cancelReason.other', 'cancelBlocked.shipped']) assert.ok(d.has(k) && m.has(k), k);
  assert.ok(![...d].some((k) => /^confirm\.markRefundHandled\./.test(k)), 'the core-owned confirmation has no copy key');
  for (const p of ['views/order-detail.js', 'views/orders.js', 'views/reports.js', 'parts/order-parts.js']) assert.equal(f(`admin/design/${p}`), f(`admin/design-defaults/${p}`), p);
  const detail = f('admin/design-defaults/views/order-detail.js');
  assert.match(detail, /actions\.markRefundHandled\(/);
  assert.match(detail, /can\("order\.refund"\)/);
  assert.match(detail, /logic\.canCancelOrder\(o\)/);
  assert.match(f('admin/design-defaults/views/orders.js'), /order-refund/);
  assert.match(f('admin/design-defaults/views/reports.js'), /refund_needed_count/);
});
