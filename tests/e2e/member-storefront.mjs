#!/usr/bin/env node
// Customer-account storefront browser test against a FAKE API (no platform stack, no database, nothing shared). Template-only.
// Starts a fake platform API on 127.0.0.1:E2E_FAKE_API_PORT (default 8794) and tests/e2e/serve-storefront.mjs on E2E_SITE_PORT
// (default 8793, with the real CSP), then drives headless Chromium (Playwright from $PLAYWRIGHT_DIR, or the platform checkout's e2e folder).
//
//   E2E_OUT=<screenshot dir> node tests/e2e/member-storefront.mjs
//
// Covers (v0.6.0, D30): register and login by Enter, reload keeps the session (one-time refresh rotated), remember me vs session storage,
// two tabs reloading at once, a bare <form> + Enter never putting anything in the URL, logout (cart kept, storage cleared), the route guard and
// return-after-login, my account / order list / order detail / points, rebuy with a removed item, paying an unpaid order, checkout with the
// locked account email and the discount estimate, "already have an account" at checkout, forgot password (available and 404 = hidden), the
// reset link (token removed from the URL), hostile text, no password in any URL or history, no CSP violation, 390 and 1280 without a sideways scroll.
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';

const API_PORT = Number(process.env.E2E_FAKE_API_PORT || 8794), SITE_PORT = Number(process.env.E2E_SITE_PORT || 8793);
const API = `http://127.0.0.1:${API_PORT}`, SITE = `http://localhost:${SITE_PORT}`;
const OUT = process.env.E2E_OUT || resolve(tmpdir(), 'merchant-template-member-shots');
const ECOM = process.env.PLATFORM_DIR || resolve(import.meta.dirname, '../../../ecommerce');
mkdirSync(OUT, { recursive: true });
const { chromium } = createRequire(resolve(process.env.PLAYWRIGHT_DIR || resolve(ECOM, 'e2e'), 'package.json'))('playwright');

let failures = 0;
const check = (name, cond, extra = '') => { if (cond) console.log(`  ok  ${name}`); else { failures++; console.error(`  FAIL ${name} ${extra}`); } return Boolean(cond); };
const section = (t) => console.log(`\n${t}`);

/* ---------------- the fake platform ---------------- */
const KEY = 'pk_fakeapikeynotsecret';
const HOSTILE = '<img src=x onerror="window.__pwn=1">';
const PW = 'Zq7-fake-password-1';          // a throwaway; never a real credential
const NEWPW = 'Zq7-fake-password-2';
let nextSku = 100;
const sku = (options, price, stock = 5) => ({ id: nextSku++, sku_code: 'S' + nextSku, options, price_amount: price, currency: 'TWD', stock_qty: stock, is_active: true });
const product = (id, slug, title, skus) => ({ id, slug, title, subtitle: '', description: title + ' 說明', status: 1, images: [], categories: [], skus });
const TEE = product(1, 'tee', 'T 恤', [sku({ color: '紅', size: 'M' }, 800), sku({ color: '藍', size: 'L' }, 900)]);
const ROSE = product(2, 'rose', '玫瑰', [sku({ size: 'S' }, 1000), sku({ size: 'M' }, 1200)]);
const PRODUCTS = [TEE, ROSE];
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'X-Publishable-Key, Authorization, Content-Type, Idempotency-Key', 'access-control-allow-methods': 'GET, POST, OPTIONS' };

const item = (id, title, options, qty, price, skuId, productId) => ({ id, product_id: productId, product_title: title, sku_id: skuId, sku_code: 'X' + id, options, quantity: qty, price_amount: price, currency: 'TWD', line_total: price * qty, gift_message: '', shipped_quantity: 0 });
const ORDERS = [];
for (let i = 1; i <= 12; i++) ORDERS.push({ id: i, status: 0, payment_status: 1, fulfillment_status: 0, subtotal_amount: 1000, discount_amount: 0, shipping_fee: 100, total_amount: 1100, created_at: `2026-01-${String(i).padStart(2, '0')}T08:00:00Z`, items: [item(i, '玫瑰', { size: 'M' }, 1, 1000, ROSE.skus[1].id, 2)] });
ORDERS[10] = { ...ORDERS[10], id: 11, items: [item(111, 'T 恤', { color: '藍', size: 'L' }, 1, 900, TEE.skus[1].id, 1), item(112, '舊訂單商品', null, 1, 100, 5555, 77)], subtotal_amount: 1000, discount_amount: 100, member_tier_name: '銀卡', total_amount: 1000 };
ORDERS[11] = { ...ORDERS[11], id: 12, payment_status: 0, items: [item(121, HOSTILE, { color: HOSTILE }, 1, 1000, 7777, 88)] };
const TX = []; for (let i = 1; i <= 12; i++) TX.push({ id: i, member_id: 7, order_id: i, points_delta: i % 5 === 0 ? -3 : 10, kind: i % 5 === 0 ? 1 : (i === 6 ? 9 : 0), reason: i === 2 ? HOSTILE : '訂單付款回饋', created_at: `2026-02-${String(i).padStart(2, '0')}T08:00:00Z` });

