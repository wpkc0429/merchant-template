// ShopCommerce.cart with generic variants (v0.6.0): the add signature, options / variant on lines, backward compatibility with
// carts saved by v0.5.1 and older (golden data), reconcile, addFromOrder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadCore } from './core-sandbox.mjs';

const plain = (x) => JSON.parse(JSON.stringify(x));
const KEY_PREFIX = 'shopcommerce:cart:';
let id = 100;
const sku = (options, extra = {}) => ({ id: id++, sku_code: 'C' + id, options, price_amount: 1000, currency: 'TWD', stock_qty: 5, is_active: true, ...extra });
const prod = (pid, title, ...skus) => ({ id: pid, slug: 'p' + pid, title, images: [{ urls: { thumb: 'https://img.example.test/t' + pid + '.jpg', large: 'https://img.example.test/l' + pid + '.jpg' } }], skus });

// A cart exactly as v0.5.1 wrote it (no options, no variant). Golden: never regenerate this from the current code.
const V051_LINES = [
  { key: '11::', skuId: 11, productId: 1, slug: 'rose', name: '玫瑰', img: 'https://img.example.test/a.jpg', size: 'M', unitPrice: 1200, qty: 2, msg: '', max: 5 },
  { key: '12::生日快樂', skuId: 12, productId: 1, slug: 'rose', name: '玫瑰', img: null, size: 'L', unitPrice: 1500, qty: 1, msg: '生日快樂', max: null }
];
// the storage key is derived from the publishable key; discover it by letting the core write one line, then reuse
function cartKey() {
  const { C, store } = loadCore();
  C.cart.add({ id: 1, slug: 's', title: 't' }, sku({}), '', 1, '', null);
  return [...store.keys()].find((k) => k.startsWith(KEY_PREFIX));
}
const KEY = cartKey();

test('legacy cart saved by v0.5.1 loads whole, totals are right, and the lines are untouched', () => {
  const { C } = loadCore({ storage: { [KEY]: JSON.stringify(V051_LINES) } });
  const lines = plain(C.cart.lines());
  assert.equal(lines.length, 2);
  assert.deepEqual(lines, V051_LINES);   // no options / variant invented on load
  assert.equal(C.cart.count(), 3);
  assert.equal(C.cart.subtotal(), 2 * 1200 + 1500);
  assert.equal(lines[0].size, 'M');
});

test('legacy lines can be incremented, merged and checked out (the checkout body is still sku_id / quantity / gift_message)', async () => {
  const { sb, C } = loadCore({ storage: { [KEY]: JSON.stringify(V051_LINES) } });
  C.cart.inc('11::');
  assert.equal(plain(C.cart.lines())[0].qty, 3);
  let sent;
  sb.fetch = (url, init) => { sent = { url, body: JSON.parse(init.body) }; return Promise.resolve({ status: 201, headers: { get: () => null }, json: () => Promise.resolve({ order: { id: 9, subtotal_amount: 1, shipping_fee: 0, total_amount: 1 }, order_access_token: 't' }) }); };
  const r = await C.checkout.placeOrder({ key: 'k1', form: { email: 'a@b.test', name: 'n', phone: '1', addr: 'a', date: '' }, shipId: 1 });
  assert.equal(r.kind, 'created');
  assert.deepEqual(sent.body.items, [{ sku_id: 11, quantity: 3, gift_message: '' }, { sku_id: 12, quantity: 1, gift_message: '生日快樂' }]);
  assert.ok(C.cart.isEmpty());
});

