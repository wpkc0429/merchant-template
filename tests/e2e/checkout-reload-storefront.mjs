#!/usr/bin/env node
// Real-browser test of the checkout attempt that outlives the page: reload, crash, closed tab, two tabs, sign-out in another tab, storage that
// is blocked, full or broken. FAKE API only (no platform stack, no database). Template-only. Same set-up as order-features-storefront.mjs:
//   E2E_OUT=<screenshot dir> node tests/e2e/checkout-reload-storefront.mjs
// What a fake DOM cannot prove is here: real storage shared by real tabs, its events, and pages that are killed during the request.
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';

const API_PORT = Number(process.env.E2E_FAKE_API_PORT || 8798), SITE_PORT = Number(process.env.E2E_SITE_PORT || 8797);
const API = `http://127.0.0.1:${API_PORT}`, SITE = `http://localhost:${SITE_PORT}`;
const OUT = process.env.E2E_OUT || resolve(tmpdir(), 'merchant-template-reload-shots');
const ECOM = process.env.PLATFORM_DIR || resolve(import.meta.dirname, '../../../ecommerce');
mkdirSync(OUT, { recursive: true });
const { chromium } = createRequire(resolve(process.env.PLAYWRIGHT_DIR || resolve(ECOM, 'e2e'), 'package.json'))('playwright');

let failures = 0;
const check = (name, cond, extra = '') => { if (cond) console.log(`  ok  ${name}`); else { failures++; console.error(`  FAIL ${name} ${extra}`); } };
const section = (t) => console.log(`\n${t}`);

