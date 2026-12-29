#!/usr/bin/env node
// Every link and button of the storefront stays readable when it is pointed at or focused: the contrast of its text against what is behind it,
// normal, :hover and :focus-visible, at 390 and 1280 px. FAKE API only. Template-only. Run: node tests/e2e/link-contrast-storefront.mjs
// Two sweeps: what is on each page, and every class list app.js gives an <a> (also those of states no page below is in), on the plain page.
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const API_PORT = Number(process.env.E2E_FAKE_API_PORT || 8798), SITE_PORT = Number(process.env.E2E_SITE_PORT || 8797);
const API = `http://127.0.0.1:${API_PORT}`, SITE = `http://localhost:${SITE_PORT}`;
const ECOM = process.env.PLATFORM_DIR || resolve(import.meta.dirname, '../../../ecommerce');
const { chromium } = createRequire(resolve(process.env.PLAYWRIGHT_DIR || resolve(ECOM, 'e2e'), 'package.json'))('playwright');

let failures = 0;
const check = (name, cond, extra = '') => { if (cond) console.log(`  ok  ${name}`); else { failures++; console.error(`  FAIL ${name} ${extra}`); } };
const section = (t) => console.log(`\n${t}`);

/* ---------------- the fake platform ---------------- */
const KEY = 'pk_fakeapikeynotsecret', PW = 'Zq7-fake-password-1', TOKEN = 'FAKEVERIFYTOKEN42';
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'X-Publishable-Key, Authorization, Content-Type, Idempotency-Key', 'access-control-allow-methods': 'GET, POST, PUT, DELETE, OPTIONS' };
const PRODUCT = { id: 2, slug: 'rose', title: '玫瑰花束', subtitle: '', description: '', status: 1, images: [], categories: [], skus: [{ id: 21, sku_code: 'R-M', options: { size: 'M' }, price_amount: 1200, currency: 'TWD', stock_qty: 5, is_active: true }] };
const orderOf = (id, over) => ({ id, status: 0, payment_status: 0, fulfillment_status: 0, currency: 'TWD', subtotal_amount: 1200, discount_amount: 0, member_tier_name: null, shipping_fee: 100, total_amount: 1300, created_at: '2027-01-05T08:00:00Z', can_cancel: true, cancel_blocked_reason: null, cancelled_by: null, refund_state: 0,
  items: [{ id: id * 10, product_id: 2, product_title: '玫瑰花束', sku_id: 21, sku_code: 'R-M', options: { size: 'M' }, quantity: 1, price_amount: 1200, currency: 'TWD', line_total: 1200, gift_message: '', status: 0 }], ...over });
