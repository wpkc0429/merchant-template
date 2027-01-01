// Customer order cancel (ShopCommerce.member.cancelOrder / ShopCommerce.checkout.cancelOrder): request shape (method, path, body, auth),
// the result mapping ({kind:'cancelled', order} | {kind:'error', status, code, reason, message}; the stable 409 reason is
// error.details.code), the 200 replay, the guest token handling, the public surface and the changelog entry. Template-only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { TEMPLATE } from './helpers.mjs';
import { loadCore } from './core-sandbox.mjs';

const plain = (x) => JSON.parse(JSON.stringify(x));
const json = (status, data) => ({ status, json: () => Promise.resolve(data), headers: { get: () => null } });
const f = (p) => readFileSync(path.join(TEMPLATE, p), 'utf8').replace(/\r\n/g, '\n');

// Core in a sandbox with a scripted platform. `answer(path, init, body)` returns the answer to every call except sign-in and /site/me.
function setup(answer, { token = '' } = {}) {
  const { sb, C } = loadCore();
  const log = [];
  const sess = new Map(token ? [['shopcommerce:orderAccessToken', token]] : []);
  sb.sessionStorage = { getItem: (k) => (sess.has(k) ? sess.get(k) : null), setItem: (k, v) => { sess.set(k, String(v)); }, removeItem: (k) => { sess.delete(k); } };
  sb.fetch = (url, init = {}) => {
    const p = new URL(url).pathname.replace('/api/v1/site', '');
    const body = init.body ? JSON.parse(init.body) : undefined;
    const h = init.headers || {};
    log.push({ method: init.method || 'GET', path: p, body, auth: h.Authorization, key: h['X-Publishable-Key'], ct: h['content-type'] });
    if (p === '/auth/login') return Promise.resolve(json(200, { access_token: 'acc1', refresh_token: 'ref1', token_type: 'Bearer', expires_in: 900 }));
    if (p === '/me') return Promise.resolve(json(200, { id: 7, email: 'a@example.test' }));
    try { return Promise.resolve(answer(p, init, body)); } catch (e) { return Promise.reject(e); }
  };
  return { C, log, signIn: () => C.member.login({ email: 'a@example.test', password: 'password1' }) };
}
const order = (extra = {}) => ({ id: 5, status: 2, can_cancel: false, ...extra });
const conflict = (code) => json(409, { error: { code: 'conflict', message: 'cannot cancel', details: { code } } });
const cancelCalls = (t) => t.log.filter((x) => x.path.endsWith('/cancel'));

test('member.cancelOrder: POST /site/orders/{id}/cancel with the bearer token, no body when nothing is given', async () => {
  const t = setup(() => json(200, order()));
  await t.signIn();
  const r = await t.C.member.cancelOrder(5);
  assert.deepEqual(plain(r), { kind: 'cancelled', order: order() });
  const c = t.log.at(-1);
  assert.deepEqual([c.method, c.path, c.auth, c.body, c.ct], ['POST', '/orders/5/cancel', 'Bearer acc1', undefined, undefined]);
  assert.equal(c.key, 'pk_testkey123456');
});

test('member.cancelOrder: reasonCode / reason go out as reason_code / reason (trimmed), junk is dropped', async () => {
  const t = setup(() => json(200, order()));
  await t.signIn();
  await t.C.member.cancelOrder('5', { reasonCode: 'changed_mind', reason: '  too late  ' });
  assert.deepEqual(plain(t.log.at(-1).body), { reason_code: 'changed_mind', reason: 'too late' });
  await t.C.member.cancelOrder(5, { reasonCode: 7, reason: '   ' });
  assert.equal(t.log.at(-1).body, undefined);
  await t.C.member.cancelOrder(5, { reason: 'x' });
  assert.deepEqual(plain(t.log.at(-1).body), { reason: 'x' });
});

test('member.cancelOrder: an invalid order id never reaches the network', async () => {
  const t = setup(() => json(200, order()));
  await t.signIn();
  for (const bad of [0, -1, 1.5, '', 'abc', '5/x', null, undefined, {}, '../5']) {
    assert.deepEqual(plain(await t.C.member.cancelOrder(bad)), { kind: 'error', status: 404, code: 'not_found', reason: '', message: '' }, String(bad));
  }
  assert.equal(cancelCalls(t).length, 0);
});