test('corrupt lines are dropped one by one; a bad options / variant makes that line invalid, not the whole cart', () => {
  const ok = V051_LINES[0];
  const bad = [
    { ...ok, key: 'a', options: 'M' }, { ...ok, key: 'b', options: ['M'] }, { ...ok, key: 'c', options: { size: 5 } },
    { ...ok, key: 'd', options: { size: { x: 1 } } }, { ...ok, key: 'e', variant: 7 }, { ...ok, key: 'f', options: null },
    { ...ok, key: 'g', size: 5 }, { ...ok, key: 'h', qty: 0 }, null, 'x', 5
  ];
  const proto = JSON.parse('{"key":"p","skuId":1,"name":"n","img":null,"size":"M","unitPrice":1,"qty":1,"msg":"","options":{"__proto__":"x"}}');
  const good = { ...ok, key: 'z', options: { size: 'M', color: '紅' }, variant: 'M / 紅' };
  const { C } = loadCore({ storage: { [KEY]: JSON.stringify([...bad, proto, good, ok]) } });
  assert.deepEqual(plain(C.cart.lines()).map((l) => l.key), ['z', '11::']);
  assert.equal(loadCore({ storage: { [KEY]: '{not json' } }).C.cart.isEmpty(), true);
  assert.equal(loadCore({ storage: { [KEY]: '{"a":1}' } }).C.cart.isEmpty(), true);
});

test('add: the old six-argument call still works; the line gets options, variant and size = variant', () => {
  const { C, store } = loadCore();
  const p = prod(1, '玫瑰', sku({ size: 'M' }), sku({ size: 'L' }));
  const r = C.cart.add(p, p.skus[0], 'M', 2, '卡片', 'https://img.example.test/t.jpg');
  assert.deepEqual(plain(r), { ok: true });
  const l = plain(C.cart.lines())[0];
  assert.equal(l.size, 'M'); assert.equal(l.variant, 'M'); assert.deepEqual(l.options, { size: 'M' });
  assert.equal(l.qty, 2); assert.equal(l.msg, '卡片'); assert.equal(l.unitPrice, 1000); assert.equal(l.key, p.skus[0].id + '::卡片');
  const saved = JSON.parse(store.get(KEY));
  assert.deepEqual(saved[0].options, { size: 'M' });
});

test('add without sizeKey: the variant is synthesised from the SKU options (any keys), size equals variant', () => {
  const { C } = loadCore();
  const s = sku({ color: '紅', size: 'M' });
  const p = prod(1, 'T 恤', s, sku({ color: '藍', size: 'M' }));
  assert.equal(C.cart.add(p, s, undefined, 1, '', null).ok, true);
  const l = plain(C.cart.lines())[0];
  assert.equal(l.variant, 'M / 紅'); assert.equal(l.size, 'M / 紅'); assert.deepEqual(l.options, { color: '紅', size: 'M' });
  assert.equal(l.img, null);
});

test('add: the variant always describes the SKU that is charged; sizeKey is only a fallback for a SKU without options', () => {
  const { C } = loadCore();
  const a = sku({ size: 'L' }), b = sku({});
  const p = prod(1, 'P', a, sku({ size: 'S' }), b);
  C.cart.add(p, a, 'S', 1, '', null);                // a design passing a wrong label cannot mislabel the line
  C.cart.add(p, b, 'Free', 1, '', null);
  const ls = plain(C.cart.lines());
  assert.equal(ls[0].variant, 'L'); assert.equal(ls[0].size, 'L');
  assert.equal(ls[1].variant, 'Free'); assert.deepEqual(ls[1].options, {});
  const { C: C2 } = loadCore();
  C2.cart.add(p, b, null, 1, '', null);
  assert.equal(plain(C2.cart.lines())[0].variant, '');
});

test('add: non-string option values are stored as strings, junk values and keys are not stored', () => {
  const { C } = loadCore();
  const s = sku(JSON.parse('{"volume":500,"gift":true,"bad":{"a":1},"empty":"","__proto__":"x"}'));
  C.cart.add(prod(1, 'P', s), s, '', 1, '', null);
  assert.deepEqual(plain(C.cart.lines())[0].options, { volume: '500', gift: 'true' });
});

test('add: unchanged behaviour for no_sku, sold_out, stock_limit and merging on sku id + message', () => {
  const { C } = loadCore();
  const s = sku({ size: 'M' }, { stock_qty: 3 });
  const p = prod(1, 'P', s);
  assert.equal(C.cart.add(p, null, '', 1, '', null).reason, 'no_sku');
  assert.equal(C.cart.add(p, sku({}, { stock_qty: 0 }), '', 1, '', null).reason, 'sold_out');
  assert.equal(C.cart.add(p, sku({}, { is_active: false }), '', 1, '', null).reason, 'sold_out');
  assert.equal(C.cart.add(p, s, '', 2, '', null).ok, true);
  assert.equal(C.cart.add(p, s, '', 2, '', null).reason, 'stock_limit');
  assert.equal(C.cart.add(p, s, '', 1, '', null).ok, true);
  assert.equal(C.cart.add(p, s, '', 1, 'note', null).ok, true);   // another message = another line
  const ls = plain(C.cart.lines());
  assert.equal(ls.length, 2); assert.equal(ls[0].qty, 3);
});

