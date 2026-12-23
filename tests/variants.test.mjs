// ShopCommerce.variants (v0.6.0): pure functions over SKU `options`, table-driven. Loads the real core scripts in a vm sandbox.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadCore } from './core-sandbox.mjs';

const { C } = loadCore();
const V = C.variants;
let nextId = 1;
const sku = (options, extra = {}) => ({ id: nextId++, sku_code: 'X' + nextId, options, price_amount: 1000, currency: 'TWD', stock_qty: 5, is_active: true, ...extra });
const prod = (...skus) => ({ id: 1, slug: 'p', title: 'P', skus });
const plain = (x) => JSON.parse(JSON.stringify(x));   // strip vm-realm prototypes for deepEqual

test('the namespace is exactly the documented five functions and is frozen after checkout.js', () => {
  assert.deepEqual(Object.keys(V).sort(), ['axes', 'defaultSelection', 'label', 'priceRange', 'resolve']);
  assert.ok(Object.isFrozen(V));
  assert.ok(Object.isFrozen(C));
});

test('size-only product (the v0.5.1 case): axis order S, M, L whatever the SKU order, default M', () => {
  const p = prod(sku({ size: 'L' }), sku({ size: 'S' }), sku({ size: 'M' }));
  assert.deepEqual(plain(V.axes(p)), [{ key: 'size', values: [{ value: 'S', available: true }, { value: 'M', available: true }, { value: 'L', available: true }] }]);
  assert.deepEqual(plain(V.defaultSelection(p)), { size: 'M' });
  assert.equal(V.resolve(p, { size: 'L' }).sku.options.size, 'L');
});

test('size-only product: values other than S/M/L follow them, in first-appearance order', () => {
  const p = prod(sku({ size: 'XL' }), sku({ size: 'Free' }), sku({ size: 'S' }));
  const all = prod(...['M', 'XL', '2XL', 'L', 'XS', 'S', 'XXS'].map((size) => sku({ size })));
  assert.deepEqual(plain(V.axes(all)[0].values.map((v) => v.value)), ['XXS', 'XS', 'S', 'M', 'L', 'XL', '2XL'], 'letter sizes from small to large');
  assert.equal(V.defaultSelection(all).size, 'M');
  const shoes = prod(...['24', '24.5', '23'].map((size) => sku({ size })));
  assert.deepEqual(plain(V.axes(shoes)[0].values.map((v) => v.value)), ['24', '24.5', '23'], 'number sizes keep the order of the merchant');
  assert.deepEqual(plain(V.axes(p)[0].values.map((v) => v.value)), ['S', 'XL', 'Free']);
});

test('default selection: M when M is sellable; otherwise the first sellable in display order; all sold out: M if present else the first', () => {
  const sold = { stock_qty: 0 };
  assert.deepEqual(plain(V.defaultSelection(prod(sku({ size: 'S' }), sku({ size: 'M' }, sold), sku({ size: 'L' })))), { size: 'S' });
  assert.deepEqual(plain(V.defaultSelection(prod(sku({ size: 'L' }), sku({ size: 'S' })))), { size: 'S' });
  assert.deepEqual(plain(V.defaultSelection(prod(sku({ size: 'S' }, sold), sku({ size: 'M' }, sold), sku({ size: 'L' }, sold)))), { size: 'M' });
  assert.deepEqual(plain(V.defaultSelection(prod(sku({ size: 'L' }, sold), sku({ size: 'S' }, sold)))), { size: 'S' });
  assert.deepEqual(plain(V.defaultSelection(prod(sku({ size: 'S' }, { is_active: false }), sku({ size: 'L' })))), { size: 'L' });
});

