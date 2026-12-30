#!/usr/bin/env node
// Real-browser test of a platform that shows a member's data only after the mailbox was verified. FAKE API only. Template-only. Run:
//   E2E_OUT=<screenshot dir> node tests/e2e/mailbox-proof-storefront.mjs
// Each new screen at 390 and 1280 px: screenshot, no sideways scroll, no CSP violation, no page error; focus and keyboard.
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';

const API_PORT = Number(process.env.E2E_FAKE_API_PORT || 8798), SITE_PORT = Number(process.env.E2E_SITE_PORT || 8797);
const API = `http://127.0.0.1:${API_PORT}`, SITE = `http://localhost:${SITE_PORT}`;
const OUT = process.env.E2E_OUT || resolve(tmpdir(), 'merchant-template-mailbox-shots');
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
  const issue = () => { const r = 'ref_' + ++S.next; S.refresh.add(r); return send(200, { access_token: acc(), refresh_token: r, token_type: 'Bearer', expires_in: S.life || 900 }); };
  if (p === '/auth/login') return body.password === PW ? issue() : err(401, 'unauthorized');
  if (p === '/auth/refresh') return S.refresh.delete(body.refresh_token) ? issue() : err(401, 'unauthorized');
  if (p === '/auth/logout') return send(204);
  if (p === '/auth/password-reset/request') return send(202, { status: 'received' });
  if (p === '/auth/email-verification/confirm') {
    if (body.token !== TOKEN || S.verified) return err(401, 'invalid_token');
    if (S.other ? body.password !== PW + '-ben' : bearer !== acc() && body.password !== PW) return err(403, 'password_confirmation_required');
    if (!S.other) S.verified = true; return send(204);
  }
  if (p === '/booking/settings') return send(200, { accepting: true, auto_confirm: true, min_notice_minutes: 60, max_advance_days: 60, slot_step_minutes: 60, cancel_cutoff_hours: 24, reschedule_cutoff_hours: 24, max_reschedules: 2, deposit_refundable: false, policy_text: '', timezone: 'Asia/Taipei' });
  if (p === '/booking/services') return send(200, { services: [{ id: 1, name: '深層保濕護理', description: '約 60 分鐘', duration_minutes: 60, buffer_minutes: 0, price_minor: 1800, deposit_minor: 500, currency: 'TWD', active: true, sort_order: 1 }] });
  if (p === '/booking/staff') return send(200, { staff: [{ id: 2, name: '林美玲', bio: '資深' }] });
  if (CLOSED.test(p)) { if (bearer !== acc()) return err(401, 'unauthorized'); if (!S.verified) return err(403, 'email_not_verified'); }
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
const val2 = (page) => page.inputValue('[data-k="auth_password"]');
const val = (page, k) => page.inputValue(`#f-${k}`);

