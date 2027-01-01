#!/usr/bin/env node
// Real-browser test of the bag that two tabs share, what it says about changes, the field for the note of a line, and an order link that is
// over, at 390 and 1280. FAKE API only (no platform stack, no database). Template-only. Same set-up as checkout-reload-storefront.mjs:
//   E2E_OUT=<screenshot dir> node tests/e2e/cart-tabs-storefront.mjs
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';

const API_PORT = Number(process.env.E2E_FAKE_API_PORT || 8798), SITE_PORT = Number(process.env.E2E_SITE_PORT || 8797);
const API = `http://127.0.0.1:${API_PORT}`, SITE = `http://localhost:${SITE_PORT}`;
const OUT = process.env.E2E_OUT || resolve(tmpdir(), 'merchant-template-cart-shots');
const ECOM = process.env.PLATFORM_DIR || resolve(import.meta.dirname, '../../../ecommerce');
mkdirSync(OUT, { recursive: true });
const { chromium } = createRequire(resolve(process.env.PLAYWRIGHT_DIR || resolve(ECOM, 'e2e'), 'package.json'))('playwright');

let failures = 0;
const check = (name, cond, extra = '') => { if (cond) console.log(`  ok  ${name}`); else { failures++; console.error(`  FAIL ${name} ${extra}`); } };