test('member.cancelOrder: signed out is 401 unauthorized without a cancel request', async () => {
  const t = setup(() => json(200, order()));
  assert.deepEqual(plain(await t.C.member.cancelOrder(5)), { kind: 'error', status: 401, code: 'unauthorized', reason: '', message: '' });
  assert.equal(cancelCalls(t).length, 0);
});

test('409 keeps code conflict and exposes the stable reason from error.details.code', async () => {
  for (const reason of ['shipped', 'refunding', 'policy_off', 'paid_not_allowed', 'too_close_to_delivery', 'already_cancelled', 'order_changed']) {
    const t = setup(() => conflict(reason));
    await t.signIn();
    assert.deepEqual(plain(await t.C.member.cancelOrder(5)), { kind: 'error', status: 409, code: 'conflict', reason, message: 'cannot cancel' }, reason);
  }
});

test('other answers: 404, 422 (details is an array, so no reason), 429, 500 with no body, odd 409 details, a 200 that is not an order', async () => {
  const cases = [
    [json(404, { error: { code: 'not_found', message: 'nope' } }), { kind: 'error', status: 404, code: 'not_found', reason: '', message: 'nope' }],
    [json(422, { error: { code: 'validation_failed', message: 'bad', details: [{ pointer: '/reason', message: 'too long' }] } }), { kind: 'error', status: 422, code: 'validation_failed', reason: '', message: 'bad' }],
    [json(429, { error: { code: 'rate_limited', message: 'slow down' } }), { kind: 'error', status: 429, code: 'rate_limited', reason: '', message: 'slow down' }],
    [json(500, null), { kind: 'error', status: 500, code: '', reason: '', message: '' }],
    [json(409, { error: { code: 'conflict', details: 'x' } }), { kind: 'error', status: 409, code: 'conflict', reason: '', message: '' }],
    [json(409, { error: { code: 'conflict', details: { code: 7 } } }), { kind: 'error', status: 409, code: 'conflict', reason: '', message: '' }],
    [json(200, { not: 'an order' }), { kind: 'error', status: 200, code: '', reason: '', message: '' }]
  ];
  for (const [ans, want] of cases) {
    const t = setup(() => ans);
    await t.signIn();
    assert.deepEqual(plain(await t.C.member.cancelOrder(5)), want);
  }
});

test('a network failure on the cancel call is status 0 for both paths', async () => {
  const t = setup(() => { throw new Error('offline'); });
  await t.signIn();
  assert.deepEqual(plain(await t.C.member.cancelOrder(5)), { kind: 'error', status: 0, code: '', reason: '', message: '' });
  const g = setup(() => { throw new Error('offline'); }, { token: 'oat' });
  assert.deepEqual(plain(await g.C.checkout.cancelOrder()), { kind: 'error', status: 0, code: '', reason: '', message: '' });
});

test('a repeat cancel that the platform answers with the 200 replay is again {kind:cancelled}', async () => {
  const t = setup(() => json(200, order({ status: 4 })));
  await t.signIn();
  const a = await t.C.member.cancelOrder(5), b = await t.C.member.cancelOrder(5);
  assert.deepEqual(plain(a), plain(b));
  assert.equal(a.kind, 'cancelled');
});

test('checkout.cancelOrder: POST /site/guest/order/cancel with the stored order access token, no order id anywhere', async () => {
  const t = setup(() => json(200, order()), { token: 'oat-secret' });
  const r = await t.C.checkout.cancelOrder({ reasonCode: 'other', reason: ' hi ' });
  assert.deepEqual(plain(r), { kind: 'cancelled', order: order() });
  const c = t.log.at(-1);
  assert.deepEqual([c.method, c.path, c.auth], ['POST', '/guest/order/cancel', 'Bearer oat-secret']);
  assert.deepEqual(plain(c.body), { reason_code: 'other', reason: 'hi' });
  await t.C.checkout.cancelOrder();
  assert.equal(t.log.at(-1).body, undefined);
});

