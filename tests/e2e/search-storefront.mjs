#!/usr/bin/env node
// Search storefront browser test against a FAKE API (no platform stack, no database, nothing shared). Template-only.
// Starts a fake platform API on 127.0.0.1:E2E_FAKE_API_PORT (default 8796) and tests/e2e/serve-storefront.mjs on E2E_SITE_PORT
// (default 8795, with the real CSP), then drives headless Chromium (Playwright from $PLAYWRIGHT_DIR, or the platform checkout's e2e folder).
//
//   E2E_OUT=<screenshot dir> node tests/e2e/search-storefront.mjs
//
// Covers (v0.7.0): the header entry (desktop and phone), the 300 ms debounce (one request per pause, address replaced, not stacked), out-of-order
// answers, every filter and the exact query it sends (same-SKU semantics live in the fake like on the platform), price validation, pagination,
// the hash as the shareable state (Back button, tampered parameters cleaned), a platform that does not confirm the search (no X-Search-Applied
// header, header not exposed to the browser, a 500) -> clearly labelled fallback and never an unfiltered list as results, offline + retry,
// hostile search text and option values shown as text, no CSP error, no sideways scroll at 390 px.
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';

const API_PORT = Number(process.env.E2E_FAKE_API_PORT || 8796), SITE_PORT = Number(process.env.E2E_SITE_PORT || 8795);
const API = `http://127.0.0.1:${API_PORT}`, SITE = `http://localhost:${SITE_PORT}`;
const OUT = process.env.E2E_OUT || resolve(tmpdir(), 'merchant-template-search-shots');
const ECOM = process.env.PLATFORM_DIR || resolve(import.meta.dirname, '../../../ecommerce');
mkdirSync(OUT, { recursive: true });
const { chromium } = createRequire(resolve(process.env.PLAYWRIGHT_DIR || resolve(ECOM, 'e2e'), 'package.json'))('playwright');

let failures = 0;
const check = (name, cond, extra = '') => { if (cond) console.log(`  ok  ${name}`); else { failures++; console.error(`  FAIL ${name} ${extra}`); } return Boolean(cond); };
const section = (t) => console.log(`\n${t}`);

/* ---------------- the fake platform (searches like the real one: terms ANDed over title/subtitle/description/category/sku code/option values) ---------------- */
const KEY = 'pk_fakeapikeynotsecret';
const HOSTILE = '<img src=x onerror="window.__pwn=1">';
let nextSku = 100;
const sku = (options, price, stock = 5, extra = {}) => ({ id: nextSku++, sku_code: 'S' + nextSku, options, price_amount: price, currency: 'TWD', stock_qty: stock, is_active: true, ...extra });
const CATS = { tops: { id: 1, name: '上衣', slug: 'tops' }, dresses: { id: 2, name: '洋裝', slug: 'dresses' }, goods: { id: 3, name: '雜貨', slug: 'goods' } };
const product = (id, slug, title, cat, skus, extra = {}) => ({ id, slug, title, subtitle: '', description: title + ' 說明', status: 1, images: [], categories: [CATS[cat]], skus, ...extra });
const PRODUCTS = [
  product(1, 'tee', 'T 恤', 'tops', [sku({ color: '紅', size: 'M' }, 800), sku({ color: '紅', size: 'L' }, 900, 0), sku({ color: '藍', size: 'M' }, 800), sku({ color: '藍', size: 'L' }, 900)]),
  product(2, 'dress', '紅色洋裝', 'dresses', [sku({ color: '紅', size: 'M' }, 1500), sku({ color: '紅', size: 'L' }, 1600)]),
  product(3, 'mug', '馬克杯', 'goods', [sku({}, 350)]),
  product(4, 'box', '木盒', 'goods', [sku({ finish: '橡木' }, 500), sku({ finish: '胡桃木' }, 600, 0)]),
  product(5, 'lamp', '檯燈', 'goods', [sku({}, 1200, 0)]),
  product(6, 'cotton', '100% 純棉 A_B', 'tops', [sku({}, 200, 5, { sku_code: 'PCT-1' })]),
  product(7, 'evil', HOSTILE, 'goods', [sku({ color: HOSTILE }, 100), sku({ color: '<script>window.__pwn=2</script>' }, 100)]),
  ...Array.from({ length: 26 }, (_, i) => product(10 + i, 'bouquet-' + (i + 1), '花束 ' + (i + 1), 'goods', [sku({}, 100 + i + 1)]))
];
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'X-Publishable-Key, Authorization, Content-Type, Idempotency-Key', 'access-control-allow-methods': 'GET, POST, OPTIONS' };
const S = { reqs: [], mode: 'ok', delays: {}, drop: false };
const SEARCH_KEYS = ['q', 'sort', 'in_stock', 'min_price', 'max_price', 'option'];