const fresh = () => ({
  on: true, verified: false, log: [], next: 10, refresh: new Set(), cancelDelay: 0, cancelDrop: false,
  addresses: [{ id: 1, label: '家裡', recipient_name: '王小明', phone: '0912345678', line1: '台北市中正區測試路 1 號', line2: null, city: '', postal_code: '', country: '', is_default: true },
    { id: 2, label: '公司', recipient_name: '陳大文', phone: '0922333444', line1: '測試大道 200 號', line2: '3 樓之 2', city: '台中市西區', postal_code: '403', country: '', is_default: false }],
  orders: new Map([orderOf(1), orderOf(2, { payment_status: 1 }), orderOf(3, { payment_status: 1, fulfillment_status: 1, can_cancel: false, cancel_blocked_reason: 'shipped' }),
    orderOf(4, { status: 1, payment_status: 1, can_cancel: false, cancel_blocked_reason: 'already_cancelled', refund_state: 1 }),
    orderOf(5, { promo_code: 'SPRING100', promo_discount_amount: 100, discount_amount: 160, member_tier_name: '銀卡', total_amount: 1140 }), orderOf(6)].map((o) => [o.id, o]))
});
let S = fresh();
const acc = () => (S.verified ? 'acc_after' : 'acc_before');   // a verification makes the older access tokens stale
const readBody = (req) => new Promise((r) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => r(b)); });
const fake = http.createServer(async (req, res) => {
  const p = new URL(req.url, API).pathname.replace('/api/v1/site', ''), M = req.method;
  const send = (status, body) => { res.writeHead(status, { 'content-type': 'application/json', ...CORS }); res.end(body === undefined ? '' : JSON.stringify(body)); };
  const err = (status, code, more = {}) => send(status, { error: { code, message: code, ...more } });
  if (M === 'OPTIONS') return send(204);
  if (p === '/pay-ok') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<p>paid</p>'); }
  const raw = await readBody(req), body = raw ? JSON.parse(raw) : {}, bearer = (req.headers.authorization || '').replace('Bearer ', '');
  S.log.push({ M, p, body });
  const count = (re, m) => S.log.filter((l) => re.test(l.p) && (!m || l.M === m)).length;
  if (p === '/products') return send(200, { products: [PRODUCT], total: 1 });
  if (p === '/shipping-methods') return send(200, { shipping_methods: [{ id: 1, name: '宅配', carrier: '黑貓', flat_rate: 100, is_active: true }, { id: 2, name: '超商取貨', carrier: '', flat_rate: 60, is_active: true }] });
  if (p === '/categories') return send(200, { categories: [] });
  const issue = () => { const r = 'ref_' + ++S.next; S.refresh.add(r); return send(200, { access_token: acc(), refresh_token: r, token_type: 'Bearer', expires_in: 900 }); };
  if (p === '/auth/login') return body.password === PW ? issue() : err(401, 'unauthorized');
  if (p === '/auth/refresh') return S.refresh.delete(body.refresh_token) ? issue() : err(401, 'unauthorized');
  if (p === '/auth/logout') return send(204);
  if (p === '/auth/password-reset/request') return send(202, { status: 'received' });
  if (p === '/auth/email-verification/confirm') {
    if (body.token !== TOKEN || S.verified) return err(401, 'invalid_token');
    if (bearer !== acc() && body.password !== PW) return err(403, 'password_confirmation_required');
    S.verified = true; return send(204);
  }
  if (p === '/booking/settings') return send(200, { accepting: true, auto_confirm: true, min_notice_minutes: 60, max_advance_days: 60, slot_step_minutes: 60, cancel_cutoff_hours: 24, reschedule_cutoff_hours: 24, max_reschedules: 2, deposit_refundable: false, policy_text: '', timezone: 'Asia/Taipei' });
  if (p === '/booking/services') return send(200, { services: [{ id: 1, name: '深層保濕護理', description: '約 60 分鐘', duration_minutes: 60, buffer_minutes: 0, price_minor: 1800, deposit_minor: 500, currency: 'TWD', active: true, sort_order: 1 }] });
  if (p === '/booking/staff') return send(200, { staff: [{ id: 2, name: '林美玲', bio: '資深' }] });
  if (/^\/(points|orders|me\/|booking\/me)/.test(p)) { if (bearer !== acc()) return err(401, 'unauthorized'); if (!S.verified) return err(403, 'email_not_verified'); }
  if (p === '/auth/email-verification/resend') return S.on ? send(202, { status: 'received' }) : err(404, 'not_found');
  if (p === '/guest/checkout') {
    if (body.promo_code && S.on && body.promo_code.toUpperCase() !== 'SPRING100') return err(422, 'validation_failed', { details: [{ pointer: '/promo_code', message: 'promo code is not valid' }] });
    const o = orderOf(++S.next, body.promo_code && S.on ? { promo_code: 'SPRING100', promo_discount_amount: 100, discount_amount: 100, total_amount: 1200 } : {});
    S.orders.set(o.id, o);
    return send(201, { order: o, order_access_token: 'tok_' + o.id, token_type: 'Bearer', expires_in: 86400 });
  }
  if (p === '/guest/order/payments') return send(201, { redirect_url: API + '/pay-ok' });
  const g = /^tok_(\d+)$/.exec(bearer);
  const cancel = async (o) => {
    if (S.cancelDelay) await new Promise((r) => setTimeout(r, S.cancelDelay));
    const done = { ...o, status: 1, can_cancel: false, cancel_blocked_reason: 'already_cancelled', cancelled_by: 'customer', refund_state: o.payment_status === 1 ? 1 : 0 };
    S.orders.set(o.id, done);
    if (!S.cancelDrop) return send(200, done);
    // cut off in the middle of the answer (closing without any answer makes the browser itself repeat the request)
    res.writeHead(200, { 'content-type': 'application/json', 'content-length': '500', ...CORS }); res.write('{"id":'); return setTimeout(() => res.destroy(), 50);
  };
  if (p === '/guest/order') return g ? send(200, S.orders.get(+g[1])) : err(401, 'unauthorized');
  if (p === '/guest/order/cancel') return g ? cancel(S.orders.get(+g[1])) : err(401, 'unauthorized');
  if (/^\/me\/addresses/.test(p)) {
    if (!S.on) return err(404, 'not_found');
    if (bearer !== acc()) return err(401, 'unauthorized');
    const id = Number(p.split('/')[3]), cur = S.addresses.find((a) => a.id === id);
    if (M === 'GET') return send(200, { addresses: S.addresses.slice().sort((a, b) => b.is_default - a.is_default || a.id - b.id) });
    if (id && !cur) return err(404, 'not_found');
    if (M === 'DELETE') { S.addresses = S.addresses.filter((a) => a !== cur); if (cur.is_default && S.addresses[0]) S.addresses[0].is_default = true; return send(204); }
    if (body.is_default) S.addresses.forEach((a) => { a.is_default = false; });
    const row = { id: id || ++S.next, label: null, line2: null, ...body, is_default: !!(body.is_default || (cur && cur.is_default)) };
    if (cur) Object.assign(cur, row); else S.addresses.push(row);
    return send(cur ? 200 : 201, row);
  }
  if (bearer !== acc()) return p.startsWith('/me') || p.startsWith('/orders') || p.startsWith('/points') ? err(401, 'unauthorized') : err(404, 'not_found');
  if (p === '/me') return send(200, { id: S.verified ? 7 : 0, email: 'ann@example.test', email_verified: S.verified });
  if (p === '/points') return send(200, { points: 34, level: null });
  if (p === '/orders') return send(200, { orders: [...S.orders.values()], page: 1, page_size: 10, total: S.orders.size });
  const m = /^\/orders\/(\d+)(\/shipments|\/cancel)?$/.exec(p), o = m && S.orders.get(+m[1]);
  if (!o) return err(404, 'not_found');
  if (m[2] === '/shipments') return send(200, { shipments: [] });
  return m[2] === '/cancel' ? cancel(o) : send(200, o);
});
await new Promise((r) => fake.listen(API_PORT, '127.0.0.1', r));
const site = spawn(process.execPath, [resolve(import.meta.dirname, 'serve-storefront.mjs'), String(SITE_PORT)], { env: { ...process.env, E2E_API_BASE_URL: API, E2E_PUBLISHABLE_KEY: KEY, E2E_EXTRA_CONFIG: '{"promoCodes":true}' }, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((r) => site.stdout.once('data', r));

const browser = await chromium.launch();
const SIZES = [[390, 844], [1280, 900]];
async function open([width, height]) {
  const ctx = await browser.newContext({ viewport: { width, height } }), page = await ctx.newPage();
  page.width = width; page.errors = [];
  page.on('pageerror', (e) => page.errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|ERR_CONTENT_LENGTH_MISMATCH/.test(m.text())) page.errors.push(m.text()); });
  await page.addInitScript(() => { window.__csp = []; document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(e.violatedDirective + ' ' + e.blockedURI)); });
  return page;
}
const settle = (page, ms = 350) => page.waitForTimeout(ms);
async function finish(page, name) {
  check(`${name} @${page.width}: no page error, no CSP violation`, !page.errors.length && !(await page.evaluate(() => window.__csp.length)), page.errors.join(' | '));
  await page.context().close();
}
async function hash(page, h) { await page.evaluate((x) => { location.hash = x; }, h); await settle(page); }
async function addRose(page) { await hash(page, '#/product/rose'); await page.locator('[data-act="addCurrent"]:visible').first().click(); await settle(page, 200); }

