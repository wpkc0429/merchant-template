// ShopCommerce.member (v0.6.0, D30): session handling against a fake platform (login, register, one-time refresh rotation, 401 retry,
// remember me, offline, logout, multi-tab races with and without Web Locks, password reset incl. "endpoint missing", account data),
// the capture-phase submit guard, the signed-in email lock in checkout.placeOrder, and that no token is reachable from the page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { TEMPLATE } from './helpers.mjs';

const SCRIPTS = ['api.js', 'cart.js', 'variants.js', 'member.js', 'content-allowlist.js', 'content.js', 'checkout.js'];
const PK = 'pk_testkey123456';
const plain = (x) => JSON.parse(JSON.stringify(x));

class Store {
  constructor(init = {}) { this.m = new Map(Object.entries(init)); }
  getItem(k) { return this.m.has(k) ? this.m.get(k) : null; }
  setItem(k, v) { this.m.set(k, String(v)); }
  removeItem(k) { this.m.delete(k); }
}
const json = (status, data) => ({ status, json: () => Promise.resolve(data), headers: { get: () => null } });

// A fake platform: accounts, one-time refresh tokens, orders, points. `fx.log` records every request (method, path, body, auth).
function platform(opts = {}) {
  const fx = {
    log: [], n: 0, down: false, accounts: new Map([['a@example.test', { pw: 'password1', id: 7 }]]), refresh: new Map(), access: new Map(),
    resetTokens: new Map(), resetStatus: 202, confirmStatus: 204, confirmBody: 'email', ttl: 900, ...opts
  };
  fx.issue = (email) => {
    const a = 'acc_' + ++fx.n, r = 'ref_' + ++fx.n;
    fx.access.set(a, email); fx.refresh.set(r, email);
    return { access_token: a, refresh_token: r, token_type: 'Bearer', expires_in: fx.ttl };
  };
  fx.fetch = (url, init = {}) => {
    const u = new URL(url), p = u.pathname.replace('/api/v1/site', '');
    const body = init.body ? JSON.parse(init.body) : undefined;
    const auth = (init.headers || {}).Authorization;
    fx.log.push({ method: init.method || 'GET', path: p + u.search, body, auth, key: (init.headers || {})['X-Publishable-Key'], url });
    if (fx.down) return Promise.reject(new Error('offline'));
    const who = auth && fx.access.get(auth.replace('Bearer ', ''));
    if (p === '/auth/login') {
      const a = fx.accounts.get(body.email);
      return Promise.resolve(a && a.pw === body.password ? json(200, fx.issue(body.email)) : json(401, { error: { code: 'unauthorized' } }));
    }
    if (p === '/auth/register') {
      if (body.password.length < 8) return Promise.resolve(json(422, { error: { code: 'validation_failed', details: [{ pointer: '/password', message: 'too short' }] } }));
      if (fx.accounts.has(body.email) && fx.accounts.get(body.email).pw) return Promise.resolve(json(422, { error: { code: 'registration_failed' } }));
      fx.accounts.set(body.email, { pw: body.password, id: 9 });
      return Promise.resolve(json(200, fx.issue(body.email)));
    }
    if (p === '/auth/refresh') {
      const e = fx.refresh.get(body.refresh_token);
      if (!e) return Promise.resolve(json(401, { error: { code: 'unauthorized' } }));
      fx.refresh.delete(body.refresh_token);
      return Promise.resolve(json(200, fx.issue(e)));
    }
    if (p === '/auth/logout') { fx.refresh.delete(body.refresh_token); return Promise.resolve({ status: 204, json: () => Promise.reject(new Error('no body')), headers: { get: () => null } }); }
    if (p === '/auth/password-reset/request') return Promise.resolve(json(fx.resetStatus, null));
    if (p === '/auth/password-reset/confirm') {
      if (fx.confirmStatus !== 204) return Promise.resolve(json(fx.confirmStatus, { error: { code: 'invalid_token' } }));
      const e = fx.resetTokens.get(body.token);
      if (!e) return Promise.resolve(json(401, { error: { code: 'invalid_token' } }));
      fx.resetTokens.delete(body.token); fx.accounts.set(e, { pw: body.password, id: 7 });
      if (fx.confirmBody === 'email') return Promise.resolve(json(200, { email: fx.confirmEmail || e }));   // the platform since P2: 200 {email}
      if (fx.confirmBody === 'noemail') return Promise.resolve(json(200, {}));
      return Promise.resolve({ status: 204, json: () => Promise.reject(new Error('no body')), headers: { get: () => null } });   // an older platform
    }
    if (p === '/guest/checkout') return Promise.resolve(json(201, { order: { id: 1, subtotal_amount: 100, shipping_fee: 0, total_amount: 100 }, order_access_token: 'oat' }));
    if (!who) return Promise.resolve(json(401, { error: { code: 'unauthorized' } }));
    if (p === '/me') return Promise.resolve(json(200, { id: 7, email: who }));
    if (p === '/points') return Promise.resolve(json(200, { site_id: 1, member_id: 7, points: 34, level_id: 2, level: { name: '銀卡', discount_percent: 5, min_points: 30 } }));
    if (p.startsWith('/points/transactions')) return Promise.resolve(json(200, { transactions: [{ id: 1, points_delta: 34, kind: 0, reason: 'order', order_id: 5, created_at: 'x' }], page: 2, page_size: 5, total: 11 }));
    if (p.startsWith('/orders/5/shipments')) return Promise.resolve(json(200, { shipments: [] }));
    if (p === '/orders/5/payments') return Promise.resolve(json(201, { redirect_form: { method: 'POST', action: 'https://pay.example.test', fields: { a: '1' } } }));
    if (p === '/orders/6/payments') return Promise.resolve(json(201, { redirect_url: 'https://pay.example.test/x' }));
    if (p === '/orders/9/payments') return Promise.resolve(json(409, { error: { code: 'conflict' } }));
    if (p === '/orders/5') return Promise.resolve(json(200, { id: 5, total_amount: 3400, items: [{ options: null }] }));
    if (p.startsWith('/orders/')) return Promise.resolve(json(404, { error: { code: 'not_found' } }));
    if (p.startsWith('/orders')) return Promise.resolve(json(200, { orders: [{ id: 5 }], page: 1, page_size: 10, total: 1 }));
    return Promise.resolve(json(404, null));
  };
  return fx;
}