test('color x size: size is the first axis, availability follows the other axis, unavailable combinations are reported', () => {
  const p = prod(sku({ color: '紅', size: 'M' }), sku({ color: '紅', size: 'L' }, { stock_qty: 0 }), sku({ color: '藍', size: 'M' }), sku({ color: '藍', size: 'L' }));
  const ax = V.axes(p, { color: '紅' });
  assert.deepEqual(plain(ax.map((a) => a.key)), ['size', 'color']);
  assert.deepEqual(plain(ax[0].values), [{ value: 'M', available: true }, { value: 'L', available: false }]);
  assert.deepEqual(plain(V.axes(p, { color: '藍' })[0].values), [{ value: 'M', available: true }, { value: 'L', available: true }]);
  assert.deepEqual(plain(V.axes(p, { size: 'L' })[1].values), [{ value: '紅', available: false }, { value: '藍', available: true }]);
  assert.deepEqual(plain(V.axes(p)[1].values), [{ value: '紅', available: true }, { value: '藍', available: true }]);
  assert.equal(V.resolve(p, { size: 'L', color: '紅' }).sku.stock_qty, 0);   // resolves, but the caller sees it is not sellable
  assert.deepEqual(plain(V.defaultSelection(p)), { size: 'M', color: '紅' });
});

test('resolve: incomplete selection, unknown value, no such combination, junk selection', () => {
  const p = prod(sku({ color: '紅', size: 'M' }), sku({ color: '藍', size: 'L' }));
  assert.deepEqual(plain(V.resolve(p, {})), { sku: null, complete: false });
  assert.deepEqual(plain(V.resolve(p, { size: 'M' })), { sku: null, complete: false });
  assert.deepEqual(plain(V.resolve(p, { size: 'M', color: '藍' })), { sku: null, complete: true });
  assert.deepEqual(plain(V.resolve(p, { size: 'M', color: 'nope' })), { sku: null, complete: true });
  assert.deepEqual(plain(V.resolve(p, null)), { sku: null, complete: false });
  assert.deepEqual(plain(V.resolve(p, { size: ['M'], color: { a: 1 } })), { sku: null, complete: false });
  assert.deepEqual(plain(V.resolve(null, {})), { sku: null, complete: false });
  assert.deepEqual(plain(V.resolve({ skus: [] }, {})), { sku: null, complete: false });
});

test('a single non-size axis (color): the axis is listed in first-appearance order, the default is the first sellable', () => {
  const p = prod(sku({ color: '藍' }, { stock_qty: 0 }), sku({ color: '紅' }), sku({ color: '綠' }));
  assert.deepEqual(plain(V.axes(p)), [{ key: 'color', values: [{ value: '藍', available: false }, { value: '紅', available: true }, { value: '綠', available: true }] }]);
  assert.deepEqual(plain(V.defaultSelection(p)), { color: '紅' });
});

test('a single SKU with no options: no axes, resolve returns it, default selection is empty', () => {
  const s = sku({});
  const p = prod(s);
  assert.deepEqual(plain(V.axes(p)), []);
  assert.equal(V.resolve(p, {}).sku, s);
  assert.equal(V.resolve(p, {}).complete, true);
  assert.deepEqual(plain(V.defaultSelection(p)), {});
  // a single SKU WITH options is still one choice: no axis
  const q = prod(sku({ size: 'M' }));
  assert.deepEqual(plain(V.axes(q)), []);
  assert.equal(V.resolve(q, { size: 'L' }).sku.options.size, 'M');
});

test('values: numbers and booleans become strings, objects / arrays / null / empty / blank values are ignored, __proto__ is ignored', () => {
  const p = prod(sku({ volume: 500, gift: true, bad: { a: 1 }, arr: [1], nul: null, empty: '', blank: '  ' }), sku({ volume: 1000, gift: false }));
  assert.deepEqual(plain(V.axes(p).map((a) => [a.key, a.values.map((v) => v.value)])), [['volume', ['500', '1000']], ['gift', ['true', 'false']]]);
  const evil = JSON.parse('{"__proto__":"x","color":"紅"}');
  assert.equal(V.label(evil), '紅');
  const q = prod(sku(JSON.parse('{"__proto__":"x","color":"紅"}')), sku({ color: '藍' }));
  assert.deepEqual(plain(V.axes(q).map((a) => a.key)), ['color']);
  assert.deepEqual(Object.keys(V.defaultSelection(q)), ['color']);
  assert.equal(V.label({ n: NaN, i: Infinity }), '');
});