const sellable = (k) => k.is_active && k.stock_qty > 0;
function runSearch(p) {
  const bad = (ptr) => ({ status: 422, body: { error: { code: 'validation_failed', details: [{ pointer: ptr, message: 'bad' }] } } });
  let list = PRODUCTS.slice();
  const cat = p.get('category'); if (cat) list = list.filter((x) => x.categories.some((c) => c.slug === cat));
  const q = (p.get('q') || '').trim();
  const terms = q.split(/[\s　]+/).filter(Boolean);
  if (terms.length > 8 || Array.from(q).length > 100) return bad('/q');
  const sort = p.get('sort') || 'default';
  if (!['default', 'newest', 'price_asc', 'price_desc'].includes(sort)) return bad('/sort');
  const inStock = p.get('in_stock') === 'true';
  const num = (n) => (p.get(n) === null ? null : /^\d+$/.test(p.get(n)) ? Number(p.get(n)) : NaN);
  const min = num('min_price'), max = num('max_price');
  if (Number.isNaN(min)) return bad('/min_price'); if (Number.isNaN(max)) return bad('/max_price');
  if (min !== null && max !== null && min > max) return bad('/min_price');
  const opts = p.getAll('option').map((o) => { const i = o.indexOf(':'); return i < 1 ? null : [o.slice(0, i), o.slice(i + 1)]; });
  if (opts.length > 4 || opts.some((o) => !o || !o[1])) return bad('/option');
  list = list.filter((x) => {
    const hay = [x.title, x.subtitle, x.description, ...x.categories.map((c) => c.name), ...x.skus.map((k) => k.sku_code), ...x.skus.flatMap((k) => Object.values(k.options))].join('\n').toLowerCase();
    if (!terms.every((t) => hay.includes(t.toLowerCase()))) return false;
    if (inStock || min !== null || max !== null || opts.length) {
      return x.skus.some((k) => (inStock || min !== null || max !== null ? sellable(k) : k.is_active) && (min === null || k.price_amount >= min) && (max === null || k.price_amount <= max) && opts.every(([a, b]) => k.options[a] === b));
    }
    return true;
  });
  const low = (x) => { const v = x.skus.filter(sellable).map((k) => k.price_amount); return v.length ? Math.min(...v) : null; };
  if (sort === 'newest') list.sort((a, b) => b.id - a.id);
  if (sort === 'price_asc' || sort === 'price_desc') list.sort((a, b) => { const x = low(a), y = low(b); if (x === y) return a.id - b.id; if (x === null) return 1; if (y === null) return -1; return (sort === 'price_asc' ? 1 : -1) * (x - y); });
  const applied = terms.length > 0 || sort !== 'default' || inStock || min !== null || max !== null || opts.length > 0;
  return { status: 200, applied, list };
}

