// The example page in real browsers, on another address than the platform. Needs playwright-core: PLAYWRIGHT_CORE=<folder> node sdk/test/browser.mjs
import http from 'node:http'; import fs from 'node:fs'; import { createRequire } from 'node:module'; import { start, KEY } from './server.mjs';
if (!process.env.PLAYWRIGHT_CORE) { console.log('skipped: PLAYWRIGHT_CORE is not set'); process.exit(0); }
const pw = createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE), at = (p) => new URL(p, import.meta.url); let n = 0, bad = 0; const ok = (t, v, x = '') => { n++; if (!v) { bad++; console.log('FAIL', t, x); } };
for (const name of ['chromium', 'webkit']) {
  const pay = http.createServer((q, a) => { let b = ''; q.on('data', (d) => (b += d)); q.on('end', () => { a.writeHead(200, { 'content-type': 'text/html' }); a.end('<h1>paid at the provider</h1><p>' + b + '</p>'); }); }); await new Promise((r) => pay.listen(0, '127.0.0.1', r));
  const host = http.createServer((q, a) => { const u = q.url.split('?')[0]; if (u === '/site-sdk.js') { a.writeHead(200, { 'content-type': 'text/javascript' }); return a.end(fs.readFileSync(at('../dist/site-sdk.js'))); } a.writeHead(200, { 'content-type': 'text/html' }); a.end(u === '/thanks' ? '<h1>thanks</h1>' : fs.readFileSync(at('../examples/existing-site.html'))); }); await new Promise((r) => host.listen(0, '127.0.0.1', r));
  const home = 'http://localhost:' + host.address().port, api = await start({ origins: [home] }); api.S.pay = 'http://127.0.0.1:' + pay.address().port + '/pay';
  const b = await pw[name].launch(name === 'chromium' && process.env.CHANNEL ? { channel: process.env.CHANNEL } : {}), c = await b.newContext(); await c.addInitScript(([a, k]) => { window.API_BASE = a; window.SITE_KEY = k; }, [api.base, KEY]);
  const g = await c.newPage(); g.on('pageerror', (e) => ok(name + ' ' + e.message, 0)); await g.goto(home + '/?content_preview=abcdefgh12345#/verify-email/tok'); await g.waitForSelector('#list button');
  ok(name + ' the address is left alone', g.url().endsWith('?content_preview=abcdefgh12345#/verify-email/tok'), g.url());
  ok(name + ' no name of ours but SiteSDK', await g.evaluate(() => !('ShopCommerce' in window) && !('SHOP_CONFIG' in window) && 'SiteSDK' in window));
  await g.fill('#contact input', 'hello'); await g.click('#contact button'); await g.waitForURL(/thanks/); ok(name + ' the contact form of the host still works', /message=hello/.test(g.url())); await g.goBack(); await g.waitForSelector('#list button');
  await g.click('#list button >> nth=0'); ok(name + ' the bag draws itself', await g.innerText('#sum') === 'NT$680');
  const t2 = await c.newPage(); await t2.goto(home + '/'); await t2.waitForSelector('#list button'); ok(name + ' another tab has the same bag', await t2.innerText('#count') === '1'); await t2.click('#list button >> nth=1'); await g.waitForFunction(() => document.getElementById('count').textContent === '2'); ok(name + ' and the first tab hears of it', await g.innerText('#sum') === 'NT$960');
  for (const [k, v] of [['name', 'G'], ['email', 'g@example.test'], ['phone', '0912345678'], ['addr', 'Road 1']]) await g.fill(`#order [name=${k}]`, v);
  api.S.broken = 1; await g.click('#order button'); await g.waitForFunction(() => /not be ordered twice/.test(document.getElementById('note').textContent)); ok(name + ' the lost answer is told', true);
  await g.click('#order button'); await g.waitForSelector('text=paid at the provider'); ok(name + ' the payment page gets the form', /TotalAmount=760/.test(await g.innerText('p'))); ok(name + ' one order, not two', api.S.orders.size === 1, api.S.orders.size);
  // an address that is not registered gets nothing
  const c2 = await b.newContext(); await c2.addInitScript(([a, k]) => { window.API_BASE = a; window.SITE_KEY = k; }, [api.base, KEY]); const s = await c2.newPage(); await s.goto(home.replace('localhost', '127.0.0.1') + '/'); await s.waitForFunction(() => document.getElementById('note').textContent !== 'Loading…'); ok(name + ' a foreign address gets no goods', await s.locator('#list li').count() === 0);
  await b.close(); api.close(); host.close(); pay.close();
}
console.log('checks', n, 'failed', bad); process.exit(bad ? 1 : 0);
