#!/usr/bin/env node
// The policy pages (privacy, returns, delivery) in a real browser against a FAKE API: published, one of three, none, unreadable, hostile HTML,
// long words and tables, a changed title, a preview token, and the way from the checkout and back. Template-only.
//   E2E_OUT=<screenshot dir> node tests/e2e/legal-pages-storefront.mjs
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';

const API_PORT = Number(process.env.E2E_FAKE_API_PORT || 8802), SITE_PORT = Number(process.env.E2E_SITE_PORT || 8803);
const API = `http://127.0.0.1:${API_PORT}`, SITE = `http://localhost:${SITE_PORT}`;
const OUT = process.env.E2E_OUT || resolve(tmpdir(), 'merchant-template-legal-shots');
const ECOM = process.env.PLATFORM_DIR || resolve(import.meta.dirname, '../../../ecommerce');
mkdirSync(OUT, { recursive: true });
const { chromium } = createRequire(resolve(process.env.PLAYWRIGHT_DIR || resolve(ECOM, 'e2e'), 'package.json'))('playwright');

let failures = 0;
const check = (name, cond, extra = '') => { if (cond) console.log(`  ok  ${name}`); else { failures++; console.error(`  FAIL ${name} ${extra}`); } };
const section = (t) => console.log(`\n${t}`);

/* ---------------- the fake platform ---------------- */
const KEY = 'pk_fakeapikeynotsecret', TOKEN = 'tok-preview-1';
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'X-Publishable-Key, X-Preview-Token, If-None-Match, Authorization, Content-Type, Idempotency-Key', 'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-expose-headers': 'ETag' };
const NAMES = { 'legal-privacy': '隱私權政策', 'legal-returns': '退換貨政策', 'legal-delivery': '配送說明' };
const DRAFT = '<p><strong>待審：請依實際狀況修改，法律文字尚未經律師確認</strong></p>';
const TEXT = DRAFT + '<h2>測試標題一</h2><p>測試內文。<a href="https://a.example/x" target="_blank">外部連結</a>、<a href="mailto:a@b.example">寫信</a>、<a href="#part">本頁段落</a></p><ul><li>項目一</li><li>項目二<ol><li>內層</li></ol></li></ul>'
  + '<h3>測試標題二</h3><blockquote>測試引言</blockquote>' + '<p>測試段落。</p>'.repeat(20);
