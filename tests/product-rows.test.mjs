// Saving a product by rows (choices of any name): what is sent to the platform, and when nothing may be sent. Offline: fetch is a stand-in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { TEMPLATE } from './helpers.mjs';

const g = globalThis;
const store = { getItem: () => null, setItem() {}, removeItem() {} };
g.window ??= { ADMIN_CONFIG: {}, addEventListener() {} };
g.location ??= { hostname: 'localhost', origin: 'http://localhost:3001', hash: '', href: 'http://localhost:3001/', reload() {} };
g.sessionStorage ??= store; g.localStorage ??= store;
g.document ??= { documentElement: { style: { setProperty() {} } }, addEventListener() {}, querySelector: () => null };

let now = null; const sent = [];
g.fetch = async (url, o = {}) => {
  const method = o.method || 'GET';
  if (method !== 'GET') sent.push({ method, url: String(url), body: JSON.parse(o.body) });
  return new Response(JSON.stringify(method === 'GET' ? now : { id: 7 }), { status: 200, headers: { 'content-type': 'application/json' } });
};
const cat = await import(pathToFileURL(path.join(TEMPLATE, 'admin/lib/catalog.js')).href);

const sku = (id, options, stock = 5) => ({ id, sku_code: 'shoe-' + id, options, price_amount: 1990, currency: 'TWD', stock_qty: stock, is_active: true });
const shoe = () => ({ id: 7, title: '帆布鞋', subtitle: '', slug: 'shoe', description: '', status: 1, skus: [sku(1, { size: '23' }), sku(2, { size: '24' }), sku(3, { size: '25' })] });
const head = (p, o = {}) => ({ title: p.title, subtitle: '', slug: p.slug, description: '', status: 1, category_ids: null, ...o });
const row = (s, o = {}) => ({ id: s.id, name: '', sku_code: s.sku_code, price_amount: s.price_amount, stock_qty: s.stock_qty, is_active: s.is_active, ...o });
const fresh = (name) => ({ id: null, name, sku_code: 'n-' + name, price_amount: 100, stock_qty: 1, is_active: true });
const stale = (e) => e.name === 'StaleProductError';
const start = (change = () => {}) => { sent.length = 0; now = shoe(); change(now); return shoe(); };

test('a changed field is written; stock sold meanwhile is not written back; every SKU is sent', async () => {
  const read = start((p) => { p.skus[1].stock_qty = 3; });   // two pairs of 24 were sold while the form was open
  await cat.saveProductRows(1, read, head(read), read.skus.map((s) => row(s, s.id === 1 ? { stock_qty: 9 } : {})));
  assert.equal(sent.length, 1); assert.equal(sent[0].method, 'PUT');
  assert.deepEqual(sent[0].body.skus.map((s) => [s.id, s.stock_qty]), [[1, 9], [2, 3], [3, 5]]);
});

test('a SKU without a row stays as it is, and one row is enough', async () => {
  const read = start();
  await cat.saveProductRows(1, read, head(read), [row(read.skus[2], { price_amount: 1500, sku_code: 'x-25' })]);
  assert.deepEqual(sent[0].body.skus.map((s) => [s.id, s.price_amount, s.sku_code]), [[1, 1990, 'shoe-1'], [2, 1990, 'shoe-2'], [3, 1500, 'x-25']]);
  assert.ok(!('category_ids' in sent[0].body), 'categories are not touched without the permission to see them');
});

test('nothing is sent when the same field, the title or the set of SKUs changed meanwhile', async () => {
  for (const [change, mine, h] of [
    [(p) => { p.skus[0].price_amount = 1111; }, { price_amount: 1500 }, {}],
    [(p) => { p.title = '別人改的名字'; }, {}, { title: '我改的名字' }],
    [(p) => { p.skus.push(sku(4, { size: '26' })); }, { stock_qty: 9 }, {}],
    [(p) => { p.skus.pop(); }, { stock_qty: 9 }, {}],
  ]) {
    const read = start(change);
    await assert.rejects(cat.saveProductRows(1, read, head(read, h), [row(read.skus[0], mine)]), stale);
    assert.equal(sent.length, 0);
  }
});

test('an unrelated change by somebody else is kept, not refused', async () => {
  const read = start((p) => { p.title = '別人改的名字'; });
  await cat.saveProductRows(1, read, head(read), [row(read.skus[0], { stock_qty: 9 })]);
  assert.equal(sent[0].body.title, '別人改的名字');
});

test('a new choice takes the option key the product uses; a product of colour x size cannot be extended by one name', async () => {
  const read = start(); await cat.saveProductRows(1, read, head(read), [fresh('26')]);
  assert.deepEqual(sent[0].body.skus.at(-1).options, { size: '26' }); assert.equal(sent[0].body.skus.length, 4);
  start(); const scent = { ...shoe(), skus: [sku(1, { scent: '雪松' })] }; now = structuredClone(scent);
  await cat.saveProductRows(1, scent, head(scent), [fresh('白茶')]); assert.deepEqual(sent[0].body.skus.at(-1).options, { scent: '白茶' });
  const two = { ...shoe(), skus: [sku(1, { color: '白', size: 'M' })] }; start(); now = structuredClone(two);
  assert.equal(cat.canAddChoice(two), false); await assert.rejects(cat.saveProductRows(1, two, head(two), [fresh('L')])); assert.equal(sent.length, 0);
  await cat.saveProductRows(1, two, head(two), [row(two.skus[0], { stock_qty: 8 })]); assert.deepEqual(sent[0].body.skus[0].options, { color: '白', size: 'M' });
});

test('a new product is created with its rows under "size"', async () => {
  sent.length = 0; await cat.saveProductRows(1, null, head(shoe(), { category_ids: [3] }), [fresh('單一尺寸')]);
  assert.equal(sent[0].method, 'POST'); assert.deepEqual(sent[0].body.category_ids, [3]); assert.deepEqual(sent[0].body.skus.map((s) => s.options), [{ size: '單一尺寸' }]);
});

test('the default product screen and its copy agree in both places, and the change is recorded', () => {
  const f = (p) => readFileSync(path.join(TEMPLATE, p), 'utf8').replace(/\r\n/g, '\n');
  for (const p of ['views/product-edit.js', 'theme.css']) assert.equal(f('admin/design/' + p), f('admin/design-defaults/' + p), p);
  assert.match(f('docs/CORE-CHANGELOG.md'), /Choices of any name/);
  assert.match(f('admin/docs/DESIGN-LAYER.md'), /send `rows` instead of `sizes`/);
});
