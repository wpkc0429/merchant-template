#!/usr/bin/env node
// Real-browser test of the shopper features added on top of the member storefront: discount code, address book, cancelling an order, refund
// progress, an order without an answer, e-mail verification. FAKE API only (no platform stack, no database). Template-only. Same set-up as member-storefront.mjs:
//   E2E_OUT=<screenshot dir> node tests/e2e/order-features-storefront.mjs
// Every screen is opened at 390 and 1280 px (screenshot, no sideways scroll, no CSP violation, no page error); the parts a fake DOM cannot
// prove are here: the native dialog (focus kept inside, Esc, focus returned), the address bar and the history, keyboard only operation.
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';

const API_PORT = Number(process.env.E2E_FAKE_API_PORT || 8798), SITE_PORT = Number(process.env.E2E_SITE_PORT || 8797);
const API = `http://127.0.0.1:${API_PORT}`, SITE = `http://localhost:${SITE_PORT}`;
const OUT = process.env.E2E_OUT || resolve(tmpdir(), 'merchant-template-order-shots');
const ECOM = process.env.PLATFORM_DIR || resolve(import.meta.dirname, '../../../ecommerce');
mkdirSync(OUT, { recursive: true });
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
const TIMEOUT = { status: 1, can_cancel: false, cancel_blocked_reason: 'already_cancelled', cancelled_by: null, cancel_reason_code: 'unpaid_timeout' };
const fresh = () => ({
  on: true, verified: false, log: [], next: 10, refresh: new Set(), cancelDelay: 0, cancelDrop: false, tries: new Map(), lost: false, hold: 0,
  addresses: [{ id: 1, label: '家裡', recipient_name: '王小明', phone: '0912345678', line1: '台北市中正區測試路 1 號', line2: null, city: '', postal_code: '', country: '', is_default: true },
    { id: 2, label: '公司', recipient_name: '陳大文', phone: '0922333444', line1: '測試大道 200 號', line2: '3 樓之 2', city: '台中市西區', postal_code: '403', country: '', is_default: false }],
  orders: new Map([orderOf(1), orderOf(2, { payment_status: 1 }), orderOf(3, { payment_status: 1, fulfillment_status: 1, can_cancel: false, cancel_blocked_reason: 'shipped' }),
    orderOf(4, { status: 1, payment_status: 1, can_cancel: false, cancel_blocked_reason: 'already_cancelled', refund_state: 1 }),
    orderOf(5, { promo_code: 'SPRING100', promo_discount_amount: 100, discount_amount: 160, member_tier_name: '銀卡', total_amount: 1140 }), orderOf(6)].map((o) => [o.id, o]))
});
let S = fresh();
const readBody = (req) => new Promise((r) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => r(b)); });
const fake = http.createServer(async (req, res) => {
  const p = new URL(req.url, API).pathname.replace('/api/v1/site', ''), M = req.method;
  const send = (status, body) => { res.writeHead(status, { 'content-type': 'application/json', ...CORS }); res.end(body === undefined ? '' : JSON.stringify(body)); };
  const err = (status, code, more = {}) => send(status, { error: { code, message: code, ...more } });
  if (M === 'OPTIONS') return send(204);
  if (p === '/pay-ok') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<p>paid</p>'); }
  const raw = await readBody(req), body = raw ? JSON.parse(raw) : {}, bearer = (req.headers.authorization || '').replace('Bearer ', '');
  S.log.push({ M, p, body });
  if (S.down === p) return err(503, 'unavailable');
  const count = (re, m) => S.log.filter((l) => re.test(l.p) && (!m || l.M === m)).length;
  if (p === '/products') return send(200, { products: [S.sold ? { ...PRODUCT, skus: PRODUCT.skus.map((k) => ({ ...k, stock_qty: 0 })) } : PRODUCT], total: 1 });
  if (p === '/shipping-methods') return send(200, { shipping_methods: [{ id: 1, name: '宅配', carrier: '黑貓', flat_rate: 100, is_active: true }, { id: 2, name: '超商取貨', carrier: '', flat_rate: 60, is_active: true }] });
  if (p === '/categories') return send(200, { categories: [] });
  const issue = () => { const r = 'ref_' + ++S.next; S.refresh.add(r); return send(200, { access_token: 'acc_ann', refresh_token: r, token_type: 'Bearer', expires_in: 900 }); };
  if (p === '/auth/login') return body.password === PW ? issue() : err(401, 'unauthorized');
  if (p === '/auth/refresh') return S.refresh.delete(body.refresh_token) ? issue() : err(401, 'unauthorized');
  if (p === '/auth/logout') return send(204);
  if (p === '/auth/email-verification/confirm') { if (!S.on) return err(404, 'not_found'); if (body.token !== TOKEN || S.verified) return err(401, 'invalid_token'); S.verified = true; return send(204); }
  if (p === '/auth/email-verification/resend') return S.on ? send(202, { status: 'received' }) : err(404, 'not_found');
  if (p === '/guest/checkout') {
    if (S.sellOut) { S.sold = true; return err(422, 'validation_failed', { details: [{ pointer: '/items/0', message: 'insufficient stock' }] }); }
    if (body.promo_code && S.on && body.promo_code.toUpperCase() !== 'SPRING100') return err(422, 'validation_failed', { details: [{ pointer: '/promo_code', message: 'promo code is not valid' }] });
    // the platform's Idempotency-Key: the same key with the same body gives the first order back, with another body it is refused
    const key = req.headers['idempotency-key'], seen = S.tries.get(key), answer = async (o) => {
      if (S.hold) await new Promise((r) => setTimeout(r, S.hold));
      if (!S.lost) return send(201, { order: o, order_access_token: 'tok_' + o.id, token_type: 'Bearer', expires_in: 86400 });
      res.writeHead(201, { 'content-type': 'application/json', 'content-length': '500', ...CORS }); res.write('{"order":'); return setTimeout(() => res.destroy(), 50);   // cut off in the answer
    };
    if (seen) return seen.raw === raw ? answer(S.orders.get(seen.id)) : err(422, 'idempotency_key_reused');
    const o = orderOf(++S.next, body.promo_code && S.on ? { promo_code: 'SPRING100', promo_discount_amount: 100, discount_amount: 100, total_amount: 1200 } : {});
    S.orders.set(o.id, o); S.tries.set(key, { raw, id: o.id });
    return answer(o);
  }
  // an order the platform cancelled between the page and the button: 409, and the next read shows it
  const late = (o) => { S.orders.set(o.id, { ...o, ...TIMEOUT }); return err(409, 'conflict', { details: { code: 'order_cancelled' } }); };
  if (p === '/guest/order/payments' && S.late) return late(S.orders.get(+bearer.slice(4)));
  if (p === '/guest/order/payments' && S.payDown) return err(503, 'unavailable');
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
    if (bearer !== 'acc_ann') return err(401, 'unauthorized');
    const id = Number(p.split('/')[3]), cur = S.addresses.find((a) => a.id === id);
    if (M === 'GET') return send(200, { addresses: S.addresses.slice().sort((a, b) => b.is_default - a.is_default || a.id - b.id) });
    if (id && !cur) return err(404, 'not_found');
    if (M === 'DELETE') { S.addresses = S.addresses.filter((a) => a !== cur); if (cur.is_default && S.addresses[0]) S.addresses[0].is_default = true; return send(204); }
    if (body.is_default) S.addresses.forEach((a) => { a.is_default = false; });
    const row = { id: id || ++S.next, label: null, line2: null, ...body, is_default: !!(body.is_default || (cur && cur.is_default)) };
    if (cur) Object.assign(cur, row); else S.addresses.push(row);
    return send(cur ? 200 : 201, row);
  }
  if (bearer !== 'acc_ann') return p.startsWith('/me') || p.startsWith('/orders') || p.startsWith('/points') ? err(401, 'unauthorized') : err(404, 'not_found');
  if (p === '/me') return send(200, { id: 7, email: 'ann@example.test', ...(S.on ? { email_verified: S.verified } : {}) });
  if (p === '/points') return send(200, { points: 34, level: null });
  if (p === '/orders') return send(200, { orders: [...S.orders.values()], page: 1, page_size: 10, total: S.orders.size });
  const m = /^\/orders\/(\d+)(\/shipments|\/cancel|\/payments)?$/.exec(p), o = m && S.orders.get(+m[1]);
  if (!o) return err(404, 'not_found');
  if (m[2] === '/shipments') return send(200, { shipments: [] });
  if (m[2] === '/payments') return S.late ? late(o) : send(201, { redirect_url: API + '/pay-ok' });
  return m[2] === '/cancel' ? cancel(o) : send(200, o);
});
await new Promise((r) => fake.listen(API_PORT, '127.0.0.1', r));
const site = spawn(process.execPath, [resolve(import.meta.dirname, 'serve-storefront.mjs'), String(SITE_PORT)], { env: { ...process.env, E2E_API_BASE_URL: API, E2E_PUBLISHABLE_KEY: KEY, E2E_EXTRA_CONFIG: '{"promoCodes":true}' }, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((r) => site.stdout.once('data', r));

const browser = await chromium.launch();
const sent = (re, M) => S.log.filter((l) => re.test(l.p) && (!M || l.M === M));
const SIZES = [[390, 844], [1280, 900]];
const urls = [];
async function open([width, height]) {
  const ctx = await browser.newContext({ viewport: { width, height } }), page = await ctx.newPage();
  page.width = width; page.errors = [];
  page.on('pageerror', (e) => page.errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|ERR_CONTENT_LENGTH_MISMATCH/.test(m.text())) page.errors.push(m.text()); });
  page.on('request', (r) => urls.push(r.url()));
  await page.addInitScript(() => { window.__csp = []; document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(e.violatedDirective + ' ' + e.blockedURI)); });
  return page;
}
const settle = (page, ms = 350) => page.waitForTimeout(ms);
const txt = (page, sel = 'body') => page.locator(sel).first().innerText();
async function shot(page, name) {
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check(`${name} @${page.width}: no sideways scroll`, wide <= 1, `by ${wide}`);
  // every control on the page can be hit with a finger
  const small = await page.evaluate(() => [...document.querySelectorAll('main button, .simple-page button, .checkout button, .cancel-dialog button, .field-input')].filter((e) => e.offsetParent && e.getBoundingClientRect().height < 40).map((e) => e.outerHTML.slice(0, 80)));
  check(`${name} @${page.width}: controls are at least 40px high`, !small.length, small.join(' | '));
  await page.screenshot({ path: resolve(OUT, `${name}-${page.width}.png`), fullPage: !/dialog/.test(name) });
}
async function finish(page, name) {
  check(`${name} @${page.width}: no page error, no CSP violation`, !page.errors.length && !(await page.evaluate(() => window.__csp.length)), page.errors.join(' | '));
  await page.context().close();
}
async function login(page) {
  await page.goto(SITE + '/#/login'); await page.waitForSelector('[data-k="auth_email"]');
  await page.fill('[data-k="auth_email"]', 'ann@example.test'); await page.fill('[data-k="auth_password"]', PW); await page.press('[data-k="auth_password"]', 'Enter');
  await page.waitForFunction(() => location.hash === '#/account'); await settle(page);   // the sign-in goes to the account page once more after reading the profile
}
async function hash(page, h) { await page.evaluate((x) => { location.hash = x; }, h); await settle(page); }
async function addRose(page) { await hash(page, '#/product/rose'); await page.locator('[data-act="addCurrent"]:visible').first().click(); await settle(page, 200); }
const val = (page, k) => page.inputValue(`#f-${k}`);