// One browser tab. Tabs of one browser share `local` (localStorage) and `locks`; `session` is the tab's own.
function tab(fx, { local = new Store(), session = new Store(), locks = null, key = PK, channel = null } = {}) {
  const listeners = {}, docListeners = [];
  const sb = {
    console, setTimeout, clearTimeout, URL, JSON, Promise, Date, Math, Object, Array, String, Number, RegExp, encodeURIComponent, Error,
    fetch: (u, i) => fx.fetch(u, i), localStorage: local, sessionStorage: session,
    document: { createElement: () => ({ appendChild() {} }), body: { appendChild() {} }, visibilityState: 'visible', addEventListener: (t, f, c) => docListeners.push({ t, f, c }) },
    crypto: {}, location: { href: 'http://localhost/', search: '', hash: '' }, history: { state: null, replaceState() {} },
    DOMParser: class { parseFromString() { return { body: { childNodes: [] } }; } },
    addEventListener: (t, f) => { (listeners[t] = listeners[t] || []).push(f); },
    navigator: locks ? { locks } : {}
  };
  if (channel) sb.BroadcastChannel = channel;
  sb.window = sb; sb.SHOP_CONFIG = { apiBase: 'https://api.example.test', publishableKey: key, showPrices: true, featuredCategory: 'x' };
  vm.createContext(sb);
  for (const n of SCRIPTS) vm.runInContext(readFileSync(path.join(TEMPLATE, 'public/commerce', n), 'utf8'), sb, { filename: n });
  return { sb, C: sb.ShopCommerce, M: sb.ShopCommerce.member, local, session, listeners, docListeners };
}
// A Web Lock manager shared by tabs: requests run one at a time, in order.
function lockManager() {
  let tail = Promise.resolve();
  return { request: (name, fn) => { const run = tail.then(() => fn()); tail = run.catch(() => {}); return run; } };
}
const KEY = () => 'shopcommerce:member:' + (() => { let h = 0x811c9dc5; for (const c of PK) { h ^= c.charCodeAt(0); h = (h * 0x01000193) >>> 0; } return h.toString(36); })();
const stored = (t) => t.local.getItem(KEY()) || t.session.getItem(KEY());

test('login: remember -> localStorage, otherwise sessionStorage; status carries only {signedIn,email}', async () => {
  for (const remember of [true, false, undefined]) {
    const fx = platform(), t = tab(fx);
    assert.deepEqual(plain(t.M.status()), { signedIn: false, email: '' });
    const r = await t.M.login({ email: ' a@example.test ', password: 'password1', remember });
    assert.deepEqual(plain(r), { ok: true });
    assert.deepEqual(plain(t.M.status()), { signedIn: true, email: 'a@example.test' });
    assert.equal(!!t.local.getItem(KEY()), remember === true);
    assert.equal(!!t.session.getItem(KEY()), remember !== true);
    assert.deepEqual(Object.keys(t.M.status()).sort(), ['email', 'signedIn']);
  }
});