const CLOSED = /^\/(points|orders|me\/|booking\/me)/, LINK = SITE + '/#/verify-email/' + TOKEN;
try {
  for (const size of SIZES) {
    section(`Member centre before the mailbox is verified @${size[0]}`);
    S = fresh(); let page = await open(size); await login(page); await addRose(page);
    await hash(page, '#/account');
    check('says what to do', /請先驗證 email/.test(await txt(page)) && /ann@example\.test/.test(await txt(page))); await shot(page, 'mailbox-account');
    const asked = sent(CLOSED).length;
    for (const h of ['#/account/points', '#/account/addresses', '#/account/orders/5', '#/account/orders']) { await hash(page, h); check(`${h}: the same screen, no failure`, /請先驗證 email/.test(await txt(page)) && !/讀取失敗|伺服器/.test(await txt(page))); }
    check('no closed route asked again', sent(CLOSED).length === asked, `${sent(CLOSED).length} instead of ${asked}`);
    await page.locator('[data-act="mailboxCheck"]').focus(); await page.keyboard.press('Enter'); await settle(page);
    check('not yet: said, and focused', /目前還沒有完成驗證/.test(await txt(page)) && await page.evaluate(() => document.activeElement.hasAttribute('data-mailbox-note')));
    await page.setViewportSize({ width: size[0] < 700 ? 1280 : 390, height: size[1] }); await settle(page); await page.setViewportSize({ width: size[0], height: size[1] }); await settle(page);   // two full redraws
    check('a later redraw keeps the focus on the message', await page.evaluate(() => document.activeElement.hasAttribute('data-mailbox-note')));
    await page.locator('form[data-submit="resendVerify"] button').click(); await settle(page); check('resend: which mail to use, and the button is still there', /請用已經收到的最後一封/.test(await txt(page)) && await page.locator('form[data-submit="resendVerify"] button').isVisible());
    await shot(page, 'mailbox-account-resent');
    section(`Checkout and back @${size[0]}`);
    await hash(page, '#/checkout'); check('hint, and the form is there', /可以先完成結帳/.test(await txt(page)) && await page.locator('#f-name').isVisible()); await shot(page, 'mailbox-checkout');
    await page.fill('#f-name', '陳大文'); await page.click('[data-act="mailboxLeave"]'); await settle(page); check('to the verification screen', /請先驗證 email/.test(await txt(page)));
    S.verified = true; await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); await settle(page, 700);
    check('verified elsewhere: back at checkout by itself, the bag and the form kept', new URL(page.url()).hash === '#/checkout' && await val(page, 'name') === '陳大文' && /玫瑰花束/.test(await txt(page)), page.url());
    await finish(page, 'mailbox member');

    section(`The link while signed in @${size[0]}`);
    S = fresh(); page = await open(size); await login(page); await hash(page, '#/account/orders');
    await hash(page, '#/verify-email/' + TOKEN); check('the token is out of the address bar', !page.url().includes(TOKEN));
    await page.click('[data-act="verifyNow"]'); await settle(page); check('done without a password', /驗證完成/.test(await txt(page)) && !(await page.locator('input[type=password]').count())); await shot(page, 'mailbox-verified');
    await page.getByRole('link', { name: '繼續' }).click(); await settle(page, 700); check('on to the orders', /#5/.test(await txt(page)) && new URL(page.url()).hash === '#/account/orders');
    await finish(page, 'mailbox link signed in');

    section(`The link in another browser @${size[0]}`);
    S = fresh(); page = await open(size); await page.goto(LINK); await settle(page, 700); await page.click('[data-act="verifyNow"]'); await settle(page);
    check('asks for the password, focus in the field, 忘記密碼 offered', await page.evaluate(() => document.activeElement.dataset.k === 'auth_password') && await page.locator('a[href="#/forgot-password"]').isVisible()); await shot(page, 'mailbox-password');
    await page.keyboard.type('wrong-password-9'); await page.keyboard.press('Enter'); await settle(page);
    check('refused: true for wrong, missing and locked', /還沒有完成驗證。密碼可能不正確，或需要過一段時間再試。這個連結還可以繼續使用。/.test(await txt(page)) && await val2(page) === ''); await shot(page, 'mailbox-password-refused');
    await page.keyboard.type(PW); await page.keyboard.press('Enter'); await settle(page); check('the same link still works', /驗證完成/.test(await txt(page)));
    await finish(page, 'mailbox link password');

    section(`Signed in as Ann, the link of somebody else @${size[0]}`);
    S = fresh(); S.other = true; page = await open(size); await login(page); await hash(page, '#/verify-email/' + TOKEN); await page.click('[data-act="verifyNow"]'); await settle(page);
    check('says who is signed in and which password is meant', /你目前登入的是 ann@example\.test。請輸入收到這封驗證信的 email 的帳號密碼。/.test(await txt(page)) && await page.getAttribute('[data-k="auth_password"]', 'autocomplete') === 'off'); await shot(page, 'mailbox-other-password');
    await page.fill('[data-k="auth_password"]', PW + '-ben'); await page.keyboard.press('Enter'); await settle(page);
    check('done for the link, nothing claimed for Ann', /這個連結的 email 已經驗證完成。/.test(await txt(page)) && !/你的 email 已經驗證完成/.test(await txt(page))); await shot(page, 'mailbox-other-done');
    await page.getByRole('link', { name: '我的帳號' }).click(); await settle(page); check('Ann still has to verify', /請先驗證 email/.test(await txt(page)) && !/34 點/.test(await txt(page)));
    await finish(page, 'mailbox other');

    section(`Two tabs, "stay signed in" @${size[0]}`);
    S = fresh(); S.life = 30; page = await open(size);   // 30 s: every request renews the session, so each tab finds the token of the other one
    await page.goto(SITE + '/#/login'); await page.waitForSelector('[data-k="auth_email"]'); await page.fill('[data-k="auth_email"]', 'ann@example.test'); await page.fill('[data-k="auth_password"]', PW); await page.locator('input[type=checkbox]').first().check(); await page.press('[data-k="auth_password"]', 'Enter');
    await page.waitForFunction(() => location.hash === '#/account'); await settle(page, 700); await addRose(page); await hash(page, '#/account');
    const two = await page.context().newPage(); two.width = size[0]; await two.goto(SITE + '/#/account'); await settle(two, 900); check('the second tab has the session, and the same screen', /ann@example\.test/.test(await txt(two)) && /請先驗證 email/.test(await txt(two)));
    await page.bringToFront(); await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); await settle(page, 700);
    check('a session renewed by the other tab opens nothing', /請先驗證 email/.test(await txt(page)) && !/讀取失敗/.test(await txt(page)));
    await hash(two, '#/verify-email/' + TOKEN); await two.click('[data-act="verifyNow"]'); await settle(two, 700); check('verified in the second tab, without a password', /你的 email 已經驗證完成。/.test(await txt(two)));
    await page.bringToFront(); await page.click('[data-act="mailboxCheck"]'); await settle(page, 900);
    check('the first tab goes on, the bag is kept', /34 點/.test(await txt(page)) && await page.evaluate(() => window.ShopCommerce.cart.count()) === 1);
    check('the focus is on the heading of the new page, and it is announced', await page.evaluate(() => document.activeElement.tagName === 'H1' && /可以繼續了/.test(document.getElementById('live').textContent)), await page.evaluate(() => document.activeElement.outerHTML.slice(0, 80) + document.getElementById('live').textContent));
    await finish(page, 'mailbox two tabs');

    section(`Forgot password @${size[0]}`);
    S = fresh(); page = await open(size); await page.goto(SITE + '/#/forgot-password'); await settle(page, 700); await page.fill('[data-k="reset_email"]', 'ann@example.test'); await page.keyboard.press('Enter'); await settle(page);
    check('which mail to use', /請用已經收到的最後一封/.test(await txt(page))); await shot(page, 'mailbox-forgot-sent'); await finish(page, 'mailbox forgot');

    section(`Booking @${size[0]}`);
    S = fresh(); page = await open(size); await login(page); await hash(page, '#/booking');
    check('notice with a way to verify', /用會員身分預約，要先驗證 email/.test(await txt(page))); await shot(page, 'mailbox-booking');
    await finish(page, 'mailbox booking');

    section(`Guest @${size[0]}`);
    S = fresh(); page = await open(size); await page.goto(SITE + '/#/'); await settle(page); await addRose(page); let all = ''; for (const h of ['#/checkout', '#/account', '#/booking']) { await hash(page, h); all += await txt(page); }
    check('nothing about verifying for a guest', !/驗證/.test(all)); check('no member route asked', sent(CLOSED).length === 0); await finish(page, 'mailbox guest');
  }
  check('the link token is in no address the browser asked for', !urls.some((u) => u.includes(TOKEN)));
} catch (e) { failures++; console.error('FAIL (stopped)', e); } finally { await browser.close(); site.kill(); fake.close(); fake.closeAllConnections(); }
console.log(failures ? `\n${failures} FAILED` : `\nall ok, screenshots in ${OUT}`);
process.exit(failures ? 1 : 0);