const MIN = 4.5;   // WCAG AA for text
// Colours in, contrast out. Runs in the page; an element whose text stands on a picture is left out.
const measure = () => {
  const rgb = (c) => { const m = c.match(/[\d.]+/g).map(Number); return [m[0], m[1], m[2], m.length > 3 ? m[3] : 1]; };
  const over = (a, b) => [0, 1, 2].map((i) => a[i] * a[3] + b[i] * (1 - a[3])).concat(1);
  const lum = (c) => { const f = c.slice(0, 3).map((v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * f[0] + 0.7152 * f[1] + 0.0722 * f[2]; };
  return [...document.querySelectorAll('[data-lc]')].map((el) => {
    const layers = []; for (let e = el; e; e = e.parentElement) { const s = getComputedStyle(e); if (s.backgroundImage !== 'none') return null; layers.push(rgb(s.backgroundColor)); if (layers.at(-1)[3] === 1) break; }
    const bg = layers.reverse().reduce((b, l) => over(l, b), [255, 255, 255, 1]), fg = over(rgb(getComputedStyle(el).color), bg), [a, b] = [lum(fg), lum(bg)].sort((x, y) => y - x);
    return { what: `${el.tagName.toLowerCase()}.${el.className || '-'} "${el.textContent.trim().slice(0, 14)}"`, ratio: Math.round((a + 0.05) / (b + 0.05) * 100) / 100 };
  });
};
async function sweep(page, cdp, name) {
  await page.evaluate(() => { let n = 0; document.querySelectorAll('[data-lc]').forEach((e) => e.removeAttribute('data-lc')); for (const e of document.querySelectorAll('a, button')) if (e.offsetParent && e.textContent.trim() && !e.disabled) e.setAttribute('data-lc', ++n); });
  const { root } = await cdp.send('DOM.getDocument', { depth: 0 }), { nodeIds } = await cdp.send('DOM.querySelectorAll', { nodeId: root.nodeId, selector: '[data-lc]' });
  let seen = 0;
  for (const state of [[], ['hover'], ['focus', 'focus-visible'], ['hover', 'focus', 'focus-visible']]) {
    for (const nodeId of nodeIds) await cdp.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: state });
    const all = (await page.evaluate(measure)).filter(Boolean), bad = all.filter((x) => x.ratio < MIN); seen = all.length;
    check(`${name} @${page.width}, ${state.join('+') || 'normal'}: ${all.length} links and buttons readable`, all.length > 0 && !bad.length, [...new Set(bad.map((x) => `${x.what} ${x.ratio}:1`))].join(' | '));
  }
  for (const nodeId of nodeIds) await cdp.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: [] });
  return seen;
}
// 'a class="x y"' and cls('x', cond && 'y') as app.js writes them: all the names together, and the first alone
const source = readFileSync(resolve(import.meta.dirname, '../../public/app.js'), 'utf8');
const CLASSES = new Set(['']);
for (const [, v] of source.matchAll(/<a [^>\n]*?class="([a-z][^"'\n]*)"/g)) CLASSES.add(v);
for (const [, v] of source.matchAll(/<a [^>\n]*?class="' \+ cls\(([^\n]*?)\) \+ '"/g)) { const names = [...v.matchAll(/'([a-z][\w -]*)'(?=\s*(?:,|$))/g)].map((m) => m[1]); CLASSES.add(names[0]); CLASSES.add(names.join(' ')); }
for (const b of ['btn-primary', 'btn-primary auth-btn auth-btn--ghost']) CLASSES.add(b);

try {
  for (const size of SIZES) {
    section(`Pages @${size[0]}`);
    S = fresh(); const page = await open(size), cdp = await page.context().newCDPSession(page); await cdp.send('DOM.enable'); await cdp.send('CSS.enable');
    await page.goto(SITE + '/#/'); await page.addStyleTag({ content: '*, *::before, *::after { transition: none !important; animation: none !important; }' }).catch(() => {});
    await page.evaluate(() => { const s = new CSSStyleSheet(); s.replaceSync('*, *::before, *::after { transition: none !important; animation: none !important; }'); document.adoptedStyleSheets = [s]; });
    await settle(page, 700); page.errors.length = 0; await page.evaluate(() => { window.__csp.length = 0; });   // the style above is refused by the CSP; the sheet object is not
    for (const h of ['#/', '#/shop', '#/product/rose', '#/story', '#/store', '#/favourites', '#/search', '#/cart', '#/login', '#/register', '#/forgot-password', '#/account', '#/order-status', '#/booking', '#/booking/manage', '#/verify-email']) { await hash(page, h); await sweep(page, cdp, h); }
    await addRose(page); await hash(page, '#/checkout'); await sweep(page, cdp, '#/checkout');
    await hash(page, '#/login'); await page.fill('[data-k="auth_email"]', 'ann@example.test'); await page.fill('[data-k="auth_password"]', PW); await page.press('[data-k="auth_password"]', 'Enter'); await settle(page, 700);
    await sweep(page, cdp, 'account, not verified');
    await hash(page, '#/verify-email/' + TOKEN); await sweep(page, cdp, 'verification link'); await page.click('[data-act="verifyNow"]'); await settle(page); await sweep(page, cdp, 'verified');
    // the one that was reported, with a real mouse and a real keyboard
    const link = page.locator('main a.btn-primary, .simple-page a.btn-primary, .auth-actions a.btn-primary').first(), colours = () => link.evaluate((e) => [getComputedStyle(e).color, getComputedStyle(e).backgroundColor]);
    await link.hover(); const [c, b] = await colours(); check(`mouse on the link that looks like a button @${size[0]}: text and background differ`, c !== b, c + ' on ' + b);
    for (const h of ['#/account', '#/account/orders', '#/account/orders/5', '#/account/points', '#/account/addresses']) { await hash(page, h); await settle(page); await sweep(page, cdp, h); }
    section(`Every class list of a link in app.js (${CLASSES.size}) @${size[0]}`);
    await hash(page, '#/store');
    await page.evaluate((list) => { const box = document.createElement('div'); for (const c of list) { const a = document.createElement('a'); a.href = '#/'; a.className = c; a.textContent = 'x ' + c; box.append(a); } document.querySelector('.simple-page, main').append(box); }, [...CLASSES]);
    const n = await sweep(page, cdp, 'class lists'); check('they were all measured', n >= CLASSES.size, String(n));
    await finish(page, 'links');
  }
} catch (e) { failures++; console.error('FAIL (stopped)', e); } finally { await browser.close(); site.kill(); fake.close(); fake.closeAllConnections(); }
console.log(failures ? `\n${failures} FAILED` : '\nall ok');
process.exit(failures ? 1 : 0);