test('add onto a legacy line gives it options / variant (merged into the same line)', () => {
  const s = { id: 11, sku_code: 'R-M', options: { size: 'M', color: '紅' }, price_amount: 1200, stock_qty: 9, is_active: true };
  const { C } = loadCore({ storage: { [KEY]: JSON.stringify(V051_LINES) } });
  C.cart.add(prod(1, '玫瑰', s), s, 'M', 1, '', null);
  const l = plain(C.cart.lines())[0];
  assert.equal(l.qty, 3); assert.deepEqual(l.options, { size: 'M', color: '紅' }); assert.equal(l.variant, 'M / 紅'); assert.equal(l.size, 'M / 紅');
});

test('reconcile: legacy lines gain options / variant from the catalogue; price, stock and name follow; gone and sold-out lines are dropped', () => {
  const s11 = { id: 11, sku_code: 'R-M', options: { size: 'M', color: '紅' }, price_amount: 1300, stock_qty: 1, is_active: true };
  const s12 = { id: 12, sku_code: 'R-L', options: { size: 'L' }, price_amount: 1500, stock_qty: 0, is_active: true };
  const { C } = loadCore({ storage: { [KEY]: JSON.stringify([...V051_LINES, { ...V051_LINES[0], key: '99::', skuId: 99 }]) } });
  const r = plain(C.cart.reconcile([prod(1, '新名字', s11, s12)]));
  assert.deepEqual(r, { removed: 1, soldOut: 1, changes: [
    { key: '11::', name: '新名字', variant: 'M / 紅', removed: '', qty: { from: 2, to: 1 }, price: { from: 1200, to: 1300 } },
    { key: '12::生日快樂', name: '玫瑰', variant: 'L', removed: 'sold_out', qty: null, price: null },
    { key: '99::', name: '玫瑰', variant: 'M', removed: 'gone', qty: null, price: null }] });
  const ls = plain(C.cart.lines());
  assert.equal(ls.length, 1);
  assert.equal(ls[0].unitPrice, 1300); assert.equal(ls[0].qty, 1); assert.equal(ls[0].max, 1); assert.equal(ls[0].name, '新名字');
  assert.deepEqual(ls[0].options, { size: 'M', color: '紅' }); assert.equal(ls[0].variant, 'M / 紅'); assert.equal(ls[0].size, 'M / 紅');
});

test('reconcile: a SKU without options keeps the label the line has; an edited SKU shows its new options', () => {
  const s11 = { id: 11, sku_code: 'R-M', options: {}, price_amount: 1200, stock_qty: 9, is_active: true };
  const { C } = loadCore({ storage: { [KEY]: JSON.stringify([V051_LINES[0]]) } });
  C.cart.reconcile([prod(1, '玫瑰', s11)]);
  let l = plain(C.cart.lines())[0];
  assert.equal(l.size, 'M'); assert.equal(l.variant, 'M'); assert.deepEqual(l.options, {});
  s11.options = { size: 'L' };
  C.cart.reconcile([prod(1, '玫瑰', s11)]);
  l = plain(C.cart.lines())[0];
  assert.equal(l.size, 'L'); assert.equal(l.variant, 'L');
});

const ORDER = (items) => ({ id: 1, items });
const item = (o) => ({ id: 1, product_id: 1, product_title: '玫瑰', sku_id: 11, sku_code: 'R-M', options: { size: 'M' }, quantity: 2, price_amount: 1200, currency: 'TWD', line_total: 2400, gift_message: '', shipped_quantity: 0, ...o });