const page_ = (key, body = TEXT, title = NAMES[key], summary = '') => ({ key, type_key: 'page', title, published_at: '2027-01-01T00:00:00Z', etag: '"x"', content: { summary, body, hero_image: '' }, meta: {} });
const ALL = Object.keys(NAMES).map((k) => page_(k));
const PRODUCT = { id: 2, slug: 'rose', title: '玫瑰花束', subtitle: '', description: '', status: 1, images: [], categories: [], skus: [{ id: 21, sku_code: 'R-M', options: { size: 'M' }, price_amount: 1200, currency: 'TWD', stock_qty: 9, is_active: true }] };
let S;
const set = (o) => { S = { docs: [], drafts: {}, status: 200, delay: 0, log: [], keys: [], order: null, ...o }; };
set({});
const fake = http.createServer(async (req, res) => {
  const u = new URL(req.url, API), p = u.pathname.replace('/api/v1/site', '');
  const send = (status, body, more = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...CORS, ...more }); res.end(body === undefined ? '' : JSON.stringify(body)); };
  if (req.method === 'OPTIONS') return send(204);
  S.log.push(p + u.search);
  if (p === '/products') return send(200, { products: [PRODUCT], total: 1 });
  if (p === '/shipping-methods') return send(200, { shipping_methods: [{ id: 1, name: '宅配', carrier: '黑貓', flat_rate: 100, is_active: true }] });
  if (p === '/categories') return send(200, { categories: [] });
  if (p === '/guest/checkout') { S.keys.push(req.headers['idempotency-key']); if (S.order) { await S.order; return send(201, { order: { id: 5, subtotal_amount: 1200, shipping_fee: 100, total_amount: 1300 }, order_access_token: 'tok_5' }); } return send(500, { error: { code: 'internal', message: 'x' } }); }
  const d = /^\/content\/([a-z0-9-]+)\/preview$/.exec(p);
  if (d) return req.headers['x-preview-token'] !== TOKEN ? send(403, { error: 'forbidden' }) : S.drafts[d[1]] ? send(200, S.drafts[d[1]], { 'cache-control': 'no-store' }) : send(404, { error: 'not_found' });
  if (p === '/content') {
    if (S.delay) await new Promise((r) => setTimeout(r, S.delay));
    return S.status !== 200 ? send(S.status, { error: 'x' }) : send(200, { schema_version: 1, documents: S.docs }, { etag: `"${S.docs.length}"`, 'cache-control': 'no-store' });
  }
  return send(404, { error: { code: 'not_found', message: 'x' } });
});
await new Promise((r) => fake.listen(API_PORT, '127.0.0.1', r));
const site = spawn(process.execPath, [resolve(import.meta.dirname, 'serve-storefront.mjs'), String(SITE_PORT)], { env: { ...process.env, E2E_API_BASE_URL: API, E2E_PUBLISHABLE_KEY: KEY }, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((r) => site.stdout.once('data', r));

const browser = await chromium.launch();
const settle = (page, ms = 350) => page.waitForTimeout(ms);
const txt = (page, sel = 'body') => page.locator(sel).first().innerText();
const title = async (page) => (await page.locator('h1').count()) === 1 ? (await txt(page, 'h1')).trim() : `${await page.locator('h1').count()} h1`;
const links = (page, where) => page.locator(`${where} [data-legal]`).allInnerTexts();
const focus = (page) => page.evaluate(() => { const a = document.activeElement; return a.dataset.legal || a.dataset.act || a.tagName; });
async function open(width, at = '/#/') {
  const ctx = await browser.newContext({ viewport: { width, height: 800 } }), page = await ctx.newPage();
  page.width = width; page.errors = []; page.asked = [];
  page.on('pageerror', (e) => page.errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) page.errors.push(m.text()); });
  page.on('request', (r) => page.asked.push(r.url()));
  await page.addInitScript(() => { window.__csp = []; document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(e.violatedDirective + ' ' + e.blockedURI)); });
  await page.goto(SITE + at); await page.waitForSelector('#app h1, #app .hm'); await settle(page);
  return page;
}
async function hash(page, h) { await page.evaluate((x) => { location.hash = x; }, h); await settle(page); }
async function shot(page, name) {
  const wide = await page.evaluate(() => [...document.querySelectorAll('html, .app-body')].map((e) => e.scrollWidth - e.clientWidth));
  check(`${name} @${page.width}: no sideways scroll`, wide.every((w) => w <= 1), wide.join());
  const small = await page.evaluate(() => [...document.querySelectorAll('[data-legal], .legal button, .legal__back a')].filter((e) => e.offsetParent && (e.getBoundingClientRect().height < 44 || e.getBoundingClientRect().width < 44)).map((e) => e.outerHTML.slice(0, 80)));
  check(`${name} @${page.width}: links and buttons are at least 44px`, !small.length, small.join(' | '));
  await page.screenshot({ path: resolve(OUT, `${name}-${page.width}.png`), fullPage: true });
  // the phone layout scrolls inside its frame: what is further down gets a picture of its own
  for (const [part, sel] of [['table', '.legal__wide'], ['pay', '.summary__go'], ['end', '.site-footer']]) {
    const el = page.locator(sel).first(); if (page.width > 700 || !(await el.count())) continue;
    const was = await page.evaluate(() => document.querySelector('.app-body').scrollTop);
    await el.evaluate((e) => e.scrollIntoView({ block: 'center' })); await page.screenshot({ path: resolve(OUT, `${name}-${page.width}-${part}.png`) });
    await page.evaluate((y) => { document.querySelector('.app-body').scrollTop = y; }, was);
  }
}
async function finish(page, name) {
  const csp = await page.evaluate(() => window.__csp);
  check(`${name} @${page.width}: no page error, no CSP violation`, !page.errors.length && !csp.length, [...page.errors, ...csp].join(' | '));
  await page.context().close();
}
const three = Object.values(NAMES).join();