test('login failures map to reasons without copy', async () => {
  const fx = platform(), t = tab(fx);
  assert.deepEqual(plain(await t.M.login({ email: 'a@example.test', password: 'nope' })), { ok: false, reason: 'bad_credentials' });
  assert.deepEqual(plain(await t.M.login({ email: '', password: '' })), { ok: false, reason: 'bad_credentials' });
  fx.down = true;
  assert.deepEqual(plain(await t.M.login({ email: 'a@example.test', password: 'password1' })), { ok: false, reason: 'offline' });
  fx.down = false;
  for (const [status, reason] of [[429, 'rate_limited'], [503, 'disabled'], [404, 'disabled'], [500, 'offline']]) {
    const t2 = tab({ ...fx, fetch: () => Promise.resolve(json(status, null)) });
    assert.equal((await t2.M.login({ email: 'a@example.test', password: 'password1' })).reason, reason, String(status));
  }
  assert.equal(t.M.status().signedIn, false);
});

test('register: new, claim, validation details, platform "failed" is never explained', async () => {
  const fx = platform(), t = tab(fx);
  assert.deepEqual(plain(await t.M.register({ email: 'new@example.test', password: 'password1', remember: true })), { ok: true });
  assert.equal(t.M.status().email, 'new@example.test');
  const t2 = tab(fx);
  assert.deepEqual(plain(await t2.M.register({ email: 'new@example.test', password: 'password1' })), { ok: false, reason: 'failed', details: [] });
  const bad = await t2.M.register({ email: 'x@example.test', password: 'short' });
  assert.equal(bad.reason, 'invalid');
  assert.deepEqual(plain(bad.details), [{ pointer: '/password', message: 'too short' }]);
  const t3 = tab({ ...fx, fetch: () => Promise.resolve(json(429, null)) });
  assert.equal((await t3.M.register({ email: 'x@example.test', password: 'password1' })).reason, 'rate_limited');
  // a guest identity (no password yet) is claimed by registering
  fx.accounts.set('guest@example.test', { pw: null, id: 3 });
  assert.deepEqual(plain(await t2.M.register({ email: 'guest@example.test', password: 'password1' })), { ok: true });
});

test('reload: ready() refreshes once, rotates the stored token, and the access token is never stored', async () => {
  const fx = platform(), t1 = tab(fx);
  await t1.M.login({ email: 'a@example.test', password: 'password1', remember: true });
  const before = stored(t1);
  const t2 = tab(fx, { local: t1.local });
  assert.deepEqual(plain(await t2.M.ready()), { signedIn: true, email: 'a@example.test' });   // one /me after the refresh, so the email is known before the first screen
  const after = stored(t2);
  assert.notEqual(after, before, 'one-time token rotated');
  assert.ok(!fx.refresh.has(before) && fx.refresh.has(after));
  for (const [k, v] of [...t2.local.m, ...t2.session.m]) assert.ok(!String(v).startsWith('acc_'), 'no access token in storage under ' + k);
  assert.equal(fx.log.filter((l) => l.path === '/auth/refresh').length, 1);
  const p = await t2.M.loadProfile();
  assert.equal(p.profile.email, 'a@example.test');
  assert.equal(t2.M.status().email, 'a@example.test');
});

test('startup 401 clears; startup offline keeps the token and a later call recovers', async () => {
  const fx = platform(), t1 = tab(fx);
  await t1.M.login({ email: 'a@example.test', password: 'password1', remember: true });
  const tok = stored(t1);
  fx.down = true;
  const t2 = tab(fx, { local: t1.local });
  assert.equal((await t2.M.ready()).signedIn, false);
  assert.equal(stored(t2), tok, 'kept while offline');
  fx.down = false;
  const o = await t2.M.listOrders();
  assert.equal(o.ok, true);
  assert.equal(t2.M.status().signedIn, true);
  // revoked token: cleared
  fx.refresh.clear();
  const t3 = tab(fx, { local: t1.local });
  assert.equal((await t3.M.ready()).signedIn, false);
  assert.equal(stored(t3), null);
});

test('an expired access token is refreshed before the call; a 401 retries exactly once', async () => {
  const fx = platform({ ttl: 1 }), t = tab(fx);   // 1 s TTL is inside the 30 s skew: every call refreshes first
  await t.M.login({ email: 'a@example.test', password: 'password1', remember: true });
  const n0 = fx.log.filter((l) => l.path === '/auth/refresh').length;
  assert.equal((await t.M.listOrders()).ok, true);
  assert.equal(fx.log.filter((l) => l.path === '/auth/refresh').length, n0 + 1);
  // server-side revocation of the access token (still "valid" locally): one retry via refresh, then success
  const fx2 = platform(), t2 = tab(fx2);
  await t2.M.login({ email: 'a@example.test', password: 'password1', remember: true });
  fx2.access.clear();
  const n1 = fx2.log.length;
  assert.equal((await t2.M.listOrders()).ok, true);
  assert.equal(fx2.log.slice(n1).filter((l) => l.path.startsWith('/orders')).length, 2, 'one 401 then one retry');
  // refresh also dead: auth, and the customer is signed out
  fx2.access.clear(); fx2.refresh.clear();
  const r = await t2.M.listOrders();
  assert.deepEqual([r.ok, r.reason], [false, 'auth']);
  assert.equal(t2.M.status().signedIn, false);
});