test('checkout.cancelOrder: no stored token is 401 without a request; 401/409 from the platform map like the member path', async () => {
  const t = setup(() => json(200, order()));
  assert.deepEqual(plain(await t.C.checkout.cancelOrder()), { kind: 'error', status: 401, code: 'unauthorized', reason: '', message: '' });
  assert.equal(t.log.length, 0);
  const e = setup(() => json(401, { error: { code: 'unauthorized', message: 'expired' } }), { token: 'old' });
  assert.deepEqual(plain(await e.C.checkout.cancelOrder()), { kind: 'error', status: 401, code: 'unauthorized', reason: 'token_expired', message: 'expired' });
  const k = setup(() => conflict('shipped'), { token: 'oat' });
  assert.deepEqual(plain(await k.C.checkout.cancelOrder()), { kind: 'error', status: 409, code: 'conflict', reason: 'shipped', message: 'cannot cancel' });
});

test('checkout.cancelOrder uses the guest token and member.cancelOrder the session token, never each other\'s', async () => {
  const t = setup(() => json(200, order()), { token: 'guest-tok' });
  await t.signIn();
  await t.C.member.cancelOrder(5);
  assert.equal(t.log.at(-1).auth, 'Bearer acc1');
  await t.C.checkout.cancelOrder();
  assert.equal(t.log.at(-1).auth, 'Bearer guest-tok');
});

test('public surface: both functions are listed in public-api.json and exported; the cancel helpers stay private', () => {
  const api = JSON.parse(f('public/commerce/public-api.json'));
  assert.ok(api['ShopCommerce.member'].includes('cancelOrder'));
  assert.ok(api['ShopCommerce.checkout'].includes('cancelOrder'));
  const { C } = loadCore();
  assert.equal(typeof C.member.cancelOrder, 'function');
  assert.equal(typeof C.checkout.cancelOrder, 'function');
  assert.deepEqual(Object.keys(C.member).sort(), api['ShopCommerce.member'].slice().sort());
  assert.deepEqual(Object.keys(C.checkout).sort(), api['ShopCommerce.checkout'].slice().sort());
  for (const ns of [C, C.member, C.checkout]) for (const k of ['cancelBody', 'cancelResult']) assert.ok(!(k in ns), k + ' stays private');
});

test('the commerce-api reference documents both functions', () => {
  const doc = f('.claude/skills/storefront-design/references/commerce-api.md');
  assert.match(doc, /^\| `cancelOrder\(id, ?\{ ?reasonCode\?, ?reason\? ?\}\)` \| POST \/site\/orders\/\{id\}\/cancel/m);
  assert.match(doc, /`cancelOrder\(\{ ?reasonCode\?, ?reason\? ?\}\)`/);
  assert.match(doc, /error\.details\.code|`reason`/);
});

test('the changelog documents the cancel functions under a v0.9.0 section with a parseable Design-layer action', async () => {
  const { parseChangelog, designActions } = await import(pathToFileURL(path.join(TEMPLATE, 'scripts/sync-core.mjs')).href);
  const log = f('docs/CORE-CHANGELOG.md');
  const m = log.match(/^## v0\.9\.0 \((UNRELEASED|\d{4}-\d{2}-\d{2})\)[^\n]*\n/m);
  assert.ok(m, 'a v0.9.0 section exists');
  assert.ok(log.indexOf(m[0]) < log.indexOf('## v0.8.1'), 'newest first');
  const sec = parseChangelog(log).find((s) => s.version === '0.9.0');
  assert.match(sec.body, /ShopCommerce\.member\.cancelOrder/);
  assert.match(sec.body, /ShopCommerce\.checkout\.cancelOrder/);
  const acts = designActions({ fromVersion: '0.8.1', toVersion: '0.9.0', changelogText: log, apiPairs: [] });
  assert.ok(acts.some((a) => /member\.cancelOrder/.test(a) && /checkout\.cancelOrder/.test(a)), 'sync-core lists the Design-layer action');
});
