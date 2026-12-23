#!/usr/bin/env node
// Generic-variants storefront browser test against a FAKE API (no platform stack, no database, nothing shared). Template-only.
// Starts a fake platform API on 127.0.0.1:E2E_FAKE_API_PORT (default 8792) and tests/e2e/serve-storefront.mjs on E2E_SITE_PORT
// (default 8791, with the real CSP), then drives headless Chromium (Playwright from $PLAYWRIGHT_DIR, or the platform checkout's e2e folder).
//
//   E2E_OUT=<screenshot dir> node tests/e2e/variants-storefront.mjs
//
// Covers (v0.6.0): the multi-axis chooser on the product page (desktop and phone), availability of one axis following the other,
// the price range on cards, adding a colour x size variant, the cart showing the options, a cart saved by v0.5.1 still working,
// checkout sending only sku_id / quantity / gift_message, the order screen showing the options of the order snapshot (and nothing for
// an old order whose options are null), hostile option values shown as text, an axis without a label shown with its raw key, no CSP error.
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';

const API_PORT = Number(process.env.E2E_FAKE_API_PORT || 8792), SITE_PORT = Number(process.env.E2E_SITE_PORT || 8791);
const API = `http://127.0.0.1:${API_PORT}`, SITE = `http://localhost:${SITE_PORT}`;
const OUT = process.env.E2E_OUT || resolve(tmpdir(), 'merchant-template-variants-shots');
const ECOM = process.env.PLATFORM_DIR || resolve(import.meta.dirname, '../../../ecommerce');
mkdirSync(OUT, { recursive: true });
const { chromium } = createRequire(resolve(process.env.PLAYWRIGHT_DIR || resolve(ECOM, 'e2e'), 'package.json'))('playwright');

let failures = 0;
const check = (name, cond, extra = '') => { if (cond) console.log(`  ok  ${name}`); else { failures++; console.error(`  FAIL ${name} ${extra}`); } return Boolean(cond); };
const section = (t) => console.log(`\n${t}`);

/* ---------------- the fake platform ---------------- */
const KEY = 'pk_fakeapikeynotsecret';
const HOSTILE = '<img src=x onerror="window.__pwn=1">';
let nextSku = 100;
const sku = (options, price, stock = 5, extra = {}) => ({ id: nextSku++, sku_code: 'S' + nextSku, options, price_amount: price, currency: 'TWD', stock_qty: stock, is_active: true, ...extra });
const product = (id, slug, title, skus) => ({ id, slug, title, subtitle: '', description: title + ' 說明', status: 1, images: [], categories: [], skus });
const TEE = product(1, 'tee', 'T 恤', [sku({ color: '紅', size: 'M' }, 800), sku({ color: '紅', size: 'L' }, 900, 0), sku({ color: '藍', size: 'M' }, 800), sku({ color: '藍', size: 'L' }, 900)]);
const ROSE = product(2, 'rose', '玫瑰', [sku({ size: 'S' }, 1000), sku({ size: 'M' }, 1200), sku({ size: 'L' }, 1500)]);
const MUG = product(3, 'mug', '馬克杯', [sku({}, 350)]);
const BOX = product(4, 'box', '木盒', [sku({ finish: '橡木' }, 500), sku({ finish: '胡桃木' }, 600)]);
const EVIL = product(5, 'evil', '敵意商品', [sku({ color: HOSTILE }, 100), sku({ color: '<script>window.__pwn=2</script>' }, 100)]);
const PRODUCTS = [TEE, ROSE, MUG, BOX, EVIL];
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'X-Publishable-Key, Authorization, Content-Type, Idempotency-Key', 'access-control-allow-methods': 'GET, POST, OPTIONS' };
const S = { checkouts: [] };