test('two tabs refreshing at the same moment both stay signed in (Web Locks)', async () => {
  const fx = platform(), locks = lockManager(), t1 = tab(fx, { locks });
  await t1.M.login({ email: 'a@example.test', password: 'password1', remember: true });
  const a = tab(fx, { local: t1.local, locks }), b = tab(fx, { local: t1.local, locks });
  const [ra, rb] = await Promise.all([a.M.ready(), b.M.ready()]);
  assert.equal(ra.signedIn && rb.signedIn, true);
  assert.equal(fx.log.filter((l) => l.path === '/auth/refresh').length, 2, 'serialised, never two with the same token');
  assert.equal(fx.log.filter((l) => l.path === '/auth/refresh' && fx.log.filter((m) => m.body && m.body.refresh_token === l.body.refresh_token).length > 1).length, 0);
});

test('without Web Locks a racing tab re-reads storage after its 401 and still ends signed in', async () => {
  const fx = platform(), t1 = tab(fx);
  await t1.M.login({ email: 'a@example.test', password: 'password1', remember: true });
  const a = tab(fx, { local: t1.local }), b = tab(fx, { local: t1.local });
  const [ra, rb] = await Promise.all([a.M.ready(), b.M.ready()]);
  assert.equal(ra.signedIn && rb.signedIn, true);
  assert.ok(fx.refresh.has(stored(a)), 'storage holds the live token');
});

test('logout: server told, local state always cleared (even offline), cart untouched, other tabs follow', async () => {
  const fx = platform(), t = tab(fx);
  await t.M.login({ email: 'a@example.test', password: 'password1', remember: true });
  t.C.cart.add({ id: 1, slug: 's', title: 't', images: [] }, { id: 11, sku_code: 'A', options: { size: 'M' }, price_amount: 100, stock_qty: 3, is_active: true }, '', 1, '', null);
  const tok = stored(t);
  const seen = [];
  t.M.onChange((s) => seen.push(s.signedIn));
  fx.down = true;   // the request fails: local logout still happens
  assert.deepEqual(plain(await t.M.logout()), { ok: true });
  assert.equal(t.M.status().signedIn, false);
  assert.equal(stored(t), null);
  assert.deepEqual(seen, [false]);
  assert.equal(t.C.cart.count(), 1);
  fx.down = false;
  // a second tab sees the storage key vanish
  const fx2 = platform(), a = tab(fx2);
  await a.M.login({ email: 'a@example.test', password: 'password1', remember: true });
  const b = tab(fx2, { local: a.local });
  await b.M.ready();
  assert.equal(b.M.status().signedIn, true);
  await a.M.logout();
  b.listeners.storage.forEach((f) => f({ key: KEY() }));
  assert.equal(b.M.status().signedIn, false);
  assert.ok(tok);
});

test('logout sends the refresh token to the platform', async () => {
  const fx = platform(), t = tab(fx);
  await t.M.login({ email: 'a@example.test', password: 'password1', remember: true });
  const tok = stored(t);
  await t.M.logout();
  assert.equal(fx.log.at(-1).path, '/auth/logout');
  assert.equal(fx.log.at(-1).body.refresh_token, tok);
  assert.ok(!fx.refresh.has(tok));
});

test('submit guard: a capture-phase listener on document cancels every submit', () => {
  const t = tab(platform());
  const g = t.docListeners.filter((l) => l.t === 'submit');
  assert.equal(g.length, 1);
  assert.equal(g[0].c, true, 'capture phase');
  let prevented = 0;
  g[0].f({ preventDefault() { prevented++; } });
  assert.equal(prevented, 1);
});

test('the password is only sent in the request body: never in a URL, storage, or a later call', async () => {
  const fx = platform(), t = tab(fx);
  const PW = 'Sup3r-Secret-pw';
  fx.accounts.set('p@example.test', { pw: PW, id: 1 });
  await t.M.login({ email: 'p@example.test', password: PW, remember: true });
  await t.M.register({ email: 'q@example.test', password: PW });
  for (const l of fx.log) { assert.ok(!l.url.includes(PW), l.url); assert.ok(!l.path.includes(PW)); }
  for (const [, v] of [...t.local.m, ...t.session.m]) assert.ok(!String(v).includes(PW));
  assert.ok(fx.log.filter((l) => l.body && l.body.password === PW).every((l) => /auth\/(login|register)$/.test(l.path)));
});