const readBody = (req) => new Promise((r) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => r(b)); });
const fake = http.createServer(async (req, res) => {
  const u = new URL(req.url, API);
  const send = (status, body, extra = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...CORS, ...(S.mode === 'noexpose' ? {} : { 'access-control-expose-headers': 'X-Search-Applied' }), ...extra }); res.end(body === undefined ? '' : JSON.stringify(body)); };
  if (req.method === 'OPTIONS') return send(204);
  if (u.pathname === '/__set') { Object.assign(S, JSON.parse(u.searchParams.get('v'))); return send(200, {}); }
  if (req.headers['x-publishable-key'] !== KEY) return send(404, { error: 'unknown_publishable_key' });
  if (u.pathname === '/api/v1/shop/shipping-methods') return send(200, { shipping_methods: [{ id: 1, name: '宅配', carrier: '黑貓', flat_rate: 100, is_active: true }] });
  if (u.pathname === '/api/v1/shop/categories') return send(200, { categories: Object.values(CATS).map((c, i) => ({ ...c, parent_id: null, position: i, children: [] })) });
  if (u.pathname.startsWith('/api/v1/shop/content')) return send(503, { error: 'unavailable' });
  if (u.pathname === '/api/v1/shop/products') {
    const p = u.searchParams;
    const searching = SEARCH_KEYS.some((k) => p.has(k)) || p.get('page_size') === '24';
    if (searching) S.reqs.push({ url: req.url, p: Object.fromEntries([...new Set([...p.keys()])].map((k) => [k, p.getAll(k)])), at: Date.now() });
    if (searching && S.drop) return req.socket.destroy();
    if (searching && S.mode === 'fail') return send(500, { error: 'boom' });
    const delay = S.delays[p.get('q')] || 0;
    if (delay) await new Promise((r) => setTimeout(r, delay));
    // an older platform: ignores every unknown parameter and answers with the whole list, without the header
    const r = S.mode === 'old' ? { status: 200, applied: false, list: PRODUCTS.slice() } : runSearch(p);
    if (r.status !== 200) return send(r.status, r.body);
    const size = Number(p.get('page_size')) || 20, page = Number(p.get('page')) || 1;
    return send(200, { products: r.list.slice((page - 1) * size, page * size), total: r.list.length, page, page_size: size }, r.applied ? { 'X-Search-Applied': '1' } : {});
  }
  return send(404, { error: 'not_found' });
});
await new Promise((r) => fake.listen(API_PORT, '127.0.0.1', r));

const site = spawn(process.execPath, [resolve(import.meta.dirname, 'serve-storefront.mjs'), String(SITE_PORT)], { env: { ...process.env, E2E_API_BASE_URL: API, E2E_PUBLISHABLE_KEY: KEY }, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((r) => site.stdout.once('data', r));
const stop = async () => { site.kill(); await new Promise((r) => fake.close(r)); };

const browser = await chromium.launch();
async function open(width = 1280, height = 900) {
  const ctx = await browser.newContext({ viewport: { width, height } });
  const page = await ctx.newPage();
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/503|500|Failed to load resource|net::ERR/.test(m.text())) page.errors.push(m.text()); });
  return { ctx, page };
}
const settle = (page, ms = 500) => page.waitForTimeout(ms);
const mode = (v) => { Object.assign(S, v); };
const searches = () => S.reqs;
const lastReq = () => S.reqs[S.reqs.length - 1];
const names = (page) => page.$$eval('[data-region="search"] .card__name, [data-region="search"] .m-card__name', (els) => els.map((e) => e.textContent));
const regionText = (page) => page.$eval('[data-region="search"]', (e) => e.textContent);
const until = async (cond, ms = 5000) => { const t = Date.now(); while (!cond()) { if (Date.now() - t > ms) throw new Error('timed out waiting for a request'); await new Promise((r) => setTimeout(r, 25)); } };
// Run an action that must start a search; return when the request reached the fake and the page shows an answer (not "searching").
async function after(page, action) {
  const n = S.reqs.length;
  await action();
  await until(() => S.reqs.length > n);
  await page.waitForFunction(() => { const r = document.querySelector('[data-region="search"]'); return r && !/搜尋中/.test(r.textContent); }, null, { timeout: 5000 });
  await page.waitForTimeout(100);
}
const visit = (page, hash) => after(page, () => page.goto(SITE + hash));
const hashOf = (page) => page.evaluate(() => decodeURIComponent(location.hash));
const keys = (r) => Object.keys(r.p).sort();
const noOverflow = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
const nothingInjected = (page) => page.evaluate(() => window.__pwn === undefined && !document.querySelector('#app img[src="x"], #app script'));