const S = { accounts: new Map(), access: new Map(), refresh: new Map(), n: 0, refreshes: 0, requests: [], checkouts: [], reset: 'ok', confirmEmail: true, pays: 0, slowRefresh: 0 };
S.accounts.set('ann@example.test', PW);
const issue = (email) => { const a = 'acc_' + ++S.n, r = 'ref_' + ++S.n; S.access.set(a, email); S.refresh.set(r, email); return { access_token: a, refresh_token: r, token_type: 'Bearer', expires_in: 900 }; };
const readBody = (req) => new Promise((r) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => r(b)); });
const fake = http.createServer(async (req, res) => {
  const u = new URL(req.url, API);
  const send = (status, body) => { res.writeHead(status, { 'content-type': 'application/json', ...CORS }); res.end(body === undefined ? '' : JSON.stringify(body)); };
  if (req.method === 'OPTIONS') return send(204);
  if (u.pathname === '/__state') return send(200, { refreshes: S.refreshes, requests: S.requests, checkouts: S.checkouts, pays: S.pays });
  if (u.pathname === '/__set') { Object.assign(S, JSON.parse(u.searchParams.get('v'))); return send(200, {}); }
  if (u.pathname === '/pay-ok') { S.pays++; res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<p>paid</p>'); }
  if (req.headers['x-publishable-key'] !== KEY) return send(404, { error: 'unknown_publishable_key' });
  const p = u.pathname.replace('/api/v1/site', '');
  const raw = req.method === 'POST' ? await readBody(req) : '';
  const body = raw ? JSON.parse(raw) : {};
  const bearer = (req.headers.authorization || '').replace('Bearer ', '');
  S.requests.push({ method: req.method, url: req.url, p, hasAuth: !!bearer });
  const who = S.access.get(bearer);
  if (p === '/products') return send(200, { products: PRODUCTS, total: PRODUCTS.length });
  if (p === '/shipping-methods') return send(200, { shipping_methods: [{ id: 1, name: '宅配', carrier: '黑貓', flat_rate: 100, is_active: true }] });
  if (p === '/categories') return send(200, { categories: [] });
  if (p.startsWith('/content')) return send(503, { error: 'unavailable' });
  if (p === '/auth/register') {
    if (String(body.password || '').length < 8) return send(422, { error: { code: 'validation_failed', details: [{ pointer: '/password', message: 'too short' }] } });
    if (S.accounts.has(body.email)) return send(422, { error: { code: 'registration_failed' } });
    S.accounts.set(body.email, body.password); return send(200, issue(body.email));
  }
  if (p === '/auth/login') return S.accounts.get(body.email) === body.password ? send(200, issue(body.email)) : send(401, { error: { code: 'unauthorized' } });
  if (p === '/auth/refresh') {
    S.refreshes++;
    if (S.slowRefresh) await new Promise((r) => setTimeout(r, S.slowRefresh));
    const e = S.refresh.get(body.refresh_token);
    if (!e) return send(401, { error: { code: 'unauthorized' } });
    S.refresh.delete(body.refresh_token); return send(200, issue(e));
  }
  if (p === '/auth/logout') { S.refresh.delete(body.refresh_token); return send(204); }
  if (p === '/auth/password-reset/request') return S.reset === 'ok' ? send(202, { status: 'received' }) : send(404, { error: 'not_found' });
  if (p === '/auth/password-reset/confirm') {
    if (S.reset !== 'ok') return send(404, { error: 'not_found' });
    if (body.token !== 'RESETTOKEN123') return send(401, { error: { code: 'invalid_token' } });
    S.accounts.set('ann@example.test', body.password);
    return S.confirmEmail ? send(200, { email: 'ann@example.test' }) : send(204);
  }
  if (p === '/guest/checkout') { S.checkouts.push(body); return send(201, { order: { id: 99, subtotal_amount: 800, shipping_fee: 100, total_amount: 900 }, order_access_token: 'tok-99' }); }
  if (!who) return send(401, { error: { code: 'unauthorized' } });
  if (p === '/me') return send(200, { id: 7, email: who });
  if (p === '/points') return send(200, { site_id: 1, member_id: 7, points: 34, level_id: 2, level: { id: 2, name: '銀卡', discount_percent: 10, min_points: 30 } });
  if (p === '/points/transactions') { const pg = +u.searchParams.get('page') || 1, sz = +u.searchParams.get('page_size') || 10; return send(200, { transactions: TX.slice((pg - 1) * sz, pg * sz), page: pg, page_size: sz, total: TX.length }); }
  if (p === '/orders') { const pg = +u.searchParams.get('page') || 1, sz = +u.searchParams.get('page_size') || 10; const all = ORDERS.slice().reverse(); return send(200, { orders: all.slice((pg - 1) * sz, pg * sz), page: pg, page_size: sz, total: all.length }); }
  let m = /^\/orders\/(\d+)(\/shipments|\/payments)?$/.exec(p);
  if (m) {
    const o = ORDERS.find((x) => x.id === +m[1]);
    if (!o || +m[1] === 404) return send(404, { error: { code: 'not_found' } });
    if (m[2] === '/shipments') return send(200, { shipments: o.id === 11 ? [{ id: 1, order_id: 11, carrier: '黑貓', tracking_number: 'TRK123', status: 1, shipped_at: '2026-01-12T00:00:00Z', items: [{ order_item_id: 111, quantity: 1 }] }] : [] });
    if (m[2] === '/payments') return send(201, { redirect_url: API + '/pay-ok', provider: 'mock' });
    return send(200, o);
  }
  return send(404, { error: 'not_found' });
});
await new Promise((r) => fake.listen(API_PORT, '127.0.0.1', r));
const site = spawn(process.execPath, [resolve(import.meta.dirname, 'serve-storefront.mjs'), String(SITE_PORT)], { env: { ...process.env, E2E_API_BASE_URL: API, E2E_PUBLISHABLE_KEY: KEY }, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((r) => site.stdout.once('data', r));
const stop = async () => { site.kill(); await new Promise((r) => fake.close(r)); };
const setFake = (v) => fetch(`${API}/__set?v=${encodeURIComponent(JSON.stringify(v))}`);
const stateOf = async () => (await fetch(`${API}/__state`)).json();

const suffix = (() => { let h = 0x811c9dc5; for (const ch of KEY) { h ^= ch.charCodeAt(0); h = (h * 0x01000193) >>> 0; } return h.toString(36); })();
const cartKey = 'shopcommerce:cart:' + suffix, memberKey = 'shopcommerce:member:' + suffix;
const CART_LINE = { key: `${ROSE.skus[1].id}::`, skuId: ROSE.skus[1].id, productId: 2, slug: 'rose', name: '玫瑰', img: null, size: 'M', unitPrice: 1200, qty: 1, msg: '', max: 5, options: { size: 'M' }, variant: 'M' };

const browser = await chromium.launch();
const seen = { urls: [], csp: [] };
async function open(width = 1280, height = 900, ctxIn = null) {
  const ctx = ctxIn || await browser.newContext({ viewport: { width, height } });
  const page = await ctx.newPage();
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/40[14]|50[34]|Failed to load resource/.test(m.text())) page.errors.push(m.text()); });
  page.on('framenavigated', (f) => { if (f === page.mainFrame()) seen.urls.push(f.url()); });
  page.on('request', (r) => seen.urls.push(r.url()));
  await page.addInitScript(() => { window.__csp = []; document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(e.violatedDirective + ' ' + e.blockedURI)); });
  return { ctx, page };
}
const settle = (page, ms = 400) => page.waitForTimeout(ms);
const noScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
const csp = (page) => page.evaluate(() => window.__csp.slice());
const stored = (page) => page.evaluate((k) => ({ local: localStorage.getItem(k), session: sessionStorage.getItem(k) }), memberKey);
const cartOf = (page) => page.evaluate((k) => JSON.parse(localStorage.getItem(k) || '[]'), cartKey);
const text = (page, sel) => page.textContent(sel).catch(() => '');
async function login(page, email = 'ann@example.test', pw = PW, remember = true) {
  await page.goto(SITE + '/#/login'); await page.waitForSelector('[data-k="auth_email"]');
  await page.fill('[data-k="auth_email"]', email); await page.fill('[data-k="auth_password"]', pw);
  if (remember) await page.check('[data-k="auth_remember"]');
  await page.press('[data-k="auth_password"]', 'Enter');
}