test('password reset: request maps 404 / 501 / 503 to unavailable, 202 to ok, others to reasons', async () => {
  const fx = platform(), t = tab(fx);
  assert.deepEqual(plain(await t.M.requestPasswordReset('a@example.test')), { ok: true });
  for (const [status, reason] of [[404, 'unavailable'], [501, 'unavailable'], [503, 'unavailable'], [500, 'offline'], [429, 'rate_limited'], [422, 'invalid']]) {
    fx.resetStatus = status;
    assert.equal((await t.M.requestPasswordReset('a@example.test')).reason, reason, String(status));
  }
  assert.equal((await t.M.requestPasswordReset('not an email')).reason, 'invalid');
  fx.down = true;
  assert.equal((await t.M.requestPasswordReset('a@example.test')).reason, 'offline');
  assert.ok(!fx.log.some((l) => l.url.includes('@')), 'the email never goes into a URL');
});

test('password reset: complete signs in with the email of the answer (remember=false); an answer without it succeeds signed out; reasons for failures', async () => {
  const fx = platform(), t = tab(fx);
  fx.resetTokens.set('tok1', 'a@example.test'); fx.resetTokens.set('tok2', 'a@example.test'); fx.resetTokens.set('tok3', 'a@example.test'); fx.resetTokens.set('tok4', 'a@example.test');
  // a design-supplied email is ignored: only the platform's answer names the account
  assert.deepEqual(plain(await t.M.completePasswordReset({ token: 'tok1', password: 'brand-new-pw', email: 'someone-else@example.test' })), { ok: true, signedIn: true });
  assert.equal(t.M.status().signedIn, true);
  assert.equal(t.M.status().email, 'a@example.test');
  assert.ok(t.session.getItem(KEY()) && !t.local.getItem(KEY()), 'remember=false');
  const loginCall = fx.log.filter((l) => l.path === '/auth/login').pop();
  assert.deepEqual(plain(loginCall.body), { email: 'a@example.test', password: 'brand-new-pw' });
  assert.ok(fx.log.every((l) => !l.url.includes('brand-new-pw') && !l.url.includes('tok1')), 'neither the password nor the token is ever in a URL');
  assert.ok(![...t.session.m.values(), ...t.local.m.values()].some((v) => String(v).includes('brand-new-pw')), 'the password is never stored');
  fx.confirmBody = 'noemail';
  const t2 = tab(fx);
  assert.deepEqual(plain(await t2.M.completePasswordReset({ token: 'tok2', password: 'another-new-pw' })), { ok: true, signedIn: false });
  assert.equal(t2.M.status().signedIn, false);
  fx.confirmBody = '204';
  assert.deepEqual(plain(await t2.M.completePasswordReset({ token: 'tok3', password: 'another-new-pw' })), { ok: true, signedIn: false }, 'an older platform answered 204');
  assert.equal(t2.M.status().signedIn, false);
  fx.confirmBody = 'email'; fx.confirmEmail = 'not an email';
  assert.deepEqual(plain(await t2.M.completePasswordReset({ token: 'tok4', password: 'another-new-pw' })), { ok: true, signedIn: false }, 'a malformed email is never used to sign in');
  fx.confirmEmail = '';
  assert.equal((await t2.M.completePasswordReset({ token: 'tok3', password: 'another-new-pw' })).reason, 'invalid_token', 'replay');
  assert.equal((await t2.M.completePasswordReset({ token: 'x', password: 'short' })).reason, 'weak_password');
  assert.equal((await t2.M.completePasswordReset({ token: '', password: 'long-enough-pw' })).reason, 'invalid_token');
  for (const [status, reason] of [[404, 'unavailable'], [501, 'unavailable'], [503, 'offline'], [502, 'offline']]) { fx.confirmStatus = status; assert.equal((await t2.M.completePasswordReset({ token: 'x', password: 'long-enough-pw' })).reason, reason, String(status)); }
  assert.ok(!fx.log.some((l) => l.url.includes('tok')), 'the token never goes into a URL');
});