const readBody = (req) => new Promise((r) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => r(b)); });
const fake = http.createServer(async (req, res) => {
  const u = new URL(req.url, API);
  const send = (status, body) => { res.writeHead(status, { 'content-type': 'application/json', ...CORS }); res.end(body === undefined ? '' : JSON.stringify(body)); };
  if (req.method === 'OPTIONS') return send(204);
  if (u.pathname === '/__checkouts') return send(200, S.checkouts);
  if (req.headers['x-publishable-key'] !== KEY) return send(404, { error: 'unknown_publishable_key' });
  if (u.pathname === '/api/v1/site/products') return send(200, { products: PRODUCTS, total: PRODUCTS.length });
  if (u.pathname === '/api/v1/site/shipping-methods') return send(200, { shipping_methods: [{ id: 1, name: '宅配', fee: 100, free_threshold: null }] });
  if (u.pathname === '/api/v1/site/categories') return send(200, { categories: [] });
  if (u.pathname.startsWith('/api/v1/site/content')) return send(503, { error: 'unavailable' });
  if (u.pathname === '/api/v1/site/guest/checkout' && req.method === 'POST') {
    const body = JSON.parse(await readBody(req));
    S.checkouts.push(body);
    return send(201, { order: { id: 7, subtotal_amount: 1700, shipping_fee: 100, total_amount: 1800 }, order_access_token: 'tok-order-7' });
  }
  if (u.pathname === '/api/v1/site/guest/order') {
    if (req.headers.authorization !== 'Bearer tok-order-7') return send(401, { error: { code: 'unauthorized' } });
    const item = (id, title, options, qty, price) => ({ id, product_id: id, product_title: title, sku_id: id, sku_code: 'X' + id, options, quantity: qty, price_amount: price, currency: 'TWD', line_total: price * qty, gift_message: '', shipped_quantity: 0 });
    return send(200, { id: 7, payment_status: 0, fulfillment_status: 0, total_amount: 1800, items: [
      item(1, 'T 恤', { color: '藍', size: 'L' }, 1, 900),
      item(2, '舊訂單商品', null, 1, 800),
      item(3, '馬克杯', {}, 1, 350),
      item(4, '木盒', { finish: HOSTILE }, 1, 500)
    ] });
  }
  return send(404, { error: 'not_found' });
});
await new Promise((r) => fake.listen(API_PORT, '127.0.0.1', r));

const site = spawn(process.execPath, [resolve(import.meta.dirname, 'serve-storefront.mjs'), String(SITE_PORT)], { env: { ...process.env, E2E_API_BASE_URL: API, E2E_PUBLISHABLE_KEY: KEY }, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((r) => site.stdout.once('data', r));
const stop = async () => { site.kill(); await new Promise((r) => fake.close(r)); };

// the cart key the core derives from the publishable key (FNV-1a, base 36; cart.js multiplies as a float, not with Math.imul)
const cartKey = (() => { let h = 0x811c9dc5; for (const ch of KEY) { h ^= ch.charCodeAt(0); h = (h * 0x01000193) >>> 0; } return 'shopcommerce:cart:' + h.toString(36); })();
// a cart exactly as v0.5.1 wrote it (no options, no variant)
const LEGACY = [{ key: `${ROSE.skus[1].id}::`, skuId: ROSE.skus[1].id, productId: 2, slug: 'rose', name: '玫瑰', img: null, size: 'M', unitPrice: 1200, qty: 1, msg: '', max: 5 }];

const browser = await chromium.launch();
async function open(width = 1280, height = 900, storage = null) {
  const ctx = await browser.newContext({ viewport: { width, height } });
  const page = await ctx.newPage();
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/503|Failed to load resource/.test(m.text())) page.errors.push(m.text()); });
  if (storage) await page.addInitScript(([k, v]) => { if (!sessionStorage.getItem('__seeded')) { localStorage.setItem(k, v); sessionStorage.setItem('__seeded', '1'); } }, [cartKey, JSON.stringify(storage)]);
  return { ctx, page };
}
const settle = (page, ms = 500) => page.waitForTimeout(ms);
const chips = (page) => page.$$eval('.size-btn', (els) => els.map((e) => ({ t: e.textContent, on: e.classList.contains('is-on'), dis: e.disabled })));
const caps = (page) => page.$$eval('.field-cap', (els) => els.map((e) => e.textContent).filter((t) => !t.startsWith('商品備註')));
const savedCart = (page) => page.evaluate((k) => JSON.parse(localStorage.getItem(k) || '[]'), cartKey);