/* ---------------- the fake platform ---------------- */
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'X-Publishable-Key, Authorization, Content-Type, Idempotency-Key', 'access-control-allow-methods': 'GET, POST, PUT, DELETE, OPTIONS' };
let S;
const reset = () => { S = { sent: [], price: 1200, stock: 9, hold: null, over: false }; };   // hold: what the answer waits for; over: the platform takes no order token any more
reset();
const product = () => ({ id: 2, slug: 'rose', title: '玫瑰花束', subtitle: '', description: '', status: 1, images: [], categories: [], skus: [['M', 21, S.price], ['L', 22, 1800]].map(([size, id, price]) => ({ id, sku_code: 'R-' + size, options: { size }, price_amount: price, currency: 'TWD', stock_qty: S.stock, is_active: true })) });
const readBody = (req) => new Promise((r) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => r(b)); });
const fake = http.createServer(async (req, res) => {
  const p = new URL(req.url, API).pathname.replace('/api/v1/site', '');
  const send = (status, body) => { if (res.destroyed) return; res.writeHead(status, { 'content-type': 'application/json', ...CORS }); res.end(body === undefined ? '' : JSON.stringify(body)); };
  const err = (status, code) => send(status, { error: { code, message: code } });
  if (req.method === 'OPTIONS') return send(204);
  if (p === '/products') return send(200, { products: [product()], total: 1 });
  if (p === '/shipping-methods') return send(200, { shipping_methods: [{ id: 1, name: '宅配', carrier: '黑貓', flat_rate: 100, is_active: true }] });
  if (p === '/categories') return send(200, { categories: [] });
  if (p === '/guest/checkout') {
    const body = JSON.parse(await readBody(req)); S.sent.push(body.items.map((i) => [i.sku_id, i.quantity, i.gift_message]));
    const sum = body.items.reduce((a, i) => a + i.quantity * (i.sku_id === 21 ? S.price : 1800), 0), how = S.hold ? await S.hold : 'ok';
    if (how === 'lost') { res.writeHead(201, { 'content-type': 'application/json', 'content-length': '500', ...CORS }); res.write('{"order":'); return setTimeout(() => res.destroy(), 50); }   // cut off in the answer: a browser may send again by itself what got no answer at all
    return send(201, { order: { id: 11, subtotal_amount: sum, shipping_fee: 100, total_amount: sum + 100 }, order_access_token: 'tok_11', token_type: 'Bearer', expires_in: 86400 });
  }
  if (/^\/guest\/order/.test(p) && S.over) return err(401, 'unauthorized');
  if (p === '/guest/order/payments') return err(500, 'internal');   // the shopper stays on the page
  return err(404, 'not_found');
});
await new Promise((r) => fake.listen(API_PORT, '127.0.0.1', r));
const site = spawn(process.execPath, [resolve(import.meta.dirname, 'serve-storefront.mjs'), String(SITE_PORT)], { env: { ...process.env, E2E_API_BASE_URL: API, E2E_PUBLISHABLE_KEY: 'pk_fakeapikeynotsecret' }, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((r) => site.stdout.once('data', r));

const browser = await chromium.launch();
const txt = (page, sel = '#app') => page.locator(sel).first().innerText();
const until = async (fn, ms = 5000) => { const t = Date.now(); while (!(await fn())) { if (Date.now() - t > ms) return false; await new Promise((r) => setTimeout(r, 25)); } return true; };
const says = (page, x) => until(async () => (await txt(page)).includes(x));
const errors = [];
const hash = async (page, h) => { await page.evaluate((x) => { location.hash = x; }, h); await page.waitForTimeout(300); };
const bag = (page) => page.evaluate(() => window.ShopCommerce.cart.lines().map((l) => [l.skuId, l.qty, l.msg]));
const add = (page, id, qty = 1, msg = '') => page.evaluate(async ([sku, n, m]) => {   // like the button of the product page
  const { products } = await window.ShopCommerce.loadCatalog(), p = products[0];
  window.ShopCommerce.cart.add(p, p.skus.find((s) => s.id === sku), '', n, m, null); location.hash = '#/'; location.hash = '#/shop';
}, [id, qty, msg]);
const press = async (page, act, a) => { await page.locator(`[data-act="${act}"]${a ? `[data-a="${a}"]` : ''}:visible`).first().click(); await page.waitForTimeout(150); };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
/** Nothing sticks out sideways, the part is inside the window, and what can be pressed in it is at least 24 px high. */
const fits = (page, sel) => page.evaluate((s) => {
  const e = document.querySelector(s), w = document.documentElement.clientWidth; if (!e) return 'missing ' + s;
  const b = e.getBoundingClientRect(); if (document.documentElement.scrollWidth > w) return 'page is wider than the window';
  if (b.left < 0 || b.right > w + 0.5) return `outside: ${b.left} ${b.right}`;
  const low = [...e.querySelectorAll('button,a')].map((x) => [x.textContent, x.getBoundingClientRect().height]).find((x) => x[1] < 24); return low ? 'too low: ' + low.join(' ') : '';
}, sel);
const focused = (page, sel) => page.evaluate((s) => !!document.activeElement && document.activeElement.matches(s), sel);

const ELSE = '購物袋剛才在另一個分頁改過，請再確認內容與金額。', LOST = '你還沒儲存的商品備註沒有保留。', MOVED = '購物袋的內容和剛才送出的不一樣了';
try {
  for (const size of [[390, 844], [1280, 900]]) {
    const at = size[0], phone = at === 390; reset(); console.log(`\n${at}`);
    const ctx = await browser.newContext({ viewport: { width: size[0], height: size[1] }, hasTouch: phone });
    await ctx.addInitScript(() => { document.addEventListener('securitypolicyviolation', (e) => console.error('CSP ' + e.violatedDirective + ' ' + e.blockedURI)); });
    ctx.on('page', (page) => { page.on('pageerror', (e) => errors.push(e.message)); page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|ERR_CONTENT_LENGTH_MISMATCH/.test(m.text())) errors.push(m.text()); }); });
    const tab = async () => { const page = await ctx.newPage(); await page.goto(SITE + '/#/shop'); await until(() => page.evaluate(() => /玫瑰花束/.test(document.body.innerText))); return page; };
    const shot = async (page, name) => { await page.waitForTimeout(400); await page.screenshot({ path: resolve(OUT, `cart-${at}-${name}.png`) }); };   // the bag slides in
    const openBag = async (page) => { if (phone) await hash(page, '#/cart'); else await press(page, 'openCart'); };
    const a = await tab(); await add(a, 21, 1, '生日快樂'); const b = await tab();

    // the field of the note
    await openBag(a); check('the bag offers to change the note', await a.locator('[data-act="noteEdit"]:visible').count() === 1); await press(a, 'noteEdit');
    check('the field has the focus and the text', await focused(a, '[data-k="line-note"]') && await a.inputValue('[data-k="line-note"]') === '生日快樂'); check('the field fits', !(await fits(a, '.line-note')), await fits(a, '.line-note')); await shot(a, 'note-edit');
    await a.fill('[data-k="line-note"]', '結婚週年快樂\n永遠幸福'); await press(a, 'noteSave'); check('saved', same(await bag(a), [[21, 1, '結婚週年快樂\n永遠幸福']])); check('the focus is back on the button', await focused(a, '[data-act="noteEdit"]'));
    check('the other tab has it', await until(async () => same(await bag(b), await bag(a))));
    await press(a, 'noteEdit'); await a.fill('[data-k="line-note"]', '草稿'); await b.evaluate(() => { const c = window.ShopCommerce.cart; c.remove(c.lines()[0].key); }); check('the line goes in the other tab: the text is dropped and that is said', await says(a, LOST) && await a.locator('[data-k="line-note"]').count() === 0); await shot(a, 'note-lost');
    await add(b, 21, 1, '生日快樂'); await until(async () => (await bag(a)).length === 1); await press(a, 'bagNoteOk'); check('read once', !(await txt(a)).includes(LOST) && await a.locator('[data-k="line-note"]').count() === 0);

    // what is not saved goes along to the checkout
    if (!phone && !(await a.locator('.drawer__line').count())) await openBag(a);
    await press(a, 'noteEdit'); await a.fill('[data-k="line-note"]', '給媽媽'); await press(a, 'goCheckout'); check('checkout saves the note', await until(() => a.evaluate(() => location.hash === '#/checkout')) && same(await bag(a), [[21, 1, '給媽媽']]));
    for (const [k, v] of Object.entries({ name: '王小明', phone: '0912345678', addr: '台北市中正區測試路 1 號', email: 'g@example.test' })) await a.fill(`#f-${k}`, v);

    // the note on the checkout, about the other tab
    await add(b, 22); check('checkout says that the other tab changed the bag', await says(a, ELSE) && await says(a, 'NT$3,100')); check('the note fits', !(await fits(a, '[data-bag-note]')), await fits(a, '[data-bag-note]')); check('what was typed is still there', await a.inputValue('#f-name') === '王小明');
    await a.locator('[data-bag-note]').scrollIntoViewIfNeeded(); await shot(a, 'bag-note'); await press(a, 'bagNoteOk'); check('read: gone', !(await txt(a)).includes(ELSE));

    // an order on its way
    let answer; S.hold = new Promise((r) => { answer = r; }); await a.locator('button[form="checkout-form"]').click(); await until(() => S.sent.length === 1);
    check('exactly what was on the screen', same(S.sent[0], [[21, 1, '給媽媽'], [22, 1, '']]), JSON.stringify(S.sent[0]));
    if (!phone) { await openBag(a); check('no note is changed meanwhile', await a.locator('[data-act="noteEdit"]').first().isDisabled()); await press(a, 'closeCart'); }
    await b.evaluate(() => { const c = window.ShopCommerce.cart; c.inc(c.lines()[1].key); }); await until(async () => (await bag(a))[1][1] === 2); answer('lost'); S.hold = null;
    check('no answer and another bag: no promise about the same content', await says(a, MOVED) && !(await txt(a)).includes('內容不變再送出一次')); await a.locator('.submit-status.is-error').scrollIntoViewIfNeeded(); await shot(a, 'moved');
    await b.evaluate(() => { const c = window.ShopCommerce.cart; c.dec(c.lines()[1].key); }); check('the same bag again: the way on is back', await says(a, '內容不變再送出一次'));

    S.hold = new Promise((r) => { answer = r; }); await a.locator('button[form="checkout-form"]').click(); await until(() => S.sent.length === 2); await b.evaluate(() => { const c = window.ShopCommerce.cart; c.setNote(c.lines()[0].key, '改在別的分頁'); }); await add(b, 21, 1, '後來加的'); answer('ok'); S.hold = null;
    check('the order is made', await says(a, '訂單編號 11')); check('it took its lines, also under another note; the later one stays, in both tabs', await until(async () => same(await bag(a), [[21, 1, '後來加的']]) && same(await bag(b), await bag(a))), JSON.stringify(await bag(b)));

    // the price moved since the last visit
    S.price = 1500; await b.reload(); await b.waitForTimeout(500); await openBag(b); check('the bag says which price changed', await says(b, '「玫瑰花束（M）」的價格從 NT$1,200 改為 NT$1,500。')); check('and fits', !(await fits(b, '[data-bag-note]')), await fits(b, '[data-bag-note]')); await shot(b, 'price');

    // the link of the order is over
    S.over = true; await hash(a, '#/order-status'); check('the page says that the link is over', await says(a, '這個訂單連結已經失效。') && await says(a, '登入或註冊會員')); check('with the ways on', await a.locator('[data-link-over] a[href="#/login"]').count() === 1 && await a.locator('[data-link-over] a[href="#/register"]').count() === 1);
    check('it has the focus and fits', await focused(a, '[data-link-over]') && !(await fits(a, '[data-link-over]')), await fits(a, '[data-link-over]')); await shot(a, 'link-over'); await ctx.close();
  }
  check('no page error, no CSP violation', !errors.length, errors.join(' | '));
} catch (e) { failures++; console.error('FAIL (stopped)', e); } finally { await browser.close(); site.kill(); fake.close(); fake.closeAllConnections(); }
console.log(failures ? `\n${failures} FAILED` : `\nall ok, screenshots in ${OUT}`);
process.exit(failures ? 1 : 0);