test('account data: profile, point history, orders, order, shipments, payment', async () => {
  const fx = platform(), t = tab(fx);
  assert.equal((await t.M.loadProfile()).reason, 'auth');   // signed out
  await t.M.login({ email: 'a@example.test', password: 'password1' });
  assert.deepEqual(plain(await t.M.loadProfile()), { ok: true, profile: { email: 'a@example.test', points: 34, level: { name: '銀卡', discountPercent: 5, minPoints: 30 } } });
  const h = await t.M.loadPointHistory({ page: 2, pageSize: 5 });
  assert.deepEqual([h.page, h.pageSize, h.total, h.transactions.length], [2, 5, 11, 1]);
  assert.ok(fx.log.some((l) => l.path === '/points/transactions?page=2&page_size=5'));
  await t.M.listOrders({ page: -3, pageSize: 9999 });
  assert.equal(fx.log.at(-1).path, '/orders?page=1&page_size=50');
  assert.equal((await t.M.loadOrder(5)).order.id, 5);
  assert.equal((await t.M.loadOrder('5')).ok, true);
  assert.equal((await t.M.loadOrder(999)).reason, 'not_found');
  for (const bad of ['5/../me', '-1', 0, 1.5, null, undefined, {}, '5?x']) assert.equal((await t.M.loadOrder(bad)).reason, 'not_found');
  assert.ok(!fx.log.some((l) => l.path.includes('..')));
  assert.deepEqual(plain((await t.M.loadOrderShipments(5)).shipments), []);
  assert.equal((await t.M.startPayment(5)).kind, 'form');
  assert.deepEqual(plain(await t.M.startPayment(6)), { kind: 'url', url: 'https://pay.example.test/x' });
  assert.deepEqual(plain(await t.M.startPayment(9)), { kind: 'failed' });
  assert.deepEqual(plain(await t.M.startPayment('x')), { kind: 'failed' });
  // every request carried the publishable key; authed calls carried a bearer
  assert.ok(fx.log.every((l) => l.key === PK));
});

test('profile with no level gives level null', async () => {
  const fx = platform(), t = tab(fx), orig = fx.fetch;
  fx.fetch = (u, i) => (new URL(u).pathname.endsWith('/points') ? Promise.resolve(json(200, { points: 0, level: null })) : orig(u, i));
  await t.M.login({ email: 'a@example.test', password: 'password1' });
  assert.equal((await t.M.loadProfile()).profile.level, null);
});

test('checkout.placeOrder: signed in -> the account email, whatever the design layer passes; signed out -> unchanged', async () => {
  const fx = platform(), t = tab(fx);
  const addLine = () => t.C.cart.add({ id: 1, slug: 's', title: 't', images: [] }, { id: 11, sku_code: 'A', options: {}, price_amount: 100, stock_qty: 3, is_active: true }, 'M', 1, '', null);
  const form = { email: 'other@example.test', name: 'n', phone: '0911222333', addr: 'addr addr', date: '2030-01-01' };
  addLine();
  await t.C.checkout.placeOrder({ key: 'k1', form, shipId: null });
  assert.equal(fx.log.at(-1).body.email, 'other@example.test');
  await t.M.login({ email: 'a@example.test', password: 'password1' });
  addLine();
  const r = await t.C.checkout.placeOrder({ key: 'k2', form, shipId: null });
  assert.equal(r.kind, 'created');
  const last = fx.log.at(-1);
  assert.equal(last.path, '/guest/checkout');
  assert.equal(last.body.email, 'a@example.test');
  assert.equal(last.auth, undefined, 'still the guest path: no bearer, no new endpoint');
});

test('storage is namespaced per shop', async () => {
  const fx = platform(), local = new Store();
  const a = tab(fx, { local, key: 'pk_shop_aaaaaaaa' }), b = tab(fx, { local, key: 'pk_shop_bbbbbbbb' });
  await a.M.login({ email: 'a@example.test', password: 'password1', remember: true });
  assert.equal([...local.m.keys()].length, 1);
  assert.ok([...local.m.keys()][0].startsWith('shopcommerce:member:'));
  assert.equal((await b.M.ready()).signedIn, false);
  await b.M.login({ email: 'a@example.test', password: 'password1', remember: true });
  assert.equal(local.m.size, 2);
});

test('no token is reachable from the page; the namespace is frozen; _internal is gone', async () => {
  const fx = platform(), t = tab(fx);
  await t.M.login({ email: 'a@example.test', password: 'password1', remember: true });
  await t.M.loadProfile();
  const secrets = [stored(t), ...[...fx.access.keys()], ...[...fx.refresh.keys()]];
  assert.ok(secrets.length >= 3);
  assert.ok(Object.isFrozen(t.M) && Object.isFrozen(t.C));
  assert.equal(t.C._internal, undefined);
  const seen = new Set();
  const hits = [];
  const walk = (o, p, depth) => {
    if (o === null || (typeof o !== 'object' && typeof o !== 'function') || seen.has(o) || depth > 6) return;
    seen.add(o);
    if (o === t.local || o === t.session) return;   // the storage backends are checked separately (refresh token lives there by design)
    for (const k of Reflect.ownKeys(o)) {
      let v; try { v = o[k]; } catch { continue; }
      if (typeof v === 'string' && secrets.some((s) => s && (v === s || v.includes(s) || String(k).includes(s)))) hits.push(p + '.' + String(k));
      walk(v, p + '.' + String(k), depth + 1);
    }
  };
  walk(t.sb, 'window', 0);
  assert.deepEqual(hits, []);
  // results of member functions never contain a token either
  for (const res of [await t.M.loadProfile(), await t.M.listOrders(), await t.M.loadPointHistory(), t.M.status(), await t.M.login({ email: 'a@example.test', password: 'password1' }), await t.M.logout()]) {
    const text = JSON.stringify(res);
    for (const s of secrets) assert.ok(!text.includes(s));
  }
  assert.deepEqual(Object.keys(t.M).sort(), ['cancelOrder', 'completePasswordReset', 'confirmEmail', 'deleteAddress', 'listAddresses', 'listOrders', 'loadOrder', 'loadOrderShipments', 'loadPointHistory', 'loadProfile', 'login', 'logout', 'onChange', 'ready', 'register', 'requestPasswordReset', 'resendVerification', 'saveAddress', 'startPayment', 'status']);
});