try {
  section('1. Cards: price range for a product whose SKUs differ in price');
  let { ctx, page } = await open();
  await page.goto(SITE + '/#/shop'); await page.waitForSelector('.card__price'); await settle(page);
  const prices = await page.$$eval('.hm-card', (cs) => Object.fromEntries(cs.map((c) => [c.querySelector('.card__name').textContent, c.querySelector('.card__price').textContent])));
  check('a product with different SKU prices shows "from" the lowest sellable price', prices['T 恤'] === 'NT$800 起', JSON.stringify(prices));
  check('the size-only product shows its lowest price with "from"', prices['玫瑰'] === 'NT$1,000 起', JSON.stringify(prices));
  check('single-price products show the plain price', prices['馬克杯'] === 'NT$350' && prices['木盒'] === undefined || prices['木盒'] === 'NT$500 起', JSON.stringify(prices));
  check('products with equal prices have no "from"', prices['敵意商品'] === 'NT$100', JSON.stringify(prices));
  // a card never guesses a size or a colour: it only leads to the product page, where the choice is made
  check('no card adds to the bag by itself', (await page.locator('[data-act="quickAdd"]').count()) === 0);
  await page.locator('.hm-card a[href="#/product/tee"]').first().click(); await settle(page, 300);
  check('a card opens its product and adds nothing', page.url().endsWith('#/product/tee') && (await savedCart(page)).length === 0, page.url());
  await ctx.close();

  section('2. Product page: two axes (desktop)');
  ({ ctx, page } = await open());
  await page.goto(SITE + '/#/product/tee'); await page.waitForSelector('.size-btn'); await settle(page, 300);
  check('one group per axis, size first, with the labels from content.js optionLabels', JSON.stringify(await caps(page)) === JSON.stringify(['尺寸', '顏色']), JSON.stringify(await caps(page)));
  let c = await chips(page);
  check('default selection is M and the first colour; L is sold out for 紅', c.length === 4 && c[0].t === 'M · 標準' && c[0].on && c[1].t.startsWith('L · 加大') && c[1].dis && c[1].t.includes('售完') && c[2].t === '紅' && c[2].on && c[3].t === '藍' && !c[3].dis, JSON.stringify(c));
  check('price follows the selected SKU', (await page.textContent('.pdp__price')) === 'NT$800');
  await page.click('[data-act="setOpt"][data-a="1.1"]'); await settle(page, 200);   // colour 藍
  c = await chips(page);
  check('choosing 藍 makes L available and keeps M selected', c[0].on && !c[1].dis && c[3].on, JSON.stringify(c));
  await page.click('[data-act="setOpt"][data-a="0.1"]'); await settle(page, 200);   // size L
  c = await chips(page);
  check('choosing L (with 藍) selects it, disables the 紅 that has no L, and updates the price', c[1].on && c[2].dis && c[3].on && (await page.textContent('.pdp__price')) === 'NT$900', JSON.stringify(c));
  await page.screenshot({ path: resolve(OUT, 'variants-pdp-1280.png'), fullPage: true });
  await page.click('[data-act="addCurrent"]:visible'); await settle(page, 300);
  const cart = await savedCart(page);
  check('the cart line carries options, variant, and size equal to variant', cart.length === 1 && cart[0].options.color === '藍' && cart[0].options.size === 'L' && cart[0].variant === 'L / 藍' && cart[0].size === cart[0].variant && cart[0].unitPrice === 900, JSON.stringify(cart));
  check('the cart drawer shows the localised option text and the price', /L · 加大 \/ 藍 · NT\$900/.test(await page.textContent('.drawer__meta')), await page.textContent('.drawer__meta'));
  await page.click('[data-act="closeCart"]'); await settle(page, 200);
  await page.click('[data-act="setOpt"][data-a="1.1"]'); await settle(page, 100);   // still 藍 (selected): same SKU again merges
  await page.click('[data-act="addCurrent"]:visible'); await settle(page, 300);
  const c2 = await savedCart(page);
  check('adding the same variant again merges into one line', c2.length === 1 && c2[0].qty === 2, JSON.stringify(c2));
  check('no page or CSP errors', page.errors.length === 0, page.errors.join(' | '));
  await ctx.close();

  section('3. Other shapes: size-only, no options, an axis without a label, hostile values');
  ({ ctx, page } = await open());
  await page.goto(SITE + '/#/product/rose'); await page.waitForSelector('.size-btn'); await settle(page, 200);
  c = await chips(page);
  check('size-only product: S / M / L chips as in v0.5.1, M selected', JSON.stringify(c.map((x) => x.t)) === JSON.stringify(['S · 小', 'M · 標準', 'L · 加大']) && c[1].on, JSON.stringify(c));
  await page.goto(SITE + '/#/product/mug'); await page.waitForSelector('.pdp__price'); await settle(page, 200);
  check('a single SKU without options: no chooser, can be added', (await chips(page)).length === 0 && !(await page.isDisabled('[data-act="addCurrent"]:visible')));
  await page.click('[data-act="addCurrent"]:visible'); await settle(page, 300);
  const mug = (await savedCart(page)).find((l) => l.name === '馬克杯');
  check('its cart line has empty options and an empty variant', mug && Object.keys(mug.options).length === 0 && mug.variant === '' && mug.size === '', JSON.stringify(mug));
  check('an empty variant leaves no dangling separator in the cart meta', (await page.textContent('.drawer__meta')).split('\n').join('').trim().startsWith('NT$') || (await page.$$eval('.drawer__meta', (e) => e.map((x) => x.textContent))).some((t) => t === 'NT$350'), JSON.stringify(await page.$$eval('.drawer__meta', (e) => e.map((x) => x.textContent))));
  await page.goto(SITE + '/#/product/box'); await page.waitForSelector('.size-btn'); await settle(page, 200);
  check('an axis with no label in content.js is shown with its raw key; its values as they are', JSON.stringify(await caps(page)) === JSON.stringify(['finish']) && JSON.stringify((await chips(page)).map((x) => x.t)) === JSON.stringify(['橡木', '胡桃木']), JSON.stringify(await caps(page)));
  await page.goto(SITE + '/#/product/evil'); await page.waitForSelector('.size-btn'); await settle(page, 200);
  check('hostile option values are shown as text: no element, no script', await page.evaluate(() => window.__pwn === undefined && !document.querySelector('#app img[src="x"], #app .size-btn img, #app .size-btn script')));
  check('the hostile value is visible as literal text', (await page.textContent('.size-row')).includes('<img src=x'));
  await page.click('[data-act="addCurrent"]:visible'); await settle(page, 300);
  check('the cart drawer shows the hostile value as text too', await page.evaluate(() => window.__pwn === undefined && !document.querySelector('.drawer img, .drawer script')) && (await page.textContent('.drawer')).includes('<img src=x'));
  check('no page or CSP errors', page.errors.length === 0, page.errors.join(' | '));
  await ctx.close();

  section('4. A cart saved by v0.5.1 still works, and gains options after the catalogue loads');
  ({ ctx, page } = await open(1280, 900, LEGACY));
  await page.goto(SITE + '/#/shop'); await page.waitForSelector('.card__price'); await settle(page, 600);
  const leg = await savedCart(page);
  check('the legacy line survived the catalogue reconcile and gained options / variant', leg.length === 1 && leg[0].options && leg[0].options.size === 'M' && leg[0].variant === 'M' && leg[0].size === 'M', JSON.stringify(leg));
  await page.click('[data-act="openCart"], .cart-btn, [data-act="toggleCart"]').catch(() => {});
  await page.goto(SITE + '/#/checkout'); await page.waitForSelector('.summary__meta'); await settle(page, 200);
  check('the checkout summary shows it', /M · 標準 · NT\$1,200/.test(await page.textContent('.summary__meta')), await page.textContent('.summary__meta'));
  await ctx.close();

  section('5. Checkout sends only sku_id / quantity / gift_message; the order screen shows the option snapshot');
  ({ ctx, page } = await open());
  await page.goto(SITE + '/#/product/tee'); await page.waitForSelector('.size-btn');
  await page.click('[data-act="setOpt"][data-a="1.1"]'); await page.click('[data-act="setOpt"][data-a="0.1"]'); await page.fill('.card-msg', '送到前先打電話 <b>x</b>'); await page.click('[data-act="addCurrent"]:visible'); await settle(page, 300);
  check('the cart drawer shows what the shopper wrote, as text', (await page.textContent('.drawer__note')).includes('送到前先打電話 <b>x</b>') && (await page.locator('.drawer__note b').count()) === 0, await page.textContent('.drawer__note'));
  check('adding says so', (await page.locator('.toast').count()) === 1);
  await page.goto(SITE + '/#/checkout'); await page.waitForSelector('#f-name');
  check('the message does not follow into the checkout, where it would cover the form', (await page.locator('.toast').count()) === 0);
  const placed = await page.evaluate(async () => {
    const r = await window.ShopCommerce.checkout.placeOrder({ key: 'k-1', form: { email: 'a@b.test', name: '王', phone: '0912', addr: '台北', date: '' }, shipId: 1 });
    return { kind: r.kind };
  });
  const sent = await (await fetch(`${API}/__checkouts`)).json();
  check('the order is created', placed.kind === 'created', JSON.stringify(placed));
  check('items carry exactly sku_id, quantity and gift_message (no options, no label, no price)', sent.length === 1 && sent[0].items.length === 1 && JSON.stringify(Object.keys(sent[0].items[0]).sort()) === JSON.stringify(['gift_message', 'quantity', 'sku_id']), JSON.stringify(sent));
  await page.goto(SITE + '/#/product/tee'); await page.waitForSelector('.size-btn'); await page.click('[data-act="addCurrent"]:visible'); await settle(page, 300);
  check('more can be added while there is stock', await page.isEnabled('.drawer [data-act="lineInc"]'));
  for (let i = 0; i < 60 && await page.isEnabled('.drawer [data-act="lineInc"]'); i++) await page.click('.drawer [data-act="lineInc"]');
  { const l = (await savedCart(page))[0]; check('at the end of the stock the button stops', l.qty === l.max && !(await page.isEnabled('.drawer [data-act="lineInc"]')), JSON.stringify(l)); }
  await page.goto(SITE + '/#/order-status'); await page.waitForSelector('.order-item'); await settle(page, 200);
  const items = await page.$$eval('.order-item', (els) => els.map((e) => ({ name: e.querySelector('.order-item__name').textContent, opt: (e.querySelector('.order-item__opt') || {}).textContent || null })));
  check('the order screen lists each item with its options (size first, localised)', items[0].name === 'T 恤' && items[0].opt === 'L · 加大 / 藍', JSON.stringify(items));
  check('an old order whose options are null shows no option text, and so does an empty {}', items[1].opt === null && items[2].opt === null, JSON.stringify(items));
  check('an axis without a label shows its raw value (hostile text stays text)', items[3].opt && items[3].opt.includes('<img src=x') && await page.evaluate(() => window.__pwn === undefined && !document.querySelector('.order-items img')), JSON.stringify(items[3]));
  await page.screenshot({ path: resolve(OUT, 'variants-order-1280.png'), fullPage: true });
  check('no page or CSP errors', page.errors.length === 0, page.errors.join(' | '));
  await ctx.close();

  section('6. Phone layout');
  ({ ctx, page } = await open(390, 800));
  await page.goto(SITE + '/#/product/tee'); await page.waitForSelector('.size-btn'); await settle(page, 300);
  check('phone: one group per axis with its caption', JSON.stringify(await caps(page)) === JSON.stringify(['尺寸', '顏色']), JSON.stringify(await caps(page)));
  c = await chips(page);
  check('phone: same default and availability as on the desktop', c.length === 4 && c[0].on && c[1].dis && c[2].on, JSON.stringify(c));
  await page.click('[data-act="setOpt"][data-a="1.1"]'); await settle(page, 200);
  check('phone: choosing a colour works', (await chips(page))[3].on);
  check('no horizontal overflow at 390px', await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  await page.screenshot({ path: resolve(OUT, 'variants-pdp-390.png'), fullPage: true });
  await page.click('[data-act="addCurrent"]:visible'); await settle(page, 300);
  const mc = await savedCart(page);
  check('phone: add to cart stores the variant', mc.length === 1 && mc[0].variant === 'M / 藍', JSON.stringify(mc));
  await page.goto(SITE + '/#/cart'); await page.waitForSelector('.m-cart__meta'); await settle(page, 200);
  check('phone: the cart shows the options', /M · 標準 \/ 藍/.test(await page.textContent('.m-cart__meta')), await page.textContent('.m-cart__meta'));
  check('no page or CSP errors', page.errors.length === 0, page.errors.join(' | '));
  await ctx.close();
} finally {
  await browser.close();
  await stop();
}
console.log(failures ? `\n${failures} FAILED` : '\nall variants-storefront checks passed');
process.exit(failures ? 1 : 0);