try {
  section('1. Header entry, the 300 ms debounce and Enter (desktop)');
  let { ctx, page } = await open();
  await page.goto(SITE + '/#/'); await page.waitForSelector('.header-meta'); await settle(page, 300);
  check('the header has a SEARCH entry that goes to #/search', (await page.getAttribute('.header-meta a[href="#/search"]', 'href')) === '#/search');
  await page.click('.header-meta a[href="#/search"]');
  await page.waitForSelector('[data-k="sq"]'); await settle(page, 200);
  check('the search page opens with the box focused and an invitation, and sends no request', (await page.evaluate(() => document.activeElement && document.activeElement.getAttribute('data-k'))) === 'sq' && (await regionText(page)).includes('輸入關鍵字') && searches().length === 0, await hashOf(page));
  const histBefore = await page.evaluate(() => history.length);
  const n1 = S.reqs.length;
  await page.keyboard.type('abc', { delay: 40 });
  await settle(page, 120);
  check('no request while the visitor is still typing (debounce)', searches().length === n1, String(searches().length));
  await until(() => S.reqs.length > n1);
  await page.waitForFunction(() => document.querySelector('[data-region="search"]').textContent.includes('找到'), null, { timeout: 4000 });
  check('one request, 300 ms after the last key, with the whole text', searches().length === n1 + 1 && lastReq().p.q[0] === 'abc', JSON.stringify(searches().map((r) => r.p.q)));
  check('the address follows by replacing the entry (history does not grow with every pause)', (await hashOf(page)) === '#/search?q=abc' && (await page.evaluate(() => history.length)) === histBefore);
  check('the box keeps focus and text while results arrive', (await page.evaluate(() => document.activeElement && document.activeElement.value)) === 'abc');
  check('an empty result says so and does not list the catalogue', (await regionText(page)).includes('沒有符合的商品') && (await names(page)).length === 0);
  await page.screenshot({ path: resolve(OUT, 'search-empty-1280.png'), fullPage: true });
  // Enter searches at once (no waiting for the pause) and adds one history entry
  await page.fill('[data-k="sq"]', 'tee');
  const t0 = Date.now(), n2 = S.reqs.length;
  await page.press('[data-k="sq"]', 'Enter');
  await until(() => S.reqs.length > n2, 2000);
  check('Enter searches immediately, without waiting 300 ms, as a new history entry', Date.now() - t0 < 280 && lastReq().p.q[0] === 'tee' && (await page.evaluate(() => history.length)) === histBefore + 1 && (await hashOf(page)) === '#/search?q=tee', String(Date.now() - t0));
  await page.waitForTimeout(500);
  check('and the pending pause does not search a second time', S.reqs.length === n2 + 1, String(S.reqs.length - n2));
  check('no page or CSP errors', page.errors.length === 0, page.errors.join(' | '));
  await ctx.close();

  section('2. Results, count, pagination, same-SKU semantics, literal characters');
  ({ ctx, page } = await open());
  S.reqs.length = 0;
  await page.goto(SITE + '/#/'); await settle(page, 300);
  await visit(page, '/#/search?q=' + encodeURIComponent('花束'));
  check('a hash with q searches at once; 26 matches, 24 on the first page', (await names(page)).length === 24 && lastReq().p.page[0] === '1' && lastReq().p.page_size[0] === '24' && (await regionText(page)).includes('「花束」找到 26 件商品'));
  await page.screenshot({ path: resolve(OUT, 'search-results-1280.png'), fullPage: true });
  await after(page, () => page.click('[data-act="sPage"][data-a="2"]'));
  check('next page: hash page=2, request page=2, two cards left', (await hashOf(page)).includes('page=2') && lastReq().p.page[0] === '2' && (await names(page)).length === 2 && (await regionText(page)).includes('2 / 2'));
  await after(page, () => page.click('[data-act="sPage"][data-a="1"]'));
  check('previous page returns to page 1', !(await hashOf(page)).includes('page=') && (await names(page)).length === 24);
  await visit(page, '/#/search?q=' + encodeURIComponent('花束') + '&page=9');
  await settle(page, 400);
  check('a page past the end goes to the last page that exists, not an empty dead end', (await hashOf(page)).includes('page=2') && (await names(page)).length === 2 && (await regionText(page)).includes('2 / 2'), await hashOf(page));
  await visit(page, '/#/search?q=' + encodeURIComponent('100% A_B'));
  check('percent and underscore are literal characters in the query', lastReq().p.q[0] === '100% A_B' && (await names(page)).join() === '100% 純棉 A_B', JSON.stringify(await names(page)));
  await visit(page, '/#/search?q=' + encodeURIComponent('%'));
  check('a lone % matches only what contains a %', (await names(page)).join() === '100% 純棉 A_B', JSON.stringify(await names(page)));
  await visit(page, '/#/search?opt=color%3A%E7%B4%85&opt=size%3AL&stock=1');
  check('options and stock together: only the product with ONE in-stock SKU that is 紅 and L', (await names(page)).join() === '紅色洋裝', JSON.stringify(await names(page)));
  await visit(page, '/#/search?opt=color%3A%E7%B4%85&opt=size%3AL');
  check('without the stock rule a sold-out 紅 L still counts', (await names(page)).sort().join() === ['T 恤', '紅色洋裝'].sort().join(), JSON.stringify(await names(page)));
  check('no page or CSP errors', page.errors.length === 0, page.errors.join(' | '));
  await ctx.close();

  section('3. Out-of-order answers: the slow old answer never replaces the newer results');
  ({ ctx, page } = await open());
  S.reqs.length = 0; mode({ delays: { '馬': 1200 } });
  await page.goto(SITE + '/#/search'); await page.waitForSelector('[data-k="sq"]'); await settle(page, 300);
  await page.fill('[data-k="sq"]', '馬'); await until(() => S.reqs.length === 1); await settle(page, 150);
  check('the first search is on its way (slow)', (await regionText(page)).includes('搜尋中'));
  await after(page, () => page.fill('[data-k="sq"]', '木'));
  check('the newer search shows its results', (await names(page)).join() === '木盒');
  await settle(page, 1500);
  check('the older answer, arriving later, changes nothing', (await names(page)).join() === '木盒' && (await regionText(page)).includes('「木」') && searches().length === 2, JSON.stringify(await names(page)));
  mode({ delays: {} });
  check('no page or CSP errors', page.errors.length === 0, page.errors.join(' | '));
  await ctx.close();

  section('4. Filters build the exact query and the address; Back restores the previous state');
  ({ ctx, page } = await open());
  S.reqs.length = 0;
  await page.goto(SITE + '/#/search'); await page.waitForSelector('[data-act="sStock"]'); await settle(page, 400);
  const caps = (await page.$$eval('.sf .field-cap', (e) => e.map((x) => x.textContent))).join();
  check('the filter groups come from the catalogue: categories, sort, stock, price, one group per option axis', caps === '分類,排序,庫存,價格,尺寸,顏色,finish', caps);
  await after(page, () => page.click('[data-act="sStock"]'));
  check('in stock: the address and the request carry it, sold-out products are gone', (await hashOf(page)) === '#/search?stock=1' && lastReq().p.in_stock[0] === 'true' && !(await names(page)).includes('檯燈'));
  await after(page, () => page.click('[data-act="sSort"][data-a="price_asc"]'));
  const asc = await names(page);
  check('sort: price_asc is requested and the cheapest comes first', lastReq().p.sort[0] === 'price_asc' && asc[0] === HOSTILE && asc[1] === '花束 1' && (await hashOf(page)).includes('sort=price_asc'), JSON.stringify(asc.slice(0, 3)));
  await after(page, () => page.click('[data-act="sCat"][data-a="tops"]'));
  check('category: category=tops, the 100% shirt and the T 恤', lastReq().p.category[0] === 'tops' && (await names(page)).join() === '100% 純棉 A_B,T 恤', JSON.stringify(await names(page)));
  await after(page, () => page.click('[data-act="sOpt"][data-a="color:紅"]'));
  check('option chip: option=color:紅', JSON.stringify(lastReq().p.option) === JSON.stringify(['color:紅']) && (await names(page)).join() === 'T 恤');
  await after(page, () => page.click('[data-act="sOpt"][data-a="size:M"]'));
  check('two option chips: two option parameters', JSON.stringify(lastReq().p.option) === JSON.stringify(['color:紅', 'size:M']));
  await after(page, () => page.click('[data-act="sOpt"][data-a="color:藍"]'));
  check('choosing another value of the same axis replaces the first', JSON.stringify(lastReq().p.option.slice().sort()) === JSON.stringify(['color:藍', 'size:M']), JSON.stringify(lastReq().p.option));
  await after(page, () => page.click('[data-act="sOpt"][data-a="color:藍"]'));
  check('clicking the chosen chip again removes it', JSON.stringify(lastReq().p.option) === JSON.stringify(['size:M']));
  await page.fill('[data-k="smin"]', '700'); await page.fill('[data-k="smax"]', '850');
  await after(page, () => page.click('.sf-apply'));
  check('price range: min_price and max_price, whole numbers', lastReq().p.min_price[0] === '700' && lastReq().p.max_price[0] === '850' && (await hashOf(page)).includes('min=700') && (await hashOf(page)).includes('max=850'));
  check('the request carries exactly the criteria on screen (no stray parameters)', keys(lastReq()).join() === ['category', 'in_stock', 'max_price', 'min_price', 'option', 'page', 'page_size', 'sort'].join(), keys(lastReq()).join());
  check('the T 恤 (紅 M, 800, in stock) is the result', (await names(page)).join() === 'T 恤', JSON.stringify(await names(page)));
  await page.screenshot({ path: resolve(OUT, 'search-filters-1280.png'), fullPage: true });
  await page.click('.sf [data-act="sClear"]'); await settle(page, 400);
  check('clear filters: back to the bare search page', (await hashOf(page)) === '#/search' && (await regionText(page)).includes('輸入關鍵字'));
  await page.goBack(); await settle(page, 600);
  check('Back restores the previous filters (the price range) and their chips', (await hashOf(page)).includes('min=700') && (await page.inputValue('[data-k="smin"]')) === '700' && (await page.getAttribute('[data-act="sStock"]', 'aria-pressed')) === 'true');
  await page.goBack(); await settle(page, 600);
  check('Back again removes the price range', !(await hashOf(page)).includes('min='));
  check('no page or CSP errors', page.errors.length === 0, page.errors.join(' | '));
  await ctx.close();

  section('5. Bad input: price validation, a tampered address, hostile text');
  ({ ctx, page } = await open());
  S.reqs.length = 0;
  await page.goto(SITE + '/#/'); await settle(page, 300);
  await visit(page, '/#/search?q=%E8%8A%B1');
  const n0 = searches().length;
  await page.fill('[data-k="smin"]', '900'); await page.fill('[data-k="smax"]', '100'); await page.click('.sf-apply'); await settle(page, 300);
  check('min above max is refused on the page: message, no request', (await page.textContent('.sf .field-error')) === '最低價不能高於最高價' && searches().length === n0);
  for (const bad of ['abc', '-5', '1.5', '1e3', '1 OR 1=1']) {
    await page.fill('[data-k="smin"]', bad); await page.fill('[data-k="smax"]', ''); await page.click('.sf-apply'); await settle(page, 150);
    if (!check('price "' + bad + '" is refused: message, no request', (await page.textContent('.sf .field-error')) === '價格請輸入整數' && searches().length === n0)) break;
  }
  S.reqs.length = 0;
  await visit(page, '/#/search?' + ['min=-5', 'max=abc', 'sort=evil', 'page=-1', 'q=%00x', 'opt=a', 'opt=%3Ab', 'opt=a%3Ab', 'opt=a%3Ac', 'opt=__proto__%3Ax', 'stock=yes', 'cat=%3Cscript%3E'].join('&'));
  const t = lastReq();
  check('a tampered address is cleaned before it is sent: only the safe parts remain', t.p.q[0] === 'x' && JSON.stringify(t.p.option) === JSON.stringify(['a:c']) && !t.p.sort && !t.p.in_stock && !t.p.min_price && !t.p.max_price && t.p.page[0] === '1' && t.p.category[0] === '<script>' && !t.url.includes('<'), JSON.stringify(t.p));
  check('and the page shows no error and no injected markup', await nothingInjected(page) && page.errors.length === 0, page.errors.join(' | '));
  const evilQ = '<img src=x onerror="window.__pwn=1"><script>window.__pwn=3</script>';
  await visit(page, '/#/search?q=a'); S.reqs.length = 0;
  await after(page, () => page.fill('[data-k="sq"]', evilQ));
  check('hostile search text is sent as data and shown as text', lastReq().p.q[0] === evilQ && (await regionText(page)).includes('<img src=x') && await nothingInjected(page), await regionText(page));
  check('the box shows exactly what was typed', (await page.inputValue('[data-k="sq"]')) === evilQ);
  await after(page, () => page.fill('[data-k="sq"]', ('字'.repeat(60) + ' ').repeat(3)));
  check('an over-long text is cut to 100 characters', Array.from(lastReq().p.q[0]).length <= 100, String(Array.from(lastReq().p.q[0]).length));
  await after(page, () => page.fill('[data-k="sq"]', 'a b c d e f g h i'));
  check('too many words: the platform refuses (422) and the page explains instead of failing', (await regionText(page)).includes('最多 8 個詞'));
  // hostile option values from the catalogue become chips as text
  await page.goto(SITE + '/#/search'); await page.waitForSelector('.sf [data-act="sOpt"]'); await settle(page, 300);
  const chipTexts = await page.$$eval('.sf [data-act="sOpt"]', (els) => els.map((e) => e.textContent));
  check('hostile option values show as text chips and execute nothing', chipTexts.some((x) => x.includes('<img src=x')) && chipTexts.some((x) => x.includes('<script>')) && await nothingInjected(page));
  await after(page, () => page.click('.sf [data-act="sOpt"][data-a^="color:<img"]'));
  check('choosing it sends it encoded as data', lastReq().p.option[0].startsWith('color:<img') && (await names(page)).join() === HOSTILE && await nothingInjected(page));
  check('no page or CSP errors', page.errors.length === 0, page.errors.join(' | '));
  await ctx.close();

  section('6. A platform that does not confirm the search: labelled fallback, never the unfiltered list');
  for (const [label, m] of [['no X-Search-Applied header (older platform)', 'old'], ['header sent but not exposed to the browser (CORS)', 'noexpose'], ['a 500 from the search', 'fail']]) {
    mode({ mode: m });
    ({ ctx, page } = await open());
    S.reqs.length = 0;
    await page.goto(SITE + '/#/'); await settle(page, 300);
    await visit(page, '/#/search?q=' + encodeURIComponent('馬'));
    check(label + ': says it is the simple search', (await regionText(page)).includes('簡易搜尋'));
    check(label + ': only the matching product is listed, not the whole catalogue', (await names(page)).join() === '馬克杯' && (await regionText(page)).includes('「馬」找到 1 件商品'), JSON.stringify((await names(page)).slice(0, 5)));
    await visit(page, '/#/search?q=zzz');
    check(label + ': a query with no match shows "no results", not the catalogue', (await names(page)).length === 0 && (await regionText(page)).includes('沒有符合的商品'));
    await visit(page, '/#/search?stock=1&min=300&max=900&sort=price_desc');
    const fb = await names(page);
    check(label + ': stock, price and sort are applied on the loaded catalogue (same rules as the platform)', fb.join() === ['T 恤', '木盒', '馬克杯'].join(), JSON.stringify(fb));
    await visit(page, '/#/search?opt=color%3A%E7%B4%85&opt=size%3AL&stock=1');
    check(label + ': one SKU must satisfy the options and the stock rule together', (await names(page)).join() === '紅色洋裝', JSON.stringify(await names(page)));
    await visit(page, '/#/search?cat=goods&q=' + encodeURIComponent('木'));
    check(label + ': category and text together', (await names(page)).join() === '木盒', JSON.stringify(await names(page)));
    check(label + ': no page or CSP errors', page.errors.length === 0, page.errors.join(' | '));
    await ctx.close();
  }
  mode({ mode: 'ok' });
  ({ ctx, page } = await open());
  await page.goto(SITE + '/#/'); await settle(page, 300);
  await visit(page, '/#/search?q=' + encodeURIComponent('馬'));
  check('a confirming platform: no simple-search note', !(await regionText(page)).includes('簡易搜尋') && (await names(page)).join() === '馬克杯');
  mode({ drop: true });
  await visit(page, '/#/search?q=' + encodeURIComponent('木'));
  check('network down: an error with a retry button, no results', (await regionText(page)).includes('網路連線失敗') && (await regionText(page)).includes('重新搜尋') && (await names(page)).length === 0);
  mode({ drop: false });
  await after(page, () => page.click('[data-act="sRetry"]'));
  check('retry works once the network is back', (await names(page)).join() === '木盒');
  check('no page or CSP errors', page.errors.length === 0, page.errors.join(' | '));
  await ctx.close();

  section('7. Phone layout (390 px)');
  ({ ctx, page } = await open(390, 800));
  S.reqs.length = 0;
  await page.goto(SITE + '/#/'); await page.waitForSelector('.app-header'); await settle(page, 300);
  check('phone: the header has a search entry', (await page.getAttribute('.app-header a.app-search', 'href')) === '#/search');
  await page.click('.app-header a.app-search'); await page.waitForSelector('.m-search [data-k="sq"]'); await settle(page, 300);
  check('phone: the search page uses the phone tree and focuses the box', (await page.evaluate(() => document.activeElement && document.activeElement.getAttribute('data-k'))) === 'sq' && !!(await page.$('.phone')));
  await after(page, () => page.fill('[data-k="sq"]', '花束'));
  check('phone: results are phone cards (24 on the first page)', (await names(page)).length === 24 && searches().length === 1);
  check('phone: no sideways scroll', await noOverflow(page));
  await page.click('[data-act="sToggleFilters"]'); await page.waitForSelector('.sf--m'); await settle(page, 200);
  const mcaps = (await page.$$eval('.sf--m .field-cap', (e) => e.map((x) => x.textContent))).join();
  check('phone: the filters open on demand, with the option groups', mcaps === '分類,排序,庫存,價格,尺寸,顏色,finish' && await noOverflow(page), mcaps);
  await after(page, () => page.click('.sf--m [data-act="sSort"][data-a="price_desc"]'));
  check('phone: a filter sends its query, and the toggle shows how many are active', lastReq().p.sort[0] === 'price_desc' && (await page.textContent('.m-search__toggle')).includes('（1）'));
  check('phone: price_desc lists the dearest first', (await names(page))[0] === '花束 26', JSON.stringify((await names(page)).slice(0, 2)));
  await page.screenshot({ path: resolve(OUT, 'search-390.png'), fullPage: true });
  check('phone: no sideways scroll after filtering', await noOverflow(page));
  check('no page or CSP errors', page.errors.length === 0, page.errors.join(' | '));
  await ctx.close();
  // resizing from the desktop tree to the phone tree keeps the search
  const r2 = await open(1280, 800);
  await r2.page.goto(SITE + '/#/'); await settle(r2.page, 300);
  await visit(r2.page, '/#/search?q=' + encodeURIComponent('木'));
  await r2.page.setViewportSize({ width: 390, height: 800 }); await r2.page.waitForSelector('.m-search'); await settle(r2.page, 300);
  check('resizing to the phone width keeps the query and the results', (await r2.page.inputValue('[data-k="sq"]')) === '木' && (await names(r2.page)).join() === '木盒');
  check('no page or CSP errors', r2.page.errors.length === 0, r2.page.errors.join(' | '));
  await r2.ctx.close();

  section('8. Exactly one <h1> per route, phone and desktop trees (never both in the DOM)');
  const ROUTES = ['/', '/shop', '/cart', '/favourites', '/search', '/account', '/story', '/store', '/product/tee'];
  for (const [w, tree, other] of [[390, '.phone', '.site-header'], [1280, '.site-header', '.phone']]) {
    const r = await open(w, 900);
    await r.page.goto(SITE + '/#/'); await r.page.waitForSelector(tree); await settle(r.page, 300);
    for (const route of ROUTES) {
      await r.page.evaluate((h) => { location.hash = h; }, route);
      await settle(r.page, 600);
      const info = await r.page.evaluate((o) => ({ h1: Array.from(document.querySelectorAll('h1')).map((e) => e.textContent.trim()), other: !!document.querySelector(o) }), other);
      check(`${w}px ${route}: exactly one non-empty h1 ${JSON.stringify(info.h1)} and one layout tree`, info.h1.length === 1 && info.h1[0] !== '' && !info.other);
      if (['/shop', '/cart', '/favourites', '/search', '/account'].includes(route)) await r.page.screenshot({ path: resolve(OUT, `route-${route.slice(1)}-${w}.png`), fullPage: true });
    }
    check(`${w}px: no page or CSP errors`, r.page.errors.length === 0, r.page.errors.join(' | '));
    await r.ctx.close();
  }
} finally {
  await browser.close();
  await stop();
}
console.log(failures ? `\n${failures} FAILED` : '\nall search-storefront checks passed');
process.exit(failures ? 1 : 0);