/* ---------------- the fake platform ---------------- */
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'X-Publishable-Key, Authorization, Content-Type, Idempotency-Key', 'access-control-allow-methods': 'GET, POST, PUT, DELETE, OPTIONS' };
const PRODUCT = { id: 2, slug: 'rose', title: '玫瑰花束', subtitle: '', description: '', status: 1, images: [], categories: [], skus: [{ id: 21, sku_code: 'R-M', options: { size: 'M' }, price_amount: 1200, currency: 'TWD', stock_qty: 5, is_active: true }] };
let S;
const reset = () => { S = { tries: new Map(), keys: [], next: 10, lost: false, hold: 0, now: '', stock: 5, refresh: new Set() }; };   // hold: ms before the order is made and answered; now: what became of the first order, '' | 'paid' | 'cancelled'
reset();
const readBody = (req) => new Promise((r) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => r(b)); });
const fake = http.createServer(async (req, res) => {
  const p = new URL(req.url, API).pathname.replace('/api/v1/site', '');
  const send = (status, body) => { if (res.destroyed) return; res.writeHead(status, { 'content-type': 'application/json', ...CORS }); res.end(body === undefined ? '' : JSON.stringify(body)); };
  const err = (status, code) => send(status, { error: { code, message: code } });
  if (req.method === 'OPTIONS') return send(204);
  if (p === '/pay-ok') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<p>paid</p>'); }
  const raw = await readBody(req), body = raw ? JSON.parse(raw) : {}, bearer = (req.headers.authorization || '').replace('Bearer ', '');
  if (p === '/products') return send(200, { products: [{ ...PRODUCT, skus: [{ ...PRODUCT.skus[0], stock_qty: S.stock }] }], total: 1 });
  if (p === '/shipping-methods') return send(200, { shipping_methods: [{ id: 1, name: '宅配', carrier: '黑貓', flat_rate: 100, is_active: true }] });
  if (p === '/categories') return send(200, { categories: [] });
  const issue = () => { const r = 'ref_' + ++S.next; S.refresh.add(r); return send(200, { access_token: 'acc_ann', refresh_token: r, token_type: 'Bearer', expires_in: 900 }); };
  if (p === '/auth/login') return issue();
  if (p === '/auth/refresh') return S.refresh.delete(body.refresh_token) ? issue() : err(401, 'unauthorized');
  if (p === '/auth/logout') return send(204);
  if (p === '/me' && bearer === 'acc_ann') return send(200, { id: 7, email: 'ann@example.test' });
  if (p === '/guest/checkout') {
    const key = req.headers['idempotency-key'], seen = S.tries.get(key); S.keys.push(key);
    if (seen && seen.raw !== raw) return err(422, 'idempotency_key_reused');
    if (seen && !seen.id) return err(409, 'idempotency_key_in_progress');
    const row = seen || { raw, id: 0 }, lost = S.lost; S.tries.set(key, row);
    if (S.hold) await new Promise((r) => setTimeout(r, S.hold));
    row.id ||= ++S.next;
    if (!lost) return send(201, { order: { id: row.id, subtotal_amount: 1200, shipping_fee: 100, total_amount: 1300 }, order_access_token: 'tok_' + row.id, token_type: 'Bearer', expires_in: 86400 });
    if (res.destroyed) return undefined;
    res.writeHead(201, { 'content-type': 'application/json', 'content-length': '500', ...CORS }); res.write('{"order":'); return setTimeout(() => res.destroy(), 50);   // cut off in the answer
  }
  if (p === '/guest/order') return send(200, { id: 11, status: S.now === 'cancelled' ? 1 : 0, payment_status: S.now === 'paid' ? 1 : 0, fulfillment_status: 0, currency: 'TWD', subtotal_amount: 1200, shipping_fee: 100, total_amount: 1300, can_cancel: false, items: [{ id: 1, product_id: 2, product_title: '玫瑰花束', sku_id: 21, sku_code: 'R-M', options: { size: 'M' }, quantity: 1, price_amount: 1200, line_total: 1200, gift_message: '' }] });
  if (p === '/guest/order/payments' && S.now && bearer === 'tok_11') return send(409, { error: { code: 'conflict', message: 'conflict', details: { code: S.now === 'paid' ? 'order_not_payable' : 'order_cancelled' } } });
  if (p === '/guest/order/payments') return send(201, { redirect_url: API + '/pay-ok' });
  return err(404, 'not_found');
});
await new Promise((r) => fake.listen(API_PORT, '127.0.0.1', r));
const site = spawn(process.execPath, [resolve(import.meta.dirname, 'serve-storefront.mjs'), String(SITE_PORT)], { env: { ...process.env, E2E_API_BASE_URL: API, E2E_PUBLISHABLE_KEY: 'pk_fakeapikeynotsecret' }, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((r) => site.stdout.once('data', r));

const browser = await chromium.launch();
const settle = (page, ms = 350) => page.waitForTimeout(ms);
const txt = (page, sel = 'body') => page.locator(sel).first().innerText();
const until = async (fn, ms = 5000) => { const t = Date.now(); while (!(await fn())) { if (Date.now() - t > ms) return false; await new Promise((r) => setTimeout(r, 25)); } return true; };
const errors = [];
async function browserOf(size, init) {   // one browser profile: its tabs share the storage
  reset();
  const ctx = await browser.newContext({ viewport: { width: size[0], height: size[1] } });
  if (init) await ctx.addInitScript(init);
  await ctx.addInitScript(() => { document.addEventListener('securitypolicyviolation', (e) => console.error('CSP ' + e.violatedDirective + ' ' + e.blockedURI)); });
  ctx.on('page', (page) => {
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|ERR_CONTENT_LENGTH_MISMATCH/.test(m.text())) errors.push(m.text()); });
  });
  return ctx;
}
const hash = async (page, h) => { await page.evaluate((x) => { location.hash = x; }, h); await settle(page); };
const fill = async (page, name = '王小明') => {
  for (const [k, v] of Object.entries({ name, phone: '0912345678', addr: '台北市中正區測試路 1 號', email: 'g@example.test' })) if (await page.locator(`#f-${k}`).isEditable()) await page.fill(`#f-${k}`, v);
};
async function tab(ctx, { bag = false, name } = {}) {   // a tab that stands in checkout, filled in
  const page = await ctx.newPage(); await page.goto(SITE + '/#/product/rose'); await settle(page, 700);
  if (bag) { await page.locator('[data-act="addCurrent"]:visible').first().click(); await settle(page); }
  await hash(page, '#/checkout'); await fill(page, name); return page;
}
const button = (page) => page.locator('button[form="checkout-form"]').last();
const press = async (page, ms = 500) => { await button(page).click(); await settle(page, ms); };
const status = async (page) => (await page.locator('.submit-status').count() ? txt(page, '.submit-status') : '');
const record = (page) => page.evaluate(() => { const k = Object.keys(localStorage).find((x) => x.startsWith('shopcommerce:checkoutTry:')); const r = k ? JSON.parse(localStorage.getItem(k)) : null; return r && r.at ? r : null; });   // at: 0 = a key that was not sent yet
const paid = async (page) => { await page.waitForURL(API + '/pay-ok', { timeout: 8000 }).catch(() => {}); return page.url() === API + '/pay-ok'; };
const orders = () => [...S.tries.values()].filter((t) => t.id).length, keys = () => new Set(S.keys).size;
async function shot(page, name) {
  const w = page.viewportSize().width, wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check(`${name} @${w}: no sideways scroll`, wide <= 1, `by ${wide}`);
  const said = page.locator('.submit-status'); if (await said.count()) await said.scrollIntoViewIfNeeded();   // an empty bag has no form to say it in
  await page.screenshot({ path: resolve(OUT, `${name}-${w}.png`) });
}
const OPEN = '內容不變再送出一次，不會變成兩筆訂單', MADE = '你在另一個分頁送出的訂單已經成立', PHONE = [390, 844];

