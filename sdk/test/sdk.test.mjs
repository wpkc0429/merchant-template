// The SDK without a browser: what an app (React Native) and a server of a host have. The layer itself has its own tests in tests/.
import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs'; import vm from 'node:vm';
import { createSite, createSiteAsync } from '../dist/site-sdk.mjs'; import { makeHooks } from '../react/index.mjs'; import { start, KEY } from './server.mjs';
const form = { email: 'g@example.test', name: 'G', phone: '0912345678', addr: 'Road 1', date: '' };
const open = async (o = {}) => { const api = await start(), site = createSite({ apiBase: api.base, publishableKey: KEY, ...o }); return { api, site }; };

test('wrong options are refused at once, in words', () => {
  for (const [o, w] of [[undefined, /options/], [{ apiBase: 'api.example.com', publishableKey: KEY }, /apiBase/], [{ apiBase: 'http://api.example.com', publishableKey: KEY }, /https/], [{ apiBase: 'https://api.example.com', publishableKey: 'sk_live_1' }, /publishableKey/]]) assert.throws(() => createSite(o), w);
});

test('every name of public-api.json is there, and nothing inner', () => {
  const site = createSite({ apiBase: 'https://api.example.test', publishableKey: KEY }), api = JSON.parse(fs.readFileSync(new URL('../../public/commerce/public-api.json', import.meta.url), 'utf8'));
  for (const [k, names] of Object.entries(api)) { if (!k.startsWith('ShopCommerce')) continue; const o = k === 'ShopCommerce' ? site : site[k.split('.')[1]]; for (const n of names) assert.equal(typeof o[n], 'function', k + '.' + n); }
  assert.equal(site._internal, undefined); assert.ok(Object.isFrozen(site)); assert.ok(!JSON.stringify(Object.keys(site)).includes('api'));
});

test('a guest buys: goods, bag, order, payment handed to the app', async () => {
  const paid = [], { api, site } = await open({ onPayment: (r) => paid.push(r) });
  const c = await site.loadCatalog(); assert.ok(c.ok, c.error); let heard = 0; site.cart.onChange(() => heard++);
  assert.deepEqual(site.cart.add(c.products[0], c.products[0].skus[0], '', 1), { ok: true }); assert.equal(site.cart.add(c.products[0], c.products[0].skus[1], '', 1).reason, 'sold_out');
  assert.equal(heard, 1, 'its own changes are told, a refused one is not'); assert.equal(site.cart.subtotal(), 680);
  const r = await site.checkout.placeOrder({ key: site.checkout.attempt().key, form, shipId: 7 }); assert.equal(r.kind, 'created'); assert.equal(r.order.total, 760); assert.ok(site.cart.isEmpty()); assert.equal(heard, 2);
  const pay = await site.checkout.startPayment(r.token); site.checkout.redirectToPayment(pay); assert.equal(paid.length, 1); assert.equal(paid[0].form.fields.TotalAmount, '760');
  const sent = api.S.calls.find((x) => x.p === '/guest/checkout'); assert.deepEqual(Object.keys(sent.body.items[0]).sort(), ['gift_message', 'quantity', 'sku_id'], 'no price leaves the SDK'); api.close();
});

test('a lost answer makes one order, not two', async () => {
  const { api, site } = await open(), c = await site.loadCatalog(); site.cart.add(c.products[1], c.products[1].skus[0], '', 2); api.S.drop = 1;
  const a = site.checkout.attempt(), r1 = await site.checkout.placeOrder({ key: a.key, form, shipId: 7 }); assert.equal(r1.kind, 'error'); assert.ok(r1.unknown); assert.equal(site.cart.count(), 2);
  const b = site.checkout.attempt(a.key); assert.equal(b.key, a.key); const r2 = await site.checkout.placeOrder({ key: b.key, form, shipId: 7 }); assert.equal(r2.kind, 'created'); assert.equal(api.S.orders.size, 1); api.close();
});

test('bag and sign-in live through a restart of the app', async () => {
  const api = await start(), disk = new Map([['other', 'x']]), asyncStorage = { getAllKeys: async () => [...disk.keys()], getItem: async (k) => disk.get(k) ?? null, setItem: async (k, v) => { disk.set(k, v); }, removeItem: async (k) => { disk.delete(k); } }, o = { apiBase: api.base, publishableKey: KEY, asyncStorage };
  const one = await createSiteAsync(o), c = await one.loadCatalog(); one.cart.add(c.products[0], c.products[0].skus[0], '', 1); assert.ok((await one.member.login({ email: 'a@example.test', password: 'right-password', remember: true })).ok); await one.flushed();
  assert.ok(![...disk.values()].some((v) => v.includes('right-password')), 'no password on the disk'); assert.equal(disk.get('other'), 'x');
  const two = await createSiteAsync(o); assert.equal(two.cart.count(), 1); assert.deepEqual(await two.member.ready(), { signedIn: true, email: 'a@example.test' }); await two.member.logout(); await two.flushed(); const three = await createSiteAsync(o); assert.equal((await three.member.ready()).signedIn, false); api.close();
});

test('two sites in one program do not share a bag', async () => {
  const { api, site } = await open(), other = createSite({ apiBase: api.base, publishableKey: 'pk_anothersite99' }), c = await site.loadCatalog(); site.cart.add(c.products[0], c.products[0].skus[0], '', 1);
  assert.equal(other.cart.count(), 0); assert.equal((await other.loadCatalog()).ok, false); api.close();
});

test('without a page the page-only steps say what to do', async () => {
  const { api, site } = await open(); assert.throws(() => site.checkout.redirectToPayment({ kind: 'url', url: 'https://pay.example.test/' }), /onPayment/); await assert.rejects(site.checkout.confirmCancel(1), /cancelOrder/); api.close();
});

test('the script build gives window.SiteSDK and touches no other name', () => {
  const g = vm.createContext({ URL, console, setTimeout, clearTimeout }); const had = Object.keys(g); vm.runInContext(fs.readFileSync(new URL('../dist/site-sdk.js', import.meta.url), 'utf8'), g);
  assert.deepEqual(Object.keys(g).filter((k) => !had.includes(k)), ['SiteSDK']); assert.equal(typeof g.SiteSDK.createSite, 'function');
});

test('hooks: a component hears of the bag, and a read without a change is the same object', async () => {
  const { api, site } = await open(); let sub, get; const React = { useSyncExternalStore: (s, g) => { sub = s; get = g; return g(); }, useEffect() {} }, { useCart } = makeHooks(React, site);
  assert.equal(useCart().count, 0); let drawn = 0; const off = sub(() => drawn++); const c = await site.loadCatalog(); site.cart.add(c.products[0], c.products[0].skus[0], '', 2); assert.equal(drawn, 1); assert.equal(get().count, 2); assert.equal(get(), get()); off(); site.cart.clear(); assert.equal(drawn, 1); api.close();
});