try {
  for (const w of [360, 1280]) {
    section(`Published @${w}`);
    set({ docs: ALL }); let page = await open(w);
    check('all three in the footer', (await links(page, 'footer')).join() === three, (await links(page, 'footer')).join()); await shot(page, 'legal-footer');
    await page.locator('footer [data-legal="returns"]').focus(); await page.keyboard.press('Enter'); await settle(page);
    check('opens with the keyboard, its title is the heading and has the focus', await title(page) === '退換貨政策' && await focus(page) === 'H1', await focus(page));
    check('starts at the top', await page.evaluate(() => window.scrollY === 0 && ((document.querySelector('.app-body') || {}).scrollTop || 0) === 0));
    check('the notice of an unreviewed text is shown as it is', /待審：請依實際狀況修改，法律文字尚未經律師確認/.test(await txt(page, '.legal__body')));
    check('formatted: heading, list, quote', await page.locator('.legal__body h2').count() === 1 && await page.locator('.legal__body ul ol li').count() === 1 && await page.locator('.legal__body blockquote').isVisible());
    check('a new tab gets no way back to this page; "#part" is no link', await page.getAttribute('.legal__body a[target]', 'rel') === 'noopener noreferrer' && await page.locator('.legal__body a[href^="#"]').count() === 0);
    check('the page that is open is marked', await page.getAttribute('footer [data-legal="returns"]', 'aria-current') === 'page');
    await shot(page, 'legal-page');
    const at = () => page.evaluate(() => { const b = document.querySelector('.app-body'); return b ? b.scrollTop : window.scrollY; });
    await page.evaluate(() => { const b = document.querySelector('.app-body'); if (b) b.scrollTop = 400; else window.scrollTo(0, 400); }); const y = await at();
    await page.evaluate(() => { window.__h1 = document.querySelector('h1'); window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })); }); await settle(page, 100);
    check('a redraw stays where the reader is', y > 300 && await at() === y && await page.evaluate(() => window.__h1 !== document.querySelector('h1')), `${y} -> ${await at()}`);
    await page.setViewportSize({ width: w === 360 ? 1280 : 360, height: 800 }); await settle(page); check('a redraw keeps the text and the focus', /測試內文/.test(await txt(page, '.legal__body')) && await focus(page) === 'H1');
    await page.setViewportSize({ width: w, height: 800 }); await settle(page);
    await page.goBack(); await settle(page); check('Back is the home page', new URL(page.url()).hash === '#/' && !(await page.locator('.legal').count()));
    await hash(page, '#/legal/terms'); check('another address is not found', await title(page) === '找不到這個頁面'); await finish(page, 'published');

    section(`From the checkout and back @${w}`);
    set({ docs: ALL }); page = await open(w); await hash(page, '#/product/rose'); await page.locator('[data-act="addCurrent"]:visible').first().click(); await settle(page);
    await hash(page, '#/checkout'); check('all three next to the button, no box to tick', (await links(page, '.summary__go')).join() === three && !(await page.locator('.checkout input[type=checkbox]').count())); await shot(page, 'legal-checkout');
    const typed = { name: '王小明', phone: '0912345678', email: 'g@example.test', addr: '台北市中正區測試路 1 號' };
    for (const [k, v] of Object.entries(typed)) await page.fill(`#f-${k}`, v);
    await page.click('.summary__go button[type=submit]'); await settle(page, 600); check('an attempt without an answer', /還不確定剛才的訂單有沒有成立/.test(await txt(page)));
    await page.locator('.summary__go [data-legal="delivery"]').click(); await settle(page); check('the page, with a way back', await title(page) === '配送說明' && await page.locator('.legal__back a[href="#/checkout"]').isVisible()); await shot(page, 'legal-from-checkout');
    await page.goBack(); await settle(page);
    const kept = async () => (await Promise.all(Object.entries(typed).map(async ([k, v]) => await page.inputValue(`#f-${k}`) === v))).every(Boolean);
    check('Back: everything typed is there, and the message', await kept() && /還不確定剛才的訂單有沒有成立/.test(await txt(page)));
    check('Back: the focus is on the link that was used, in view', await focus(page) === 'delivery' && await page.evaluate(() => { const r = document.activeElement.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; }), await focus(page));
    await page.keyboard.press('Enter'); await settle(page); await page.click('.legal__back a'); await settle(page); check('回到結帳: the same', await kept());
    await page.click('.summary__go button[type=submit]'); await settle(page, 600); check('sent again as the same attempt', S.keys.length === 2 && S.keys[0] === S.keys[1], S.keys.join());
    await finish(page, 'checkout');

    section(`An order that is made while the page is read @${w}`);
    let answer; set({ docs: ALL }); S.order = new Promise((r) => { answer = r; }); page = await open(w); await hash(page, '#/product/rose'); await page.locator('[data-act="addCurrent"]:visible').first().click(); await settle(page);
    await hash(page, '#/checkout'); for (const [k, v] of Object.entries(typed)) await page.fill(`#f-${k}`, v);
    await page.click('.summary__go button[type=submit]'); await settle(page, 200); await page.locator('.summary__go [data-legal="privacy"]').click(); await settle(page);
    check('sent, no answer yet: said', /訂單送出中/.test(await txt(page, '.legal__news')));
    const place = () => page.evaluate(() => { const b = document.querySelector('.app-body'); return { at: b ? b.scrollTop : window.scrollY, line: document.querySelectorAll('.legal__body p')[12].getBoundingClientRect().top }; });
    await page.evaluate(() => { const b = document.querySelector('.app-body'); if (b) b.scrollTop = 500; else window.scrollTo(0, 500); }); await page.locator('.legal__body a[href]').first().evaluate((a) => a.focus({ preventScroll: true })); await settle(page, 100);
    const was = await place(); answer(); await settle(page, 700); const is = await place();
    check('made: its number, in sight, with the way to it', /訂單編號 5。還沒有付款。/.test(await txt(page, '.legal__news')) && await page.evaluate(() => { const r = document.querySelector('.legal__news').getBoundingClientRect(), e = document.elementFromPoint(r.left + r.width / 2, r.top + 12); return r.top >= 0 && r.bottom <= innerHeight && !!e.closest('.legal__news'); }) && await page.locator('.legal__news a[href="#/checkout"]').isVisible());
    check('the line that is read stays where it was, and so does the focus', was.at > 300 && Math.abs(is.line - was.line) < 3 && await page.evaluate(() => !!document.activeElement.closest('.legal__body')), JSON.stringify([was, is])); await shot(page, 'legal-order-made');
    const lit = async (sel) => { await page.hover(sel); await settle(page, 300); return page.evaluate((s) => getComputedStyle(document.querySelector(s)).color === getComputedStyle(document.querySelector(s).closest('div')).color, sel); };
    check('its link stays readable under the mouse', await lit('.legal__news a'));
    await hash(page, '#/shop'); await settle(page, 2600); check('still told on another page, after a toast would be gone', /單號 5/.test(await txt(page, '[data-page-note]')) && await page.locator('[data-page-note] a').isVisible()); await shot(page, 'legal-order-left');
    check('the footer can be scrolled out from under the message', await page.evaluate(() => { const b = document.querySelector('.app-body'), a = document.querySelector('footer [data-legal]'); if (b) b.scrollTop = 1e6; else window.scrollTo(0, 1e6); const r = a.getBoundingClientRect(); return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === a; }));
    check('its link stays readable under the mouse there too', await lit('[data-page-note] a'));
    await page.locator('[data-page-note] a').click(); await settle(page); check('its link goes to the order and closes it', new URL(page.url()).hash === '#/order-status' && !(await page.locator('[data-page-note]').count()));
    await finish(page, 'order made');

    section(`One of three, and none @${w}`);
    set({ docs: [page_('legal-returns'), page_('legal-privacy', '  ', '隱私權政策', '只有摘要')] }); page = await open(w); check('only the published one', (await links(page, 'footer')).join() === '退換貨政策');
    await hash(page, '#/legal/privacy'); check('a page without a body is not found', await title(page) === '找不到這個頁面' && !/讀取|只有摘要/.test(await txt(page, '.legal'))); await shot(page, 'legal-missing'); await finish(page, 'one');
    set({ docs: [] }); page = await open(w); check('none: no link, no empty box', !(await page.locator('.legal-links').count())); await shot(page, 'legal-none'); await finish(page, 'none');

    section(`Could not be read @${w}`);
    set({ status: 503 }); page = await open(w, '/#/legal/privacy'); check('says so, does not call it missing', await title(page) === '目前無法讀取' && !/找不到/.test(await txt(page)) && !(await page.locator('.legal-links').count())); await shot(page, 'legal-failed');
    await page.locator('[data-act="retryLegal"]').focus(); await page.keyboard.press('Enter'); await settle(page); check('still not: said again, focus on the heading', await title(page) === '目前無法讀取' && await focus(page) === 'H1');
    S.status = 200; S.docs = ALL; await page.click('[data-act="retryLegal"]'); await settle(page); check('重新載入: the page and the links', await title(page) === '隱私權政策' && /測試內文/.test(await txt(page, '.legal__body')) && (await links(page, 'footer')).length === 3); await finish(page, 'failed');
    set({ docs: ALL, delay: 1500 }); page = await open(w, '/#/legal/privacy'); await page.waitForSelector('.legal'); check('slow: reading, not missing', /讀取中/.test(await txt(page, '.legal')) && await title(page) === '隱私權政策'); await settle(page, 1500); check('slow: then the page', /測試內文/.test(await txt(page, '.legal__body'))); await finish(page, 'slow');

    section(`Hostile text @${w}`);
    const evil = '<p onclick="window.__pwn=1" style="position:fixed">安全文字</p><script>window.__pwn=2</script><img src="x" onerror="window.__pwn=3"><img src="https://evil.example/a.png"><iframe src="https://evil.example/f"></iframe><svg onload="window.__pwn=4"><a href="javascript:1">s</a></svg>'
      + '<form action="https://evil.example"><input name="q"><button>送</button></form><a href="javascript:window.__pwn=5" data-act="clearCart">壞連結</a><a href="JaVaScRiPt:window.__pwn=6">壞二</a><a href="data:text/html,x">壞三</a><a href="//evil.example">壞四</a><style>body{display:none}</style><math><mtext><img src=x onerror="window.__pwn=7"></mtext></math>';
    set({ docs: [page_('legal-privacy', evil, '<img src=x onerror="window.__pwn=8">標題', '<script>window.__pwn=9</script>摘要')] }); page = await open(w, '/#/legal/privacy');
    check('nothing ran, nothing was fetched', await page.evaluate(() => window.__pwn === undefined) && !page.asked.some((x) => /evil\.example/.test(x)), page.asked.filter((x) => /evil/.test(x)).join());
    check('only text is left', await page.evaluate(() => { const b = document.querySelector('.legal__body'); return !b.querySelector('script, style, img, iframe, svg, math, form, input, button, [onclick], [style], [data-act], a[href]') && /安全文字/.test(b.textContent) && !/__pwn/.test(b.textContent); }), await page.innerHTML('.legal__body'));
    check('title and summary are text', await title(page) === '<img src=x onerror="window.__pwn=8">標題' && /<script>/.test(await txt(page, '.legal__lede')) && !(await page.locator('h1 img, footer img').count())); await shot(page, 'legal-hostile');
    // Reading the text apart (nothing of it is on the page yet) makes some versions of the browser report the <style> the policy of the site refused, and newer ones report nothing. That report or none, and no other.
    const refused = await page.evaluate(() => window.__csp.splice(0)); page.errors = page.errors.filter((e) => !/^Applying inline style violates/.test(e));
    check('the policy of the site had to refuse nothing but the <style> element', refused.every((r) => r === 'style-src-elem inline'), refused.join(' | ')); await finish(page, 'hostile');

    section(`Long words, wide tables, a long title @${w}`);
    const row = (t) => `<tr>${Array.from({ length: 8 }, (_, i) => `<${t}>欄位${i}內容</${t}>`).join('')}</tr>`, long = 'https://example.test/' + 'a'.repeat(300);
    set({ docs: [page_('legal-delivery', `${DRAFT}<p>${long}</p><p>${'【請填寫：'.repeat(3)}${'字'.repeat(400)}】</p><h2>${'W'.repeat(120)}</h2><table><caption>運費表</caption><thead>${row('th')}</thead><tbody>${row('td').repeat(3)}<tr><td colspan="8">${long}</td></tr></tbody></table><pre>${'p'.repeat(200)}</pre><table><tbody><tr><td>小</td></tr></tbody></table>`, '配送與運費' + 'X'.repeat(80), '摘要' + 'y'.repeat(200))] });
    page = await open(w, '/#/legal/delivery'); await shot(page, 'legal-long');
    const box = await page.evaluate(() => [...document.querySelectorAll('.legal__wide')].map((e) => ({ over: e.scrollWidth > e.clientWidth, tab: e.getAttribute('tabindex'), name: e.getAttribute('aria-label') })));
    check('a table is in a box of its own, reachable with the keyboard exactly when it scrolls', box.length === 2 && box.every((b) => b.over === (b.tab === '0') && b.over === !!b.name) && box[0].over === (w === 360) && !box[1].over && await page.evaluate(() => document.querySelector('.legal__wide').scrollWidth < 1000), JSON.stringify(box));
    if (w === 360) { await page.locator('.legal__wide').first().focus(); await page.keyboard.press('ArrowRight'); await settle(page); check('the arrow keys scroll it', await page.evaluate(() => document.querySelector('.legal__wide').scrollLeft > 0));
      const left = await page.evaluate(() => { const b = document.querySelector('.legal__wide'); b.scrollLeft = 60; window.__box = b; return b.scrollLeft; });
      await page.evaluate(() => { window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })); }); await settle(page); check('a late redraw keeps its place and its focus', await page.evaluate((x) => { const b = document.querySelector('.legal__wide'); return b === window.__box && b.scrollLeft === x && document.activeElement === b; }, left)); }
    check('the changed title is in the footer too', /^配送與運費X/.test((await links(page, 'footer'))[0])); await finish(page, 'long');

    section(`Preview @${w}`);
    set({ docs: [page_('legal-returns')], drafts: { 'legal-returns': page_('legal-returns', '<p>新的草稿</p>', '退貨辦法'), 'legal-privacy': page_('legal-privacy', '<p>第一份草稿</p>') } }); page = await open(w, `/?content_preview=${TOKEN}#/`);
    check('drafts are linked, also the one never published', (await links(page, 'footer')).join() === '隱私權政策,退貨辦法', (await links(page, 'footer')).join());
    await page.locator('footer [data-legal="privacy"]').evaluate((e) => e.click()); await settle(page); check('the draft, with the banner', /第一份草稿/.test(await txt(page, '.legal__body')) && /預覽中/.test(await txt(page, '#shop-preview-banner')));
    check('the token is in no address', !page.url().includes(TOKEN) && !S.log.some((l) => l.includes(TOKEN))); await shot(page, 'legal-preview'); await finish(page, 'preview');
    page = await open(w); check('a visitor without the token sees what is published', (await links(page, 'footer')).join() === '退換貨政策'); await finish(page, 'no preview');
  }
} catch (e) { failures++; console.error('FAIL (stopped)', e); } finally { await browser.close(); site.kill(); fake.close(); fake.closeAllConnections(); }
console.log(failures ? `\n${failures} FAILED` : `\nall ok, screenshots in ${OUT}`);
process.exit(failures ? 1 : 0);