test('addFromOrder: adds at today\'s price and stock; reports a price change; keeps the gift message; uses the catalogue thumbnail', () => {
  const s = { id: 11, sku_code: 'R-M', options: { size: 'M', color: '紅' }, price_amount: 1300, stock_qty: 9, is_active: true };
  const { C } = loadCore();
  const r = plain(C.cart.addFromOrder(ORDER([item({ gift_message: '祝福' })]), [prod(1, '玫瑰', s)]));
  assert.deepEqual(r, { added: 1, skipped: [], priceChanged: [{ title: '玫瑰', from: 1200, to: 1300 }] });
  const l = plain(C.cart.lines())[0];
  assert.equal(l.unitPrice, 1300); assert.equal(l.qty, 2); assert.equal(l.msg, '祝福'); assert.equal(l.variant, 'M / 紅'); assert.equal(l.img, 'https://img.example.test/t1.jpg');
});

test('addFromOrder: gone, sold_out and stock_limit are reported with the title and the option label; nothing is partly added', () => {
  const live = { id: 11, sku_code: 'R-M', options: { size: 'M' }, price_amount: 1200, stock_qty: 1, is_active: true };
  const out = { id: 12, sku_code: 'R-L', options: { size: 'L' }, price_amount: 1200, stock_qty: 0, is_active: true };
  const { C } = loadCore();
  const r = plain(C.cart.addFromOrder(ORDER([
    item({ quantity: 2 }),                                                    // stock 1 < 2
    item({ sku_id: 12, sku_code: 'R-L', options: { size: 'L' } }),            // sold out
    item({ sku_id: 77, sku_code: 'GONE', product_title: '舊商品', options: null }),  // gone, options null (old order)
    item({ sku_id: 11, quantity: 1 })
  ]), [prod(1, '玫瑰', live, out)]));
  assert.deepEqual(r.skipped, [
    { title: '玫瑰', label: 'M', reason: 'stock_limit' },
    { title: '玫瑰', label: 'L', reason: 'sold_out' },
    { title: '舊商品', label: '', reason: 'gone' }
  ]);
  assert.equal(r.added, 1);
  assert.equal(plain(C.cart.lines()).length, 1);
});

test('addFromOrder: falls back to sku_code when the id is gone (null or re-imported), preferring the same product; ambiguity is "gone"', () => {
  const a = { id: 21, sku_code: 'DUP', options: {}, price_amount: 100, stock_qty: 9, is_active: true };
  const b = { id: 31, sku_code: 'DUP', options: {}, price_amount: 200, stock_qty: 9, is_active: true };
  const u = { id: 41, sku_code: 'ONLY', options: { size: 'S' }, price_amount: 300, stock_qty: 9, is_active: true };
  const cat = [prod(1, 'A', a), prod(2, 'B', b), prod(3, 'U', u)];
  let { C } = loadCore();
  let r = plain(C.cart.addFromOrder(ORDER([item({ sku_id: null, sku_code: 'DUP', product_id: 2, price_amount: 200 })]), cat));
  assert.equal(r.added, 1); assert.equal(plain(C.cart.lines())[0].skuId, 31);
  ({ C } = loadCore());
  r = plain(C.cart.addFromOrder(ORDER([item({ sku_id: null, sku_code: 'DUP', product_id: null })]), cat));
  assert.deepEqual(r.skipped.map((x) => x.reason), ['gone']);
  ({ C } = loadCore());
  r = plain(C.cart.addFromOrder(ORDER([item({ sku_id: null, sku_code: 'ONLY', product_id: null, price_amount: 300 })]), cat));
  assert.equal(r.added, 1); assert.equal(plain(C.cart.lines())[0].skuId, 41);
  ({ C } = loadCore());
  r = plain(C.cart.addFromOrder(ORDER([item({ sku_id: null, sku_code: 'constructor', product_id: null }), item({ sku_id: null, sku_code: '__proto__', product_id: null })]), cat));
  assert.deepEqual(r.skipped.map((x) => x.reason), ['gone', 'gone']);
});