try {
  for (const size of [PHONE, [1280, 900]]) {
    section(`Reload and closed tab @${size[0]}`);
    let ctx = await browserOf(size), a = await tab(ctx, { bag: true });
    S.hold = 1500; await press(a, 0); await until(() => S.keys.length === 1);
    const kept = await record(a); check('during the request the record is there: key, two times, flag', kept && Object.keys(kept).sort().join() === 'at,key,last,maybe' && kept.key === S.keys[0], JSON.stringify(kept));
    await a.reload(); await settle(a, 1800); S.hold = 0;
    check('reload during the request: the page says what is known, the contact fields are empty', (await status(a)).includes(OPEN) && await a.inputValue('#f-name') === ''); await shot(a, 'reload-1-open');
    await fill(a); await press(a, 0); check('the same order again: paid, one order, one key', await paid(a) && orders() === 1 && keys() === 1, `${orders()} ${keys()}`);
    await a.goto(SITE + '/#/shop'); await settle(a); check('and nothing is kept', await record(a) === null); await ctx.close();

    ctx = await browserOf(size); a = await tab(ctx, { bag: true }); S.lost = true; await press(a); check('a lost answer', (await status(a)).includes(OPEN)); S.lost = false;
    await a.reload(); await settle(a, 700); await fill(a, '王大明'); await press(a);
    check('after a reload, other content: refused, with the way out', (await status(a)).includes('請先回到商品頁，再進入結帳重新送出') && orders() === 1); await shot(a, 'reload-2-changed');
    await hash(a, '#/shop'); await hash(a, '#/checkout'); check('which works', !(await status(a))); await press(a, 0); check('a new order', await paid(a) && orders() === 2 && keys() === 2); await ctx.close();

    section(`Two tabs @${size[0]}`);
    ctx = await browserOf(size); a = await tab(ctx, { bag: true }); let b = await tab(ctx); S.lost = true; await press(a); S.lost = false;
    await hash(b, '#/shop'); await hash(b, '#/checkout'); check('one after the other: the second goes on with the attempt', (await status(b)).includes(OPEN));
    await press(b, 0); check('it gets the order: one order, one key', await paid(b) && orders() === 1 && keys() === 1); await settle(a);
    check('the first is told, and says nothing uncertain any more', (await txt(a, '#app')).includes(MADE) && !(await txt(a)).includes('還不確定')); await shot(a, 'tabs-1-made'); await ctx.close();
  }

  for (const size of [PHONE, [1280, 900]]) {
    section(`The first order was paid or cancelled before it came back @${size[0]}`);
    const wide = (page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), snap = (page, name) => page.screenshot({ path: resolve(OUT, `${name}-${size[0]}.png`), fullPage: true });
    for (const now of ['paid', 'cancelled']) {
      const ctx = await browserOf(size), a = await tab(ctx, { bag: true }); S.lost = true; await press(a); S.lost = false; S.now = now;
      await a.reload(); await settle(a, 700); await fill(a); await press(a, 900); const t = await txt(a), say = now === 'paid' ? '這張訂單不用再付款。' : '這張訂單已取消，請重新下單。';
      check(`${now}: the order page says so, and nothing about paying`, a.url().endsWith('#/order-status') && t.includes(say) && !/還沒有?付款|打不開付款頁/.test(t), t.slice(0, 200)); check(`${now}: no sideways scroll`, await wide(a) <= 1); await snap(a, 'again-' + now);
      if (now === 'cancelled') {
        await a.locator('[data-act="rebuy"]:visible').click(); await settle(a); check('the goods are back in the bag', (await txt(a)).includes('已把 1 項商品加入購物袋')); check('no sideways scroll', await wide(a) <= 1); await snap(a, 'again-rebuy');
        await a.locator('a[href="#/checkout"]:visible').last().click(); await settle(a); await fill(a); await press(a, 0); check('a genuinely new order', await paid(a) && orders() === 2 && keys() === 2, `${orders()} ${keys()}`);
      }
      await ctx.close();
    }
    const ctx = await browserOf(size), a = await tab(ctx, { bag: true }); S.lost = true; await press(a); S.lost = false; S.stock = 0; await a.reload(); await settle(a, 700); const t = await txt(a);
    check('the last piece: the bag is empty, and the order that may exist is named', t.includes('購物袋是空的') && t.includes('請先查看 email 信箱或會員中心的訂單')); check('the last piece: no sideways scroll', await wide(a) <= 1); await snap(a, 'last-piece'); await ctx.close();
  }

  section('The page is killed during the request, or closed');
  for (const how of ['crash', 'close']) {
    const ctx = await browserOf(PHONE), a = await tab(ctx, { bag: true }); S.hold = 1200; await press(a, 0); await until(() => S.keys.length === 1);
    if (how === 'crash') await a.goto('chrome://crash').catch(() => {}); else await a.close();
    S.hold = 0; await new Promise((r) => setTimeout(r, 1300));
    const b = await tab(ctx); check(`${how}: another tab knows of it`, (await status(b)).includes(OPEN)); await press(b, 0); check(`${how}: one order`, await paid(b) && orders() === 1 && keys() === 1); await ctx.close();
  }

  section('Two tabs at the same time');
  {
    const ctx = await browserOf(PHONE), a = await tab(ctx, { bag: true }), b = await tab(ctx); S.hold = 1500;
    await press(a, 0); await until(() => S.keys.length === 1); await press(b, 400);
    check('both stood in checkout before: the second sends the key of the first and is asked to wait', keys() === 1 && S.keys.length === 2 && (await status(b)).includes('還在處理，請稍等一下再按一次'), await status(b));
    check('one order', await paid(a) && orders() === 1); await settle(b); check('the second is told', (await txt(b, '#app')).includes(MADE)); await ctx.close();
  }
  for (const lag of [0, 5, 15]) {   // before one tab can see what the other wrote
    const ctx = await browserOf(PHONE), a = await tab(ctx, { bag: true }), b = await tab(ctx); S.hold = 600;
    const at = Date.now() + 500, go = (page, t) => page.evaluate((x) => { while (Date.now() < x); document.querySelector('button[form="checkout-form"]').click(); }, t);
    await Promise.all([go(a, at), go(b, at + lag)]); await until(() => S.keys.length === 2); await settle(a, 900);
    check(`${lag} ms apart: one key, one order`, S.keys.length === 2 && keys() === 1 && orders() === 1, `${S.keys.length} ${keys()} ${orders()}`); await ctx.close();
  }

  section('Sign-out');
  for (const where of ['this tab', 'another tab']) {
    const ctx = await browserOf(PHONE), a = await ctx.newPage(); await a.goto(SITE + '/#/product/rose'); await settle(a, 700);
    await a.evaluate(() => window.ShopCommerce.member.login({ email: 'ann@example.test', password: 'fake-pass-1', remember: true })); await settle(a);
    const b = await ctx.newPage(); await b.goto(SITE + '/#/shop'); await settle(b, 700);
    await a.locator('[data-act="addCurrent"]:visible').first().click(); await hash(a, '#/checkout'); await fill(a); S.lost = true; await press(a); S.lost = false;
    check(`${where}: the attempt of a member is kept`, !!(await record(a)) && await b.evaluate(() => window.ShopCommerce.member.status().signedIn));
    await (where === 'this tab' ? a : b).evaluate(() => window.ShopCommerce.member.logout()); await settle(a, 700);
    check(`${where}: signed out: the record and the sentence are gone`, await record(a) === null && !(await txt(a)).includes('還不確定'));
    const left = await a.locator('#checkout-form input').evaluateAll((l) => l.map((e) => e.value)); check(`${where}: nothing typed is left, and the page says why`, left.length >= 5 && left.every((v) => !v) && (await txt(a)).includes('你已經登出，結帳填寫的資料已清除。'), left.join('|')); await shot(a, where === 'this tab' ? 'signed-out-here' : 'signed-out-there');
    await a.reload(); await settle(a, 700); await fill(a); await press(a, 0); check(`${where}: the next person has a key of their own`, await paid(a) && keys() === 2); await ctx.close();
  }

  section('Storage that does not work');
  const blocked = () => { Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('blocked', 'SecurityError'); } }); };
  const full = () => { try { let x = 'x'.repeat(1 << 20); while (x) { try { localStorage.setItem('fill' + Math.random(), x); } catch (e) { x = x.slice(0, x.length >> 1); } } } catch (e) { /* none */ } };   // really full
  for (const [name, init] of [['blocked', blocked], ['full', full]]) {
    const ctx = await browserOf(PHONE, init), a = await tab(ctx, { bag: true }); S.lost = true; await press(a); S.lost = false;
    check(`${name}: the answer is lost`, (await status(a)).includes(OPEN)); if (name === 'full') check('full: nothing could be kept', await record(a) === null);
    await hash(a, '#/shop'); await hash(a, '#/checkout'); await press(a, 0); check(`${name}: the page itself still knows: one order`, await paid(a) && orders() === 1 && keys() === 1, `${orders()} ${keys()}`); await ctx.close();
  }
  for (const [name, raw] of [['broken', '{"key":'], ['expired', JSON.stringify({ key: 'some-old-key', at: Date.now() - 23.5 * 3600e3, maybe: true })]]) {
    const ctx = await browserOf(PHONE); let a = await tab(ctx, { bag: true }); S.lost = true; await press(a); S.lost = false;
    await a.evaluate((x) => localStorage.setItem(Object.keys(localStorage).find((k) => k.startsWith('shopcommerce:checkoutTry:')), x), raw); await a.reload(); await settle(a, 700);
    check(`${name}: counts as nothing`, !(await txt(a)).includes('還不確定')); await fill(a); await press(a, 0); check(`${name}: a key of its own`, await paid(a) && keys() === 2 && !S.keys.includes('some-old-key')); await ctx.close();
  }
  check('no page error, no CSP violation', !errors.length, errors.join(' | '));
} catch (e) { failures++; console.error('FAIL (stopped)', e); } finally { await browser.close(); site.kill(); fake.close(); fake.closeAllConnections(); }
console.log(failures ? `\n${failures} FAILED` : `\nall ok, screenshots in ${OUT}`);
process.exit(failures ? 1 : 0);