test('onChange fires on sign in and sign out and can be unsubscribed; a throwing listener does not break the session', async () => {
  const fx = platform(), t = tab(fx), seen = [];
  const off = t.M.onChange((s) => seen.push(s.signedIn));
  t.M.onChange(() => { throw new Error('listener bug'); });
  await t.M.login({ email: 'a@example.test', password: 'password1' });
  await t.M.logout();
  assert.deepEqual(seen.filter((v, i) => i === 0 || v !== seen[i - 1]), [true, false]);
  off();
  const n = seen.length;
  await t.M.login({ email: 'a@example.test', password: 'password1' });
  assert.equal(seen.length, n);
  assert.equal(t.M.onChange('nope')(), undefined);
});

test('a member.js-less page still works: checkout.js tolerates a missing C.member', () => {
  const fx = platform();
  const sb = tab(fx).sb;   // loaded with member.js; now load a second sandbox without it
  const sb2 = { ...sb };
  void sb2;
  const t = (() => {
    const fx2 = platform();
    const s = { console, setTimeout, clearTimeout, URL, JSON, Promise, Date, Math, Object, Array, String, Number, RegExp, encodeURIComponent, Error, fetch: fx2.fetch, localStorage: new Store(), sessionStorage: new Store(), document: { createElement: () => ({}), body: {} }, crypto: {}, location: { href: 'http://localhost/' }, history: {}, DOMParser: class {}, addEventListener() {} };
    s.window = s; s.SHOP_CONFIG = { apiBase: 'https://api.example.test', publishableKey: PK };
    vm.createContext(s);
    for (const n of ['api.js', 'cart.js', 'variants.js', 'content-allowlist.js', 'content.js', 'checkout.js']) vm.runInContext(readFileSync(path.join(TEMPLATE, 'public/commerce', n), 'utf8'), s, { filename: n });
    return s;
  })();
  assert.equal(t.ShopCommerce.member, undefined);
  assert.equal(typeof t.ShopCommerce.checkout.placeOrder, 'function');
});

test('a refresh that is still in flight when the customer signs out does not bring the session back', async () => {
  const fx = platform(), t1 = tab(fx);
  await t1.M.login({ email: 'a@example.test', password: 'password1', remember: true });
  let release;
  const gate = new Promise((r) => { release = r; });
  const inner = fx.fetch;
  fx.fetch = (u, i) => (new URL(u).pathname.endsWith('/auth/refresh') ? gate.then(() => inner(u, i)) : inner(u, i));
  const t2 = tab(fx, { local: t1.local });   // starts a refresh at load; the platform answers only when released
  await new Promise((r) => setTimeout(r, 10));
  await t2.M.logout();
  release();
  const st = await t2.M.ready();
  assert.equal(st.signedIn, false);
  assert.equal(t2.M.status().signedIn, false);
  assert.equal(stored(t2), null, 'the rotated token was not written back');
});

test('review fixes: a private (sessionStorage) tab ignores another tab\'s logout; a stale refresh answer cannot overwrite or resurrect', async () => {
  const fx = platform(), local = new Store();
  const chans = [];
  class Chan { constructor() { chans.push(this); } postMessage(m) { chans.filter((c) => c !== this).forEach((c) => c.onmessage && c.onmessage({ data: m })); } }
  const a = tab(fx, { local, channel: Chan });
  await a.M.login({ email: 'a@example.test', password: 'password1', remember: false });   // A: sessionStorage
  const b = tab(fx, { local, channel: Chan });
  await b.M.login({ email: 'a@example.test', password: 'password1', remember: true });
  await b.M.logout();
  assert.equal(a.M.status().signedIn, true, 'A keeps its own session');
  assert.ok(a.session.getItem(KEY()));
  // a restored session always takes its email from the platform (another tab switched user)
  fx.accounts.set('b@example.test', { pw: 'password2', id: 8 });
  const c = tab(fx, { local });
  await c.M.login({ email: 'a@example.test', password: 'password1', remember: true });
  const d = tab(fx, { local });
  assert.equal((await d.M.ready()).email, 'a@example.test');
  const e = tab(fx, { local: new Store() });
  await e.M.login({ email: 'b@example.test', password: 'password2', remember: true });
  const f = tab(fx, { local: e.local }); assert.equal((await f.M.ready()).email, 'b@example.test');
});