try {
  for (const size of SIZES) {
    section(`Discount code @${size[0]}`);
    S = fresh(); let page = await open(size);
    await page.goto(SITE + '/'); await settle(page, 700); await addRose(page); await hash(page, '#/checkout');
    await page.fill('#f-name', '王小明'); await page.fill('#f-phone', '0912345678'); await page.fill('#f-email', 'g@example.test'); await page.fill('#f-addr', '台北市中正區測試路 1 號');
    await page.fill('#f-promo', 'NOPE'); await shot(page, 'promo-1-checkout');
    await page.locator('button[form="checkout-form"]').last().click(); await settle(page);
    check('a refused code: message at the field, which has the focus', (await txt(page, '#e-promo')).includes('目前不能使用') && await page.evaluate(() => document.activeElement.id) === 'f-promo');
    await shot(page, 'promo-2-refused');
    await page.fill('#f-promo', 'spring100'); await page.press('#f-promo', 'Enter'); await settle(page, 500);
    check('accepted: the amounts of the platform, still on the site', (await txt(page)).includes('折扣碼折抵（SPRING100）') && (await txt(page)).includes('NT$1,200') && page.url().startsWith(SITE));
    await shot(page, 'promo-3-review');
    await page.locator('[data-act="payAgain"]').first().click(); await page.waitForURL(API + '/pay-ok');
    check('then the payment page', true);
    await page.context().close();

    section(`What is known about the payment @${size[0]}`);
    S = fresh(); page = await open(size);
    const big = () => page.evaluate(() => [...document.querySelectorAll('.btn-primary:not(.auth-btn--ghost)')].filter((e) => e.offsetParent && e.matches('[data-act="recheckOrder"], [data-act="payAgain"], [data-act="payOrder"], [href="#/order-status"]')).map((e) => e.textContent).join('|'));
    const look = async (pg, name) => { if (pg.width < 1000) await pg.evaluate(() => { const e = document.querySelector('.pay-text, .auth-notice, .order-row'); if (e) e.scrollIntoView({ block: 'center' }); }); await shot(pg, name); };   // the phone page scrolls inside
    await page.goto(SITE + '/'); await settle(page, 700); await addRose(page); await hash(page, '#/checkout');
    await page.fill('#f-name', '王小明'); await page.fill('#f-phone', '0912345678'); await page.fill('#f-email', 'g@example.test'); await page.fill('#f-addr', '台北市中正區測試路 1 號');
    await page.locator('button[form="checkout-form"]').last().click(); await page.waitForURL(API + '/pay-ok');
    await page.goto(SITE + '/'); await settle(page, 700);
    check('back at the address of the site: the order, looking it up first', page.url().endsWith('#/order-status') && await big() === '重新查詢' && (await txt(page)).includes('還沒有收到付款結果。'), await big()); await shot(page, 'pay-1-guest-back');
    await page.focus('[data-act="recheckOrder"]'); await page.keyboard.press('Enter'); await settle(page, 500);
    check('the same answer again: said and focused', (await txt(page, '[data-cancel-note]')).includes('剛剛查過了') && await page.evaluate(() => document.activeElement.hasAttribute('data-cancel-note'))); await look(page, 'pay-2-guest-again');
    for (const o of S.orders.values()) if (o.id > 6) o.payment_status = 1;
    await page.click('[data-act="recheckOrder"]'); await settle(page, 500); check('paid by now: no button to pay', await big() === '' && (await txt(page)).includes('已付款')); await shot(page, 'pay-3-guest-paid');
    await finish(page, 'pay guest');
    S = fresh(); page = await open(size); await login(page); await hash(page, '#/account/orders/1');
    check('member, never sent to the payment page: paying first, with the warning', await big() === '前往付款' && (await txt(page)).includes('如果剛剛付過款，請不要再付一次。'), await big()); await look(page, 'pay-4-member-unpaid');
    await page.click('[data-act="payOrder"]'); await page.waitForURL(API + '/pay-ok'); await page.goBack(); await settle(page, 900);
    check('member, back from the payment page: looking it up first', page.url().endsWith('#/account/orders/1') && await big() === '重新查詢', page.url() + ' ' + await big()); await look(page, 'pay-5-member-back');
    const LATE = { status: 1, can_cancel: false, cancel_blocked_reason: 'already_cancelled' };
    S.orders.set(16, orderOf(16, { ...LATE, refund_state: 1 })); S.orders.set(17, orderOf(17, { payment_status: 1, refund_state: 1 }));
    await hash(page, '#/account/orders/16'); check('paid after it was cancelled: not called unpaid', !(await txt(page)).includes('未付款') && (await txt(page)).includes('已收到這筆訂單的付款，但訂單已經取消。')); await look(page, 'pay-6-member-late');
    await hash(page, '#/account/orders/17'); check('a refund that is owed on an order that stays', (await txt(page)).includes('有款項需要退還，正在處理中。')); await look(page, 'pay-7-member-owed');
    S.orders.set(18, orderOf(18, { ...LATE, refund_state: 1, total_amount: 123456 }));
    for (const h of ['#/account', '#/account/orders']) {   // the state of an order breaks between its two parts, never inside one
      await hash(page, h); await settle(page); const rows = await page.evaluate(() => [...document.querySelectorAll('.order-row')].map((r) => { const e = r.querySelector('.order-row__state'), g = document.createRange(), a = r.querySelector('.order-row__amt').getBoundingClientRect(), b = r.querySelector('.order-row__id').getBoundingClientRect(); g.selectNodeContents(e); return { text: e.textContent, lines: new Set([...g.getClientRects()].map((x) => Math.round(x.top))).size, row: Math.abs(a.top - b.top) < 8 }; }));
      check(`${h}: an owed refund on a cancelled order too, in two lines at most, the amount beside it`, rows.some((r) => r.text === '已取消，退款處理中') && !rows.some((r) => r.lines > 2 || !r.row), JSON.stringify(rows));
    }
    await look(page, 'pay-8-member-list');
    S.down = '/orders/1'; await hash(page, '#/account/orders/1'); const again = page.locator('[data-act="recheckOrder"]'), ring = () => page.evaluate(() => { const e = document.activeElement, b = e.getBoundingClientRect(), up = e.previousElementSibling.getBoundingClientRect(), c = getComputedStyle(e), w = c.outlineStyle === 'none' ? 0 : parseFloat(c.outlineWidth); return { title: e.tagName === 'H1', w, clear: b.top - w - parseFloat(c.outlineOffset) >= up.bottom - 3 }; });   // 3: the line above has that much air under its letters
    await again.focus(); await page.keyboard.press('Enter'); await settle(page, 500); let on = await ring(); check('an order that cannot be read, asked again with the keyboard: a ring round the title that covers nothing', on.title && on.w > 0 && on.clear, JSON.stringify(on)); await shot(page, 'pay-11-member-error');
    await again.click(); await settle(page, 500); on = await ring(); check('with the mouse: no ring', on.title && !on.w, JSON.stringify(on)); S.down = ''; await again.click(); await settle(page, 500); check('and it can be read again', await big() === '重新查詢', await big());
    await finish(page, 'pay member');
    S = fresh(); page = await open(size); await page.goto(SITE + '/'); await settle(page, 700); await addRose(page); await hash(page, '#/checkout');
    await page.fill('#f-name', '王小明'); await page.fill('#f-phone', '0912345678'); await page.fill('#f-email', 'g@example.test'); await page.fill('#f-addr', '台北市中正區測試路 1 號');
    S.sellOut = true; await page.locator('button[form="checkout-form"]').last().click(); await settle(page, 3000);
    check('sold out while it was sent: why is still there after three seconds', page.url().endsWith('#/shop') && (await txt(page, '[data-page-note]')).includes('已售完或下架，訂單沒有送出，請重新挑選。')); await shot(page, 'pay-9-sold-out');
    await page.locator('[data-page-note] button').click(); await settle(page, 200); check('and can be closed', !(await page.locator('[data-page-note]').count()));
    await finish(page, 'pay sold out');
    S = fresh(); page = await open(size); await page.goto(SITE + '/'); await settle(page, 700); await addRose(page); await hash(page, '#/checkout');
    await page.fill('#f-name', '王小明'); await page.fill('#f-phone', '0912345678'); await page.fill('#f-email', 'g@example.test'); await page.fill('#f-addr', '台北市中正區測試路 1 號');
    S.lost = S.payDown = true; await page.locator('button[form="checkout-form"]').last().click(); await settle(page, 500); S.lost = false; await page.locator('button[form="checkout-form"]').last().click(); await settle(page, 600);
    check('an order that may be an old one, no payment page: its state first', await big() === '查看付款狀態' && (await txt(page)).includes('這筆訂單可能已經付過款。'), await big()); await shot(page, 'pay-10-checkout-unsure');
    await page.click('main a[href="#/order-status"], .confirm a[href="#/order-status"]'); await settle(page, 500); check('the same on its page', await big() === '重新查詢', await big()); await finish(page, 'pay unsure');

    section(`Address book @${size[0]}`);
    S = fresh(); page = await open(size); await login(page); await settle(page);
    check('the account page links to it', await page.locator('a[href="#/account/addresses"]').count() === 1);
    await shot(page, 'verify-1-account-notice');
    await hash(page, '#/account/addresses'); await shot(page, 'address-1-list');
    await page.click('[data-act="addrNew"]'); await settle(page, 150);
    check('the form opens with the focus on the first field', await page.evaluate(() => document.activeElement.id) === 'ad-name');
    await page.keyboard.press('Enter'); await settle(page, 150); await shot(page, 'address-2-form-errors');
    await page.fill('#ad-name', '林小美'); await page.fill('#ad-phone', '0933111222'); await page.fill('#ad-line1', '高雄市前金區測試街 9 號'); await page.press('#ad-line1', 'Enter'); await settle(page);
    check('saved with the keyboard, focus on the message', (await txt(page, '[data-addr-notice]')) === '地址已儲存。' && await page.evaluate(() => document.activeElement.hasAttribute('data-addr-notice')));
    await page.locator('[data-act="addrEdit"]').nth(1).click(); await settle(page, 150); await shot(page, 'address-3-form-edit');
    await page.click('[data-act="addrClose"]'); await page.locator('[data-act="addrAsk"]').last().click(); await settle(page, 150); await shot(page, 'address-4-delete');
    await page.click('[data-act="addrDelete"]'); await settle(page);
    check('deleted once', S.addresses.length === 2 && sent(/addresses/, 'DELETE').length === 1);
    await addRose(page); await hash(page, '#/checkout');
    check('checkout: the default address is in the fields', await val(page, 'addr') === '台北市中正區測試路 1 號' && await val(page, 'name') === '王小明');
    await page.focus('#f-saved'); await page.selectOption('#f-saved', '2'); await settle(page, 100);
    check('checkout: another one, with the keyboard focus kept on the list', await val(page, 'addr') === '403 台中市西區測試大道 200 號 3 樓之 2' && await page.evaluate(() => document.activeElement.id) === 'f-saved');
    await shot(page, 'address-5-checkout');
    await page.click('#f-name'); await page.keyboard.press('End'); await page.keyboard.type('先生');
    check('checkout: typing on keeps the caret, and the choice becomes 自己填寫', await val(page, 'name') === '陳大文先生' && await page.inputValue('#f-saved') === '');
    await finish(page, 'address');

    section(`Cancel an order @${size[0]}`);
    S = fresh(); page = await open(size); await login(page);
    await hash(page, '#/account/orders/2'); await shot(page, 'cancel-1-order');
    await page.focus('[data-act="cancelOrder"]'); await page.keyboard.press('Enter'); await page.waitForSelector('dialog.cancel-dialog[open]');
    check('dialog: named, paid text, focus on 返回', (await txt(page, '.cancel-dialog__text')).includes('人工退款') && await page.evaluate(() => document.activeElement.className) === 'cancel-dialog__back');
    await shot(page, 'cancel-2-dialog-paid');
    const inside = []; for (let i = 0; i < 6; i++) { await page.keyboard.press('Tab'); inside.push(await page.evaluate(() => { const a = document.activeElement; return a === document.body || !!a.closest('dialog'); })); }
    check('Tab never reaches the page behind', inside.every(Boolean), String(inside));
    await page.keyboard.press('Escape'); await settle(page, 150);
    check('Esc closes, nothing sent, focus back on 取消訂單', !(await page.locator('dialog').count()) && !sent(/cancel$/).length && await page.evaluate(() => document.activeElement.hasAttribute('data-cancel-btn')));
    S.cancelDelay = 2500;   // a busy machine must still look at the dialog in time
    await page.click('[data-act="cancelOrder"]'); await page.waitForSelector('dialog.cancel-dialog[open]');
    await page.selectOption('#cancel-dialog-reason', 'changed_mind');
    await page.locator('.cancel-dialog__confirm').dblclick(); await settle(page, 150);
    await page.keyboard.press('Escape'); await page.keyboard.press('Escape'); await settle(page, 100);
    check('while it is sent the dialog stays, whatever is pressed', await page.locator('dialog[open]').count() === 1); await shot(page, 'cancel-3-dialog-pending');
    await settle(page, 2800);
    check('one request; refund "to be handled", never "made"', sent(/cancel$/).length === 1 && (await txt(page)).includes('訂單已取消，退款將由本站處理。') && !(await txt(page)).includes('已退回'));
    check('focus on the result', await page.evaluate(() => document.activeElement.hasAttribute('data-cancel-note'))); await shot(page, 'cancel-4-done');
    S.cancelDelay = 0;
    await hash(page, '#/account/orders/3'); check('shipped: the reason instead of the button', (await txt(page)).includes('訂單已出貨，無法取消') && !(await page.locator('[data-act="cancelOrder"]').count())); await shot(page, 'cancel-5-shipped');
    await hash(page, '#/account/orders/4'); check('refund pending banner', (await txt(page)).includes('已取消，退款處理中')); await shot(page, 'cancel-6-refund-pending');
    await hash(page, '#/account/orders/5'); await shot(page, 'promo-4-order-detail');
    S.cancelDrop = true; await hash(page, '#/account/orders/6'); await page.click('[data-act="cancelOrder"]'); await page.click('.cancel-dialog__confirm'); await settle(page, 600);
    check('the answer was lost: read back, not sent twice', sent(/orders\/6\/cancel$/).length === 1 && (await txt(page)).includes('訂單已取消。')); S.cancelDrop = false;
    await hash(page, '#/account/orders/1'); await page.click('[data-act="cancelOrder"]'); await page.waitForSelector('dialog[open]'); await shot(page, 'cancel-7-dialog-unpaid');
    await page.goBack(); await settle(page, 200); check('browser Back closes the question', !(await page.locator('dialog').count()) && S.orders.get(1).status === 0);
    await finish(page, 'cancel member');
    page = await open(size); S.orders.set(77, orderOf(77)); await page.goto(SITE + '/'); await page.evaluate(() => sessionStorage.setItem('shopcommerce:orderAccessToken', 'tok_77'));
    await hash(page, '#/order-status'); await shot(page, 'cancel-8-guest'); await page.click('[data-act="cancelOrder"]'); await page.click('.cancel-dialog__confirm'); await settle(page);
    check('guest: cancelled with the order token', S.orders.get(77).status === 1 && (await txt(page)).includes('訂單已取消。')); await shot(page, 'cancel-9-guest-done');
    S.orders.set(78, orderOf(78)); await hash(page, '#/'); await page.evaluate(() => sessionStorage.setItem('shopcommerce:orderAccessToken', 'tok_78')); await hash(page, '#/order-status');
    S.cancelDelay = 900; await page.click('[data-act="cancelOrder"]'); await page.click('.cancel-dialog__confirm'); await page.goBack(); await page.waitForSelector('[data-page-note]'); await settle(page, 2600); S.cancelDelay = 0;
    check('left while it was sent: told on the other page, still there after a toast is gone, focused', (await txt(page, '[data-page-note]')).includes('訂單 #78：訂單已取消。') && await page.evaluate(() => document.activeElement.hasAttribute('data-page-note')));
    await shot(page, 'cancel-10-note'); await page.click('[data-act="closeNote"]'); check('closed', !(await page.locator('[data-page-note]').count()));
    await finish(page, 'cancel guest');

    const narrow = size[0] === 390 ? [360, 740] : size;   // the smallest phone
    section(`Refund progress, cancelled for not being paid @${narrow[0]}`);
    S = fresh(); page = await open(narrow); await login(page);
    const REFUNDS = [[11, { payment_status: 1, status: 1, can_cancel: false, cancel_blocked_reason: 'already_cancelled', refund_state: 1, refund: { status: 'processing', refunded_amount: null, refunded_on: null } }],
      [12, { payment_status: 1, refund_state: 1, can_cancel: false, cancel_blocked_reason: 'refunding', refund: { status: 'processing', refunded_amount: 300, refunded_on: '2027-01-09' } }],
      [13, { payment_status: 1, status: 1, can_cancel: false, cancel_blocked_reason: 'already_cancelled', refund_state: 2, refund: { status: 'refunded', refunded_amount: 1300, refunded_on: '2027-01-10' } }]];
    for (const [id, over] of REFUNDS) S.orders.set(id, orderOf(id, over));
    S.orders.set(14, orderOf(14, TIMEOUT)); S.orders.set(15, orderOf(15));
    const guestPage = await open(narrow); await guestPage.goto(SITE + '/');
    // the same order, as a member and as a guest
    for (const [who, pg] of [['member', page], ['guest', guestPage]]) {
      const show = async (id) => { if (who === 'member') return hash(pg, '#/account/orders/' + id); await hash(pg, '#/'); await pg.evaluate((x) => sessionStorage.setItem('shopcommerce:orderAccessToken', 'tok_' + x), id); return hash(pg, '#/order-status'); };
      const row = (label) => pg.evaluate((l) => { const r = [...document.querySelectorAll('.account-row')].find((e) => e.firstElementChild.textContent === l); return r ? r.lastElementChild.textContent : null; }, label);
      const rows = async () => [await row('退款狀態'), await row('目前已退金額'), await row('已退金額'), await row('最近退款日期')].join('|');
      await show(11); check(`${who}: refund running, nothing recorded: only the state, once`, await rows() === '退款處理中|||' && (await txt(pg)).split('退款處理中').length === 2, await rows()); await shot(pg, `refund-1-${who}-processing`);
      await show(12); check(`${who}: a part is returned: still running, "so far"`, await rows() === '退款處理中|NT$300||2027-01-09' && !(await txt(pg)).includes('已退款'), await rows()); await shot(pg, `refund-2-${who}-part`);
      await show(13); check(`${who}: returned, with amount and date`, await rows() === '已退款||NT$1,300|2027-01-10', await rows()); await shot(pg, `refund-3-${who}-done`);
      await show(14); check(`${who}: not paid in time: the reason and the way back`, (await txt(pg)).includes('超過付款期限，系統已自動取消') && await pg.locator('main a[href="#/shop"], .simple-page a[href="#/shop"], .auth-notice a[href="#/shop"]').filter({ hasText: '重新選購' }).count() === 1); await shot(pg, `timeout-1-${who}`);
      S.orders.set(15, orderOf(15)); S.late = true; await show(15);
      await pg.focus('[data-act="payOrder"], [data-act="payAgain"]'); await pg.keyboard.press('Enter'); await settle(pg, 500); S.late = false;
      check(`${who}: paid too late: said and focused, the order is shown cancelled, no button to pay`, (await txt(pg, '[data-cancel-note]')).includes('這張訂單已取消，請重新下單。') && await pg.evaluate(() => document.activeElement.hasAttribute('data-cancel-note')) &&
        await row('訂單狀態') === '已取消' && !(await pg.locator('[data-act="payOrder"], [data-act="payAgain"]').count())); await shot(pg, `timeout-2-${who}-pay`);
      const link = pg.locator('.auth-notice a').filter({ hasText: '重新選購' }); check(`${who}: one link, high enough for a finger`, await link.count() === 1 && (await link.boundingBox()).height >= 44);
      await link.click(); await settle(pg); check(`${who}: it opens the products`, new URL(pg.url()).hash === '#/shop');
      await finish(pg, `refund ${who}`);
    }

    section(`An order without an answer @${narrow[0]}`);
    for (const who of ['guest', 'member']) {
      S = fresh(); S.addresses = []; page = await open(narrow); if (who === 'member') await login(page); else await page.goto(SITE + '/'); await settle(page, 700);
      await addRose(page); await hash(page, '#/checkout');
      await page.fill('#f-name', '王小明'); await page.fill('#f-phone', '0912345678'); if (who === 'guest') await page.fill('#f-email', 'g@example.test'); await page.fill('#f-addr', '台北市中正區測試路 1 號');
      const press = async (ms = 500) => { await page.locator('button[form="checkout-form"]').last().click(); await settle(page, ms); }, made = () => S.tries.size;
      S.lost = true; await press(); check(`${who}: the answer was lost, the order exists`, made() === 1 && page.url().endsWith('#/checkout') && (await txt(page, '.submit-status')).includes('還不確定剛才的訂單有沒有成立。內容不變再送出一次，不會變成兩筆訂單') && !(await txt(page)).includes('失敗')); await shot(page, `open-0-${who}-lost`);
      await hash(page, '#/shop'); await page.goBack(); await settle(page);
      check(`${who}: back again: what is known, and the form as it was`, (await txt(page, '.submit-status')).includes('內容不變再送出一次，不會變成兩筆訂單') && await val(page, 'addr') === '台北市中正區測試路 1 號');
      await page.locator('.submit-status').evaluate((e) => e.scrollIntoView({ block: 'center' }));   // at once: the page is drawn again when the message about the bag goes, 2.2 s after it came
      await shot(page, `open-1-${who}-back`);
      S.hold = 1500; await press(200); await hash(page, '#/shop'); await settle(page, 1700); S.hold = 0;
      check(`${who}: no answer while away: said there`, (await txt(page, '[data-page-note]')).includes('請回到結帳，內容不變再送出一次')); await shot(page, `open-2-${who}-note`);
      await page.locator('[data-page-note] a').click(); await settle(page); S.lost = false; S.hold = 1200; await press(200); await hash(page, '#/shop'); await hash(page, '#/checkout');
      check(`${who}: back while it is on its way: it waits, nothing can be sent`, await page.locator('button[form="checkout-form"]').last().isDisabled() && (await txt(page)).includes('送出中，請稍候')); await shot(page, `open-3-${who}-pending`);
      await page.waitForURL(API + '/pay-ok'); check(`${who}: the first order is paid, there is no second`, made() === 1 && sent(/guest\/checkout$/).length === 3); S.hold = 0;
      await page.context().close();
      S = fresh(); S.addresses = []; page = await open(narrow); if (who === 'member') await login(page); else await page.goto(SITE + '/'); await settle(page, 700); await addRose(page); await hash(page, '#/checkout');
      await page.fill('#f-name', '王小明'); await page.fill('#f-phone', '0912345678'); if (who === 'guest') await page.fill('#f-email', 'g@example.test'); await page.fill('#f-addr', '台北市中正區測試路 1 號');
      S.lost = true; await press(); S.lost = false; await hash(page, '#/shop'); await hash(page, '#/checkout'); await page.fill('#f-name', '王大明'); await press();
      check(`${who}: other content is refused, with the way on`, made() === 1 && (await txt(page, '.submit-status')).includes('請先回到商品頁，再進入結帳重新送出')); await shot(page, `open-4-${who}-changed`);
      await hash(page, '#/shop'); await hash(page, '#/checkout'); check(`${who}: which works`, !(await page.locator('.submit-status').count())); await press(100); await page.waitForURL(API + '/pay-ok'); check(`${who}: a new order`, made() === 2);
      await page.context().close();
    }

    section(`E-mail verification @${size[0]}`);
    S = fresh(); page = await open(size); const from = urls.length;
    await page.goto(SITE + '/#/verify-email/' + TOKEN); await settle(page, 700);
    check('opening the link sends nothing', !sent(/confirm$/).length && (await txt(page)).includes('按下面的按鈕，完成 email 驗證。')); await shot(page, 'verify-2a-ask'); await page.focus('[data-act="verifyNow"]'); await page.keyboard.press('Enter'); await settle(page);
    check('done; the token is out of the address bar, the history and the storage', (await txt(page)).includes('已經驗證完成') && page.url() === SITE + '/#/verify-email' &&
      !(await page.evaluate((t) => JSON.stringify([history.state, { ...localStorage }, { ...sessionStorage }, document.documentElement.outerHTML]).includes(t), TOKEN)));
    check('and in no request address', !urls.slice(from).some((u) => new URL(u).pathname.includes(TOKEN) || new URL(u).search.includes(TOKEN))); await shot(page, 'verify-2-done');
    await hash(page, '#/verify-email/USEDTOKEN'); await settle(page); await page.click('[data-act="verifyNow"]'); await settle(page); check('a used link', (await txt(page)).includes('已失效或已使用')); await shot(page, 'verify-3-expired');
    await page.fill('#verify-email', 'ann@example.test'); await page.press('#verify-email', 'Enter'); await settle(page); check('asked for a new one', sent(/resend$/).length === 1); await shot(page, 'verify-4-resent');
    await hash(page, '#/login');
    for (let i = 0; i < 3; i++) { await page.fill('[data-k="auth_email"]', 'ann@example.test'); await page.fill('[data-k="auth_password"]', 'wrong-pass-' + i); await page.press('[data-k="auth_password"]', 'Enter'); await settle(page, 250); }
    check('three wrong passwords: the hint', (await txt(page)).includes('已經連續幾次不正確')); await shot(page, 'login-hint');
    await finish(page, 'verify');

    section(`Everything off on the platform @${size[0]}`);
    S = fresh(); S.on = false; for (const o of S.orders.values()) { delete o.can_cancel; delete o.cancel_blocked_reason; delete o.refund_state; }
    page = await open(size); await login(page); await settle(page);
    let all = await txt(page); for (const h of ['#/account/orders/1', '#/', '#/account', '#/checkout']) { await hash(page, h); all += await txt(page); }
    check('no word about addresses, verification or cancelling', !/收件地址|已存的地址|驗證|取消訂單/.test(all)); check('asked about addresses once', sent(/addresses/).length === 1);
    await page.goto(SITE + '/#/verify-email/' + TOKEN); await settle(page, 700); await page.click('[data-act="verifyNow"]'); await settle(page); check('the verification link ends on the home page', new URL(page.url()).hash === '#/');
    await finish(page, 'off');
  }
} catch (e) { failures++; console.error('FAIL (stopped)', e); } finally { await browser.close(); site.kill(); fake.close(); fake.closeAllConnections(); }
console.log(failures ? `\n${failures} FAILED` : `\nall ok, screenshots in ${OUT}`);
process.exit(failures ? 1 : 0);