test('addFromOrder: garbage in, nothing added and no throw; merges into an existing line within stock', () => {
  const s = { id: 11, sku_code: 'R-M', options: { size: 'M' }, price_amount: 1200, stock_qty: 3, is_active: true };
  const { C } = loadCore();
  for (const o of [null, undefined, {}, { items: 'x' }, { items: [null, 5, 'a'] }, 7]) assert.doesNotThrow(() => C.cart.addFromOrder(o, [prod(1, 'P', s)]));
  assert.ok(C.cart.isEmpty());
  assert.doesNotThrow(() => C.cart.addFromOrder(ORDER([item()]), null));
  const bad = plain(C.cart.addFromOrder(ORDER([item({ quantity: 0 }), item({ quantity: 1.5 }), item({ quantity: '2' }), item({ quantity: -1 })]), [prod(1, 'P', s)]));
  assert.equal(bad.added, 0); assert.equal(bad.skipped.length, 4);
  assert.ok(C.cart.isEmpty());
  C.cart.addFromOrder(ORDER([item({ quantity: 2 })]), [prod(1, 'P', s)]);
  const again = plain(C.cart.addFromOrder(ORDER([item({ quantity: 2 })]), [prod(1, 'P', s)]));
  assert.deepEqual(again.skipped.map((x) => x.reason), ['stock_limit']);
  assert.equal(plain(C.cart.lines())[0].qty, 2);
});

test('the cart public surface is exactly the documented list (frozen), including addFromOrder', () => {
  const { C } = loadCore();
  assert.deepEqual(Object.keys(C.cart).sort(), ['add', 'addFromOrder', 'clear', 'count', 'dec', 'inc', 'isEmpty', 'lines', 'onChange', 'reconcile', 'remove', 'setNote', 'subtotal']);
  assert.ok(Object.isFrozen(C.cart));
});

test('without variants.js (a merchant repo whose index.html has not adopted it yet) the cart still works and keeps the old behaviour', () => {
  const { C } = loadCore({ scripts: ['api.js', 'cart.js', 'content-allowlist.js', 'content.js', 'checkout.js'] });
  assert.equal(C.variants, undefined);
  const s = sku({ size: 'M' });
  assert.equal(C.cart.add(prod(1, 'P', s), s, 'M', 1, '', null).ok, true);
  const l = plain(C.cart.lines())[0];
  assert.equal(l.size, 'M'); assert.equal(l.variant, 'M'); assert.deepEqual(l.options, { size: 'M' });
  const r = plain(C.cart.addFromOrder(ORDER([item()]), [prod(1, '玫瑰', { id: 11, sku_code: 'R-M', options: { size: 'M' }, price_amount: 1200, stock_qty: 9, is_active: true })]));
  assert.equal(r.added, 1);
});

test('reconcile saves the refreshed lines (an old cart gains options / variant in storage too, not only in memory)', () => {
  const s11 = { id: 11, sku_code: 'R-M', options: { size: 'M', color: '紅' }, price_amount: 1200, stock_qty: 9, is_active: true };
  const { C, store } = loadCore({ storage: { [KEY]: JSON.stringify([V051_LINES[0]]) } });
  assert.deepEqual(plain(C.cart.reconcile([prod(1, '玫瑰', s11)])), { removed: 0, soldOut: 0, changes: [] });
  const saved = JSON.parse(store.get(KEY));
  assert.equal(saved.length, 1); assert.deepEqual(saved[0].options, { size: 'M', color: '紅' }); assert.equal(saved[0].variant, 'M / 紅');
});

test('addFromOrder: a sku_code that now belongs to ANOTHER product is not a match while the item\'s own product is still in the catalogue', () => {
  const mine = { id: 21, sku_code: 'OLD', options: {}, price_amount: 100, stock_qty: 9, is_active: true };
  const other = { id: 31, sku_code: 'REUSED', options: {}, price_amount: 200, stock_qty: 9, is_active: true };
  const cat = [prod(1, 'A', mine), prod(2, 'B', other)];
  const { C } = loadCore();
  const r = plain(C.cart.addFromOrder(ORDER([item({ sku_id: null, sku_code: 'REUSED', product_id: 1 })]), cat));
  assert.deepEqual(r.skipped.map((x) => x.reason), ['gone']); assert.ok(C.cart.isEmpty());
});