test('review fixes: a stuck memory-only session signs out; a payment url must be http(s)', async () => {
  const fx = platform(), t = tab(fx);
  await t.M.login({ email: 'a@example.test', password: 'password1', remember: false });
  t.session.removeItem(KEY());   // the stored token vanished
  t.sb.localStorage.removeItem(KEY());
  fx.access.clear();
  assert.equal((await t.M.listOrders()).reason, 'auth');
  assert.equal(t.M.status().signedIn, false);
  const orig = fx.fetch; fx.fetch = (u, i) => (new URL(u).pathname.endsWith('/orders/5/payments') ? Promise.resolve(json(201, { redirect_url: 'javascript:alert(1)' })) : orig(u, i));
  const t2 = tab(fx); await t2.M.login({ email: 'a@example.test', password: 'password1' });
  assert.deepEqual(plain(await t2.M.startPayment(5)), { kind: 'failed' });
});

test('review round 2: a private session and a remembered session in two tabs stay separate (refresh, logout, revoke)', async () => {
  const fx = platform({ ttl: 1 }), local = new Store();
  fx.accounts.set('b@example.test', { pw: 'password2', id: 8 });
  const a = tab(fx, { local });
  await a.M.login({ email: 'a@example.test', password: 'password1', remember: false });
  const b = tab(fx, { local });
  await b.M.login({ email: 'b@example.test', password: 'password2', remember: true });
  const aTok = a.session.getItem(KEY());
  await a.M.listOrders();   // ttl 1 s: A refreshes with ITS OWN token
  assert.equal(a.M.status().email, 'a@example.test', 'A did not turn into B');
  assert.ok(a.session.getItem(KEY()) && a.session.getItem(KEY()) !== aTok);
  assert.ok(local.getItem(KEY()), 'B remembered session untouched by A');
  await a.M.logout();
  assert.ok(local.getItem(KEY()), 'a private logout does not delete the remembered session');
  assert.equal(b.M.status().signedIn, true);
  assert.ok(![...fx.refresh.values()].includes('a@example.test'), 'A\'s own refresh token was revoked');
});

test('review round 2: a failed /site/me on refresh keeps the email; another tab signing in as someone else is picked up by the next refresh', async () => {
  const fx = platform({ ttl: 1 }), local = new Store();
  fx.accounts.set('b@example.test', { pw: 'password2', id: 8 });
  const a = tab(fx, { local });
  await a.M.login({ email: 'a@example.test', password: 'password1', remember: true });
  const orig = fx.fetch;
  fx.fetch = (u, i) => (new URL(u).pathname.endsWith('/site/me') ? Promise.resolve(json(500, null)) : orig(u, i));
  await a.M.listOrders();
  assert.deepEqual(plain(a.M.status()), { signedIn: true, email: 'a@example.test' });
  fx.fetch = orig;
  const b = tab(fx, { local });
  await b.M.login({ email: 'b@example.test', password: 'password2', remember: true });   // shares the key: a's stored token is now b's
  const seen = []; a.M.onChange((s) => seen.push(s.email));
  await a.M.listOrders();
  assert.equal(a.M.status().email, 'b@example.test', 'the switch is noticed (and announced)');
  assert.ok(seen.includes('b@example.test'));
});

test('review round 2: a 401 on a fresh token fails the call but leaves storage alone', async () => {
  const fx = platform(), t = tab(fx);
  await t.M.login({ email: 'a@example.test', password: 'password1', remember: true });
  const orig = fx.fetch;
  fx.fetch = (u, i) => (new URL(u).pathname.startsWith('/api/v1/site/orders') ? Promise.resolve(json(401, null)) : orig(u, i));
  assert.equal((await t.M.listOrders()).reason, 'auth');
  assert.ok(stored(t), 'the stored token survives');
});

test('review round 3: after a user switch a failing /site/me never leaves the old email; a tab without a session of its own cannot revoke another tab', async () => {
  const fx = platform({ ttl: 1 }), local = new Store();
  fx.accounts.set('b@example.test', { pw: 'password2', id: 8 });
  const a = tab(fx, { local });
  await a.M.login({ email: 'a@example.test', password: 'password1', remember: true });
  const b = tab(fx, { local });
  await b.M.login({ email: 'b@example.test', password: 'password2', remember: true });
  const orig = fx.fetch;
  fx.fetch = (u, i) => (new URL(u).pathname.endsWith('/site/me') ? Promise.resolve(json(500, null)) : orig(u, i));
  await a.M.listOrders();
  assert.notEqual(a.M.status().email, 'a@example.test');
  fx.fetch = orig;
  const c = tab(fx, { local: new Store() });
  const before = [...fx.refresh.keys()].length;
  await c.M.logout();
  assert.equal([...fx.refresh.keys()].length, before);
});