test('sold out and disabled SKUs: shown unavailable, never hidden; inactive counts as not sellable', () => {
  const p = prod(sku({ size: 'S' }, { is_active: false }), sku({ size: 'M' }, { stock_qty: 0 }), sku({ size: 'L' }));
  assert.deepEqual(plain(V.axes(p)[0].values), [{ value: 'S', available: false }, { value: 'M', available: false }, { value: 'L', available: true }]);
  // stock_qty absent (null in the catalogue = not tracked) is sellable
  assert.equal(V.axes(prod(sku({ size: 'S' }, { stock_qty: null }), sku({ size: 'M' })))[0].values[0].available, true);
});

test('label: size first, then the other keys in object order; null, {} and unusable options give an empty string', () => {
  assert.equal(V.label({ color: '紅', size: 'M' }), 'M / 紅');
  assert.equal(V.label({ size: 'M' }), 'M');
  assert.equal(V.label({ material: '棉', color: '紅' }), '棉 / 紅');
  assert.equal(V.label(null), '');
  assert.equal(V.label(undefined), '');
  assert.equal(V.label({}), '');
  assert.equal(V.label([]), '');
  assert.equal(V.label('size'), '');
  assert.equal(V.label({ size: { a: 1 } }), '');
});

test('priceRange: sellable SKUs only; all SKUs when none is sellable; zeros without a priced SKU', () => {
  const p = prod(sku({ size: 'S' }, { price_amount: 500 }), sku({ size: 'M' }, { price_amount: 800 }), sku({ size: 'L' }, { price_amount: 300, stock_qty: 0 }));
  assert.deepEqual(plain(V.priceRange(p)), { min: 500, max: 800, varies: true });
  assert.deepEqual(plain(V.priceRange(prod(sku({ size: 'S' }, { price_amount: 500 }), sku({ size: 'M' }, { price_amount: 500 })))), { min: 500, max: 500, varies: false });
  assert.deepEqual(plain(V.priceRange(prod(sku({ size: 'S' }, { price_amount: 700, stock_qty: 0 }), sku({ size: 'M' }, { price_amount: 400, stock_qty: 0 })))), { min: 400, max: 700, varies: true });
  assert.deepEqual(plain(V.priceRange(prod())), { min: 0, max: 0, varies: false });
  assert.deepEqual(plain(V.priceRange(null)), { min: 0, max: 0, varies: false });
  assert.deepEqual(plain(V.priceRange(prod(sku({}, { price_amount: 'free' })))), { min: 0, max: 0, varies: false });
});

test('no function throws on garbage', () => {
  for (const bad of [null, undefined, 0, 'x', [], {}, { skus: null }, { skus: 'x' }, { skus: [null, 1, 'a', {}] }, { skus: [{ options: 'x' }, { options: [] }] }]) {
    for (const fn of ['axes', 'resolve', 'defaultSelection', 'priceRange']) assert.doesNotThrow(() => V[fn](bad, bad), fn);
    assert.doesNotThrow(() => V.label(bad));
  }
});

test('SKUs are ordered by id, not by array order (the merchant controls the display order by creating SKUs in order)', () => {
  const a = sku({ color: '紅' }), b = sku({ color: '藍' }), c = sku({ color: '綠' });
  assert.deepEqual(plain(V.axes(prod(c, a, b))[0].values.map((v) => v.value)), ['紅', '藍', '綠']);
});

test('resolve: twins with the same options: a sellable one wins over a sold-out one; a sold-out twin is still returned when nothing is sellable', () => {
  const a = sku({ size: 'M' }, { stock_qty: 0 }), b = sku({ size: 'M' }), c = sku({ size: 'L' });
  assert.equal(V.resolve(prod(a, b, c), { size: 'M' }).sku, b);
  const d = sku({ size: 'M' }, { stock_qty: 0 }), e = sku({ size: 'L' });
  assert.equal(V.resolve(prod(d, e), { size: 'M' }).sku, d);
});