try {
  section('1. Register by pressing Enter, land on my account');
  let { ctx, page } = await open();
  await page.goto(SITE + '/#/register'); await page.waitForSelector('[data-k="auth_email"]');
  check('the header offers 登入 when signed out', (await page.textContent('.header-meta')).includes('登入'));
  await page.fill('[data-k="auth_email"]', 'new@example.test'); await page.fill('[data-k="auth_password"]', 'short'); await page.fill('[data-k="auth_password2"]', 'short');
  await page.press('[data-k="auth_password2"]', 'Enter'); await settle(page, 200);
  check('a too-short password is refused on the page, nothing is sent', (await text(page, '.field-error')).includes('8') && !(await stateOf()).requests.some((r) => r.p === '/auth/register'));
  await page.fill('[data-k="auth_password"]', PW); await page.fill('[data-k="auth_password2"]', PW + 'x'); await page.press('[data-k="auth_password2"]', 'Enter'); await settle(page, 200);
  check('mismatching passwords are refused', (await page.$$eval('.field-error', (e) => e.map((x) => x.textContent).join('|'))).includes('不一致'));
  await page.fill('[data-k="auth_password2"]', PW); await page.press('[data-k="auth_password2"]', 'Enter');
  await page.waitForSelector('.account-card h4'); await settle(page, 400);
  check('Enter in the password field registered and went to #/account', page.url() === SITE + '/#/account', page.url());
  const acct = await page.textContent('.simple-page');
  check('my account shows the email, the tier, the discount and the points', acct.includes('new@example.test') && acct.includes('銀卡') && acct.includes('10%') && acct.includes('34 點'), acct.slice(0, 300));
  check('the points note says 每 100 元 1 點 and nothing about redeeming', acct.includes('每 100 元累積 1 點') && !/折抵|兌換|驗證/.test(acct));
  check('recent orders (three) are listed with amounts from the platform', (await page.$$('.order-row')).length === 3 && (await text(page, '.order-row')).includes('NT$'));
  check('the header now says 我的', (await page.textContent('.header-meta')).includes('我的'));
  const st = await stored(page);
  check('without 保持登入 the refresh token is in sessionStorage only', !st.local && !!st.session, JSON.stringify(st));
  check('the password is nowhere in the URL, the history entries, or any request URL', !seen.urls.some((u) => u.includes(PW) || u.includes('password')), seen.urls.filter((u) => u.includes('assword')).join(','));
  check('no page or CSP errors', page.errors.length === 0 && (await csp(page)).length === 0, page.errors.join(' | ') + (await csp(page)).join(','));
  await page.screenshot({ path: resolve(OUT, 'member-account-1280.png'), fullPage: true });
  check('no horizontal overflow at 1280', await noScroll(page));
  await ctx.close();

  section('2. Login with 保持登入, reload keeps the session and rotates the one-time token');
  ({ ctx, page } = await open());
  await login(page); await page.waitForSelector('.account-card h4'); await settle(page, 300);
  const s1 = await stored(page);
  check('with 保持登入 the token is in localStorage', !!s1.local && !s1.session);
  check('the storage holds neither the access token nor the password', !/acc_|Zq7/.test(JSON.stringify(s1)));
  const before = (await stateOf()).refreshes;
  await page.reload(); await page.waitForSelector('.account-card h4'); await settle(page, 400);
  const s2 = await stored(page);
  check('after a reload the customer is still signed in', (await page.textContent('.simple-page')).includes('ann@example.test'));
  check('exactly one refresh happened and the stored token changed (rotation)', (await stateOf()).refreshes === before + 1 && s2.local && s2.local !== s1.local, `${before} ${(await stateOf()).refreshes}`);
  check('design layer cannot see tokens: nothing enumerable on window/ShopCommerce holds one', await page.evaluate(() => {
    const t = localStorage.getItem(Object.keys(localStorage).find((k) => k.startsWith('shopcommerce:member:')));
    const seenO = new Set(); let hit = false;
    const walk = (o, d) => { if (!o || (typeof o !== 'object' && typeof o !== 'function') || seenO.has(o) || d > 4) return; seenO.add(o); for (const k of Reflect.ownKeys(o)) { let v; try { v = o[k]; } catch { continue; } if (typeof v === 'string' && (v === t || v.startsWith('acc_') || v.startsWith('ref_'))) hit = true; walk(v, d + 1); } };
    walk(window.ShopCommerce, 0); walk(window.SHOP_CONFIG, 0);
    return !hit && Object.isFrozen(window.ShopCommerce.member) && window.ShopCommerce._internal === undefined;
  }));

  section('3. Two tabs reload at the same moment (a slow platform) and both stay signed in');
  await setFake({ slowRefresh: 300 });
  const page2 = (await open(1280, 900, ctx)).page;
  await Promise.all([page.reload(), page2.goto(SITE + '/#/account')]);
  await Promise.all([page.waitForSelector('.account-card h4'), page2.waitForSelector('.account-card h4')]); await settle(page, 600);
  check('both tabs show the account', (await page.textContent('.simple-page')).includes('ann@example.test') && (await page2.textContent('.simple-page')).includes('ann@example.test'));
  check('the stored token is still a live one (nobody was logged out)', S.refresh.has((await stored(page)).local));
  await setFake({ slowRefresh: 0 });

  section('4. Logout keeps the cart, clears storage and signs the other tab out');
  await page.evaluate(([k, l]) => localStorage.setItem(k, JSON.stringify([l])), [cartKey, CART_LINE]);
  await page.goto(SITE + '/#/account'); await page.waitForSelector('[data-act="doLogout"]');
  await page.click('[data-act="doLogout"]'); await settle(page, 600);
  const so = await stored(page);
  check('storage is cleared and the page goes home', !so.local && !so.session && page.url() === SITE + '/#/', page.url());
  check('the cart is untouched', (await cartOf(page)).length === 1);
  check('the platform was told to revoke the refresh token', (await stateOf()).requests.some((r) => r.p === '/auth/logout'));
  await settle(page, 400);
  check('the other tab follows (header says 登入 again)', (await page2.textContent('.header-meta')).includes('登入'));
  await ctx.close();

  section('5. A bare form + Enter never puts anything in the URL');
  ({ ctx, page } = await open());
  await page.goto(SITE + '/#/'); await settle(page, 300);
  await page.evaluate((pw) => {
    const f = document.createElement('form'); f.id = 'bare'; f.action = '/somewhere'; f.method = 'get';
    f.innerHTML = '<input id="bare-pw" name="password" type="password"><input name="email"><button>go</button>';
    document.body.appendChild(f);
  }, PW);
  await page.fill('#bare-pw', PW); const histBefore = await page.evaluate(() => history.length); await page.press('#bare-pw', 'Enter'); await settle(page, 300);
  check('the page did not navigate and the password is not in the address', page.url() === SITE + '/#/' && !page.url().includes('password'), page.url());
  check('no history entry was added', (await page.evaluate(() => history.length)) === histBefore);
  check('no request carried the password in a URL', !seen.urls.some((u) => u.includes('password=')));
  await ctx.close();

  section('6. Route guard and return after login; wrong password; forgot link');
  ({ ctx, page } = await open());
  await page.goto(SITE + '/#/account/orders'); await settle(page, 600);
  check('signed out, #/account/orders goes to #/login', page.url() === SITE + '/#/login', page.url());
  await page.fill('[data-k="auth_email"]', 'ann@example.test'); await page.fill('[data-k="auth_password"]', 'wrong-password-1'); await page.press('[data-k="auth_password"]', 'Enter'); await settle(page, 400);
  check('a wrong password shows a message and empties the password field', (await text(page, '.submit-status')).includes('不正確') && (await page.inputValue('[data-k="auth_password"]')) === '');
  check('the login screen offers forgot password and register', !!(await page.$('a[href="#/forgot-password"]')) && !!(await page.$('a[href="#/register"]')));
  await page.fill('[data-k="auth_password"]', PW); await page.press('[data-k="auth_password"]', 'Enter');
  await page.waitForSelector('.order-row'); await settle(page, 300);
  check('after signing in the customer returns to the order list they asked for', page.url() === SITE + '/#/account/orders', page.url());
  check('the order list is paged (10 + pager)', (await page.$$('.order-row')).length === 10 && (await text(page, '.pager')).includes('1 / 2'));
  await page.click('[data-act="ordersPage"][data-a="2"]'); await settle(page, 400);
  check('page 2 has the remaining two orders', (await page.$$('.order-row')).length === 2);
  await page.screenshot({ path: resolve(OUT, 'member-orders-1280.png'), fullPage: true });

  section('7. Order detail, rebuy with a removed item, pay an unpaid order, hostile text');
  await page.goto(SITE + '/#/account/orders/11'); await page.waitForSelector('.order-item'); await settle(page, 300);
  let items = await page.$$eval('.order-item', (els) => els.map((e) => ({ name: e.querySelector('.order-item__name').textContent, opt: (e.querySelector('.order-item__opt') || {}).textContent || null })));
  check('items show the option snapshot; an old order item (options null) shows none', items.length === 2 && items[0].opt && items[0].opt.includes('L') && items[1].opt === null, JSON.stringify(items));
  const det = await page.textContent('.account-card');
  check('amounts are the platform\'s: subtotal, discount with tier name, shipping, total', det.includes('NT$1,000') && det.includes('−NT$100') && det.includes('銀卡') && det.includes('NT$100'), det);
  check('the shipment is shown', det.includes('黑貓') && det.includes('TRK123') && det.includes('已出貨'));
  check('a paid order has no pay button', !(await page.$('[data-act="payOrder"]')));
  await page.click('[data-act="rebuy"]'); await settle(page, 300);
  const nt = await text(page, '.auth-notice');
  const cart = await cartOf(page);
  check('rebuy added the item that still exists and says the other is gone', cart.length === 1 && cart[0].skuId === TEE.skus[1].id && nt.includes('已下架') && nt.includes('舊訂單商品'), nt + JSON.stringify(cart));
  check('it is added once: then only the way to checkout, which has the focus', !(await page.$('[data-act="rebuy"]')) && await page.evaluate(() => document.activeElement.matches('a[href="#/checkout"][data-rebought]')));
  await page.goto(SITE + '/#/account/orders/12'); await page.waitForSelector('.order-item'); await settle(page, 300);
  check('hostile product text and options are shown as text, no element, no script', await page.evaluate(() => window.__pwn === undefined && !document.querySelector('#app img')) && (await text(page, '.order-item')).includes('<img src=x'));
  check('an unpaid order offers 前往付款', !!(await page.$('[data-act="payOrder"]')));
  await Promise.all([page.waitForURL(API + '/pay-ok'), page.click('[data-act="payOrder"]')]);
  check('paying leaves the page for the platform\'s payment URL', (await stateOf()).pays === 1);
  await page.goto(SITE + '/#/account/orders/404'); await page.waitForSelector('.empty-state'); await settle(page, 300);
  check('someone else\'s / unknown order says not found', (await text(page, '.empty-state')).includes('找不到'));
  check('no page or CSP errors', page.errors.length === 0 && (await csp(page)).length === 0, page.errors.join(' | '));

  section('8. Points');
  await page.goto(SITE + '/#/account/points'); await page.waitForSelector('.order-row'); await settle(page, 300);
  const pt = await text(page, '.simple-page');
  check('balance, tier and the rule line', pt.includes('34 點') && pt.includes('銀卡') && pt.includes('每 100 元累積 1 點'));
  check('first page of history with signs; an unknown kind degrades to a generic label', (await page.$$('.order-row')).length === 10 && pt.includes('+10 點') && pt.includes('-3 點') && pt.includes('點數異動'));
  check('hostile reason is text', await page.evaluate(() => window.__pwn === undefined && !document.querySelector('#app img')));
  await page.click('[data-act="pointsPage"][data-a="2"]'); await settle(page, 400);
  check('page 2 has two rows', (await page.$$('.order-row')).length === 2);

  section('9. Checkout while signed in: locked email, discount estimate, order sent with the account email');
  await page.evaluate(([k, l]) => localStorage.setItem(k, JSON.stringify([l])), [cartKey, { ...CART_LINE, skuId: TEE.skus[0].id, key: `${TEE.skus[0].id}::`, unitPrice: 800, name: 'T 恤', slug: 'tee' }]);
  await page.goto(SITE + '/#/checkout'); await page.reload(); await page.waitForSelector('[data-k="email"]'); await settle(page, 700);
  check('the email field is the account email and read-only', (await page.inputValue('[data-k="email"]')) === 'ann@example.test' && (await page.getAttribute('[data-k="email"]', 'readonly')) !== null);
  const sum = await text(page, '.summary');
  check('the summary shows a tier discount estimate = floor(subtotal x 10%)', sum.includes('會員折扣預估') && sum.includes('−NT$80') && sum.includes('NT$820'), sum);
  check('no points redemption control anywhere on checkout', !/折抵|兌換/.test(await text(page, '#app')));
  await page.reload(); await page.waitForSelector('[data-k="email"]'); await settle(page, 800);
  check('after a reload (a restored session) the email is still the locked account email', (await page.inputValue('[data-k="email"]')) === 'ann@example.test' && (await page.getAttribute('[data-k="email"]', 'readonly')) !== null && (await text(page, '.summary')).includes('會員折扣預估'));
  await page.fill('[data-k="name"]', '王小明'); await page.fill('[data-k="phone"]', '0912345678'); await page.fill('[data-k="addr"]', '台北市信義區某路1號');
  await page.fill('[data-k="date"]', '2099-01-01'); await page.click('.summary__go .btn-primary'); await settle(page, 800);
  const ck = (await stateOf()).checkouts;
  check('the guest-checkout body carries the account email', ck.length === 1 && ck[0].email === 'ann@example.test', JSON.stringify(ck));
  await ctx.close();

  section('10. Checkout while signed out: one "已有帳號？登入" line that returns to checkout');
  ({ ctx, page } = await open());
  await page.evaluate(() => 0);
  await page.goto(SITE + '/#/'); await settle(page, 700);   // the catalogue has loaded: it saves the (empty) bag once more, which would undo the next line
  await page.evaluate(([k, l]) => localStorage.setItem(k, JSON.stringify([l])), [cartKey, CART_LINE]);
  await page.goto(SITE + '/#/checkout'); await page.reload(); await page.waitForSelector('[data-k="email"]'); await settle(page, 300);
  check('the email field is editable and the hint is there', (await page.getAttribute('[data-k="email"]', 'readonly')) === null && (await text(page, '.auth-hint')).includes('已有帳號'));
  await page.click('.auth-hint a'); await settle(page, 300);
  await page.fill('[data-k="auth_email"]', 'ann@example.test'); await page.fill('[data-k="auth_password"]', PW); await page.press('[data-k="auth_password"]', 'Enter');
  await page.waitForSelector('[data-k="email"]'); await settle(page, 400);
  check('after signing in the customer is back at checkout with the account email', page.url() === SITE + '/#/checkout' && (await page.inputValue('[data-k="email"]')) === 'ann@example.test', page.url());
  await ctx.close();

  section('11. Forgot password: available, then missing on the platform (hidden, no crash)');
  ({ ctx, page } = await open());
  await page.goto(SITE + '/#/forgot-password'); await page.waitForSelector('[data-k="reset_email"]');
  await page.fill('[data-k="reset_email"]', 'ann@example.test'); await page.press('[data-k="reset_email"]', 'Enter'); await settle(page, 400);
  check('the same message whatever the email', (await text(page, '.auth-notice')).includes('如果這個 email 已有帳號'));
  await setFake({ reset: 'missing' });
  await page.goto(SITE + '/#/'); await page.goto(SITE + '/#/forgot-password'); await page.waitForSelector('[data-k="reset_email"]');
  await page.fill('[data-k="reset_email"]', 'ann@example.test'); await page.press('[data-k="reset_email"]', 'Enter'); await settle(page, 400);
  check('a 404 from the platform shows "unavailable" (no crash)', (await text(page, '.empty-state')).includes('無法使用忘記密碼'));
  await page.goto(SITE + '/#/login'); await page.waitForSelector('[data-k="auth_email"]'); await settle(page, 200);
  check('and the login screen no longer offers forgot password', !(await page.$('a[href="#/forgot-password"]')));
  check('no page or CSP errors', page.errors.length === 0 && (await csp(page)).length === 0, page.errors.join(' | '));
  await ctx.close();

  section('12. Reset link: token leaves the address bar; success with and without an email in the answer');
  await setFake({ reset: 'ok', confirmEmail: false });
  ({ ctx, page } = await open());
  await page.goto(SITE + '/#/reset-password/RESETTOKEN123'); await page.waitForSelector('[data-k="reset_password"]'); await settle(page, 200);
  check('the token is gone from the URL (and so from the history entry)', page.url() === SITE + '/#/reset-password' && !seen.urls.slice(-3).some((u) => u.includes('RESETTOKEN') && !u.endsWith('RESETTOKEN123')) && !(await page.evaluate(() => location.href)).includes('RESETTOKEN'));
  await page.fill('[data-k="reset_password"]', NEWPW); await page.fill('[data-k="reset_password2"]', NEWPW + 'x'); await page.press('[data-k="reset_password2"]', 'Enter'); await settle(page, 200);
  check('mismatch is refused', (await text(page, '.submit-status')).includes('不一致'));
  await page.fill('[data-k="reset_password"]', NEWPW); await page.fill('[data-k="reset_password2"]', NEWPW); await page.press('[data-k="reset_password2"]', 'Enter'); await settle(page, 600);
  check('a 204 answer (no email) ends on the login screen with a note', page.url() === SITE + '/#/login' && (await text(page, '.auth-notice')).includes('密碼已更新'), page.url());
  await page.goto(SITE + '/#/reset-password'); await settle(page, 200);
  check('opening the screen without a token says the link is invalid', (await text(page, '.empty-state')).includes('失效'));
  await ctx.close();
  await setFake({ confirmEmail: true });
  ({ ctx, page } = await open());
  await page.goto(SITE + '/#/reset-password/RESETTOKEN123'); await page.waitForSelector('[data-k="reset_password"]');
  await page.fill('[data-k="reset_password"]', 'Zq7-fake-password-3'); await page.fill('[data-k="reset_password2"]', 'Zq7-fake-password-3'); await page.press('[data-k="reset_password2"]', 'Enter');
  await page.waitForSelector('.account-card h4'); await settle(page, 300);
  const sst = await stored(page);
  check('when the platform answers with the email the customer is signed in (remember = false)', page.url() === SITE + '/#/account' && !sst.local && !!sst.session, page.url() + JSON.stringify(sst));
  await ctx.close();
  await setFake({ confirmEmail: true });
  ({ ctx, page } = await open());
  await page.goto(SITE + '/#/reset-password/WRONG'); await page.waitForSelector('[data-k="reset_password"]');
  await page.fill('[data-k="reset_password"]', NEWPW); await page.fill('[data-k="reset_password2"]', NEWPW); await page.press('[data-k="reset_password2"]', 'Enter'); await settle(page, 500);
  check('an invalid token is explained', (await text(page, '.submit-status')).includes('失效'));
  await ctx.close();

  section('13. Phone layout (390px): my account tab, forms and order screens do not scroll sideways');
  ({ ctx, page } = await open(390, 800));
  await page.goto(SITE + '/#/account'); await page.waitForSelector('.m-account'); await settle(page, 400);
  check('signed out: the phone 我的 tab offers 登入 and 註冊', (await text(page, '.m-account')).includes('登入') && !!(await page.$('.m-account a[href="#/register"]')));
  check('no horizontal overflow (account, signed out)', await noScroll(page));
  await login(page, 'ann@example.test', 'Zq7-fake-password-3'); await settle(page, 600); await page.waitForSelector('.account-card h4'); await settle(page, 500);
  await page.goto(SITE + '/#/account'); await page.waitForSelector('.m-account .order-row'); await settle(page, 300);
  check('signed in: tier, points and recent orders on the phone', (await text(page, '.m-account')).includes('銀卡') && (await page.$$('.m-account .order-row')).length === 3);
  check('no horizontal overflow (account, signed in)', await noScroll(page));
  await page.screenshot({ path: resolve(OUT, 'member-account-390.png'), fullPage: true });
  for (const r of ['/#/login', '/#/register', '/#/forgot-password', '/#/account/orders', '/#/account/orders/11', '/#/account/orders/12', '/#/account/points', '/#/checkout']) {
    await page.goto(SITE + '/#/'); await page.goto(SITE + r); await settle(page, 600);
    check('no horizontal overflow at 390: ' + r, await noScroll(page));
  }
  await page.screenshot({ path: resolve(OUT, 'member-checkout-390.png'), fullPage: true });
  check('no page or CSP errors', page.errors.length === 0 && (await csp(page)).length === 0, page.errors.join(' | ') + (await csp(page)).join(','));
  await ctx.close();

  section('14. Nothing anywhere carried a password in a URL');
  check('no URL seen by any page contained a password or a token value', !seen.urls.some((u) => /Zq7|password=|access_token|refresh_token/.test(u)));
  const reqs = (await stateOf()).requests;
  check('the platform never saw a password or token in a query string', !reqs.some((r) => /assword|token/.test(r.url.split('?')[1] || '')));
} finally {
  await browser.close();
  await stop();
}
console.log(failures ? `\n${failures} FAILED` : '\nall member-storefront checks passed');
process.exit(failures ? 1 : 0);
