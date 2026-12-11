// ShopCommerce.searchProducts (v0.7.0): query building, argument checks, stale answers and the X-Search-Applied rule. Real core scripts in a vm
// sandbox with a fake fetch; no network, no platform.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadCore } from './core-sandbox.mjs';

const plain = (x) => JSON.parse(JSON.stringify(x));
const product = (id) => ({ id, slug: 'p' + id, title: 'P' + id, images: [], categories: [], skus: [{ id, options: {}, price_amount: 100, stock_qty: 1, is_active: true }] });

// A fake platform answer. `applied` = the X-Search-Applied header is present (and exposed).
function reply(status, data, { applied = true, delay = 0 } = {}) {
  const res = { status, json: () => (data === undefined ? Promise.reject(new Error('no body')) : Promise.resolve(data)), headers: { get: (n) => (applied && String(n).toLowerCase() === 'x-search-applied' ? '1' : null) } };
  return delay ? new Promise((r) => setTimeout(() => r(res), delay)) : Promise.resolve(res);
}
function make(handler) {
  const { sb, C } = loadCore();
  const calls = [];
  sb.fetch = (url, init) => { const u = new URL(url); calls.push({ url, u, init }); return handler(u, calls.length - 1); };
  return { C, calls, sb };
}
const ok = (n = 2) => reply(200, { products: Array.from({ length: n }, (_, i) => product(i + 1)), total: n });

test('the surface: searchProducts exists and is frozen with the rest of ShopCommerce', () => {
  const { C } = make(() => ok());
  assert.equal(typeof C.searchProducts, 'function');
  assert.ok(Object.isFrozen(C));
});

test('every argument is encoded; only values that were given are sent; default sort and in_stock=false are not sent', async () => {
  const { C, calls } = make(() => ok());
  const r = await C.searchProducts({ q: '  紅 色 %_\\ & = # ?  ', category: 'a b/c', sort: 'price_asc', inStock: true, minPrice: 100, maxPrice: '900', options: { color: '紅', size: 'M' }, page: 2, pageSize: 10 });
  assert.equal(r.ok, true);
  const u = calls[0].u;
  assert.equal(u.pathname, '/api/v1/site/products');
  assert.equal(u.searchParams.get('q'), '紅 色 %_\\ & = # ?');
  assert.equal(u.searchParams.get('category'), 'a b/c');
  assert.equal(u.searchParams.get('sort'), 'price_asc');
  assert.equal(u.searchParams.get('in_stock'), 'true');
  assert.equal(u.searchParams.get('min_price'), '100');
  assert.equal(u.searchParams.get('max_price'), '900');
  assert.deepEqual(u.searchParams.getAll('option'), ['color:紅', 'size:M']);
  assert.equal(u.searchParams.get('page'), '2');
  assert.equal(u.searchParams.get('page_size'), '10');
  assert.ok(!/[ #]/.test(calls[0].url.slice(calls[0].url.indexOf('?'))), 'the raw URL contains no space or fragment character');
  // a hostile value can never add a parameter or end the query
  const { C: C2, calls: c2 } = make(() => ok());
  await C2.searchProducts({ q: 'x&sort=price_desc&in_stock=true#', options: { 'a&b': 'c&option=d:e' } });
  assert.equal(c2[0].u.searchParams.get('sort'), null);
  assert.equal(c2[0].u.searchParams.get('in_stock'), null);
  assert.equal(c2[0].u.searchParams.get('q'), 'x&sort=price_desc&in_stock=true#');
  assert.deepEqual(c2[0].u.searchParams.getAll('option'), ['a&b:c&option=d:e']);
  const { C: C3, calls: c3 } = make(() => ok());
  await C3.searchProducts({ q: 'tee', sort: 'default', inStock: false });
  assert.deepEqual([...c3[0].u.searchParams.keys()].sort(), ['page', 'page_size', 'q']);
  assert.equal(c3[0].u.searchParams.get('page_size'), '24');
});

test('q: control characters become spaces, it is cut to 100 characters (code points), an empty q is not sent', async () => {
  const { C, calls } = make(() => ok());
  await C.searchProducts({ q: 'a\u0000b\u0007c\nd' });
  assert.equal(calls[0].u.searchParams.get('q'), 'a b c d');
  await C.searchProducts({ q: '字'.repeat(150) });
  assert.equal(Array.from(calls[1].u.searchParams.get('q')).length, 100);
  await C.searchProducts({ q: '😀'.repeat(120) });
  assert.equal(Array.from(calls[2].u.searchParams.get('q')).length, 100, 'never cuts a surrogate pair in half');
  assert.ok(!/[\ud800-\udbff](?![\udc00-\udfff])/.test(calls[2].u.searchParams.get('q')));
  const r = await C.searchProducts({ q: '   ', category: 'x' });
  assert.equal(calls[3].u.searchParams.get('q'), null);
  assert.equal(r.ok, true, 'a category-only request needs no header');
});

test('invalid arguments never reach the network', async () => {
  const { C, calls } = make(() => ok());
  const bad = [
    { q: 5 }, { q: {} }, { sort: 'cheapest' }, { sort: 5 }, { inStock: 'yes' }, { inStock: 1 },
    { minPrice: -1 }, { minPrice: 1.5 }, { minPrice: 'abc' }, { minPrice: '1e3' }, { minPrice: Infinity }, { maxPrice: NaN }, { maxPrice: '-5' }, { minPrice: 10, maxPrice: 5 },
    { minPrice: 2 ** 60 }, { minPrice: '9'.repeat(30) },
    { options: 'color:red' }, { options: ['color:red'] }, { options: { a: 1, b: 2, c: 3, d: 4, e: 5 } }, { options: { 'a:b': 'x' } }, { options: { color: { x: 1 } } }, { options: { color: 'x'.repeat(41) } }, { options: { ['k'.repeat(41)]: 'x' } },
    { page: 0 }, { page: -1 }, { page: 1.5 }, { page: 'x' }, { pageSize: 0 }, { pageSize: 101 }, { pageSize: '1000' }, { category: 5 }, { category: 'c'.repeat(201) }
  ];
  for (const o of bad) {
    const r = plain(await C.searchProducts(o));
    assert.equal(r.ok, false, JSON.stringify(o));
    assert.equal(r.reason, 'invalid', JSON.stringify(o));
  }
  assert.equal(calls.length, 0);
  // empty-ish values are treated as absent, numbers and numeric strings are fine
  const r = await C.searchProducts({ q: 'x', sort: '', category: '', minPrice: '', maxPrice: null, options: { color: '', size: undefined, n: 3 }, page: '2', pageSize: '50' });
  assert.equal(r.ok, true);
  const u = calls[0].u;
  assert.deepEqual([...u.searchParams.keys()].sort(), ['option', 'page', 'page_size', 'q']);
  assert.equal(u.searchParams.get('option'), 'n:3');
  assert.equal(u.searchParams.get('page_size'), '50');
  assert.equal((await C.searchProducts(null)).ok, true);
  assert.equal((await C.searchProducts()).ok, true);
});

test('a price filter is a plain non-negative whole number: nothing else is sent in its place', async () => {
  const { C, calls } = make(() => ok());
  await C.searchProducts({ minPrice: 0, maxPrice: 0 });
  assert.equal(calls[0].u.searchParams.get('min_price'), '0');
  assert.equal(calls[0].u.searchParams.get('max_price'), '0');
  assert.equal((await C.searchProducts({ minPrice: '0100' })).ok, true);
  assert.equal(calls[1].u.searchParams.get('min_price'), '100');
  assert.equal((await C.searchProducts({ minPrice: '1 OR 1=1' })).reason, 'invalid');
  assert.equal((await C.searchProducts({ minPrice: '100&max_price=1' })).reason, 'invalid');
});

test('success: products, total, page, pageSize; images of the results are noted like the catalogue', async () => {
  const { C } = make(() => reply(200, { products: [product(1), null, 'x', [], product(2)], total: 7 }));
  const r = plain(await C.searchProducts({ q: 'p', page: 3, pageSize: 2 }));
  assert.equal(r.ok, true);
  assert.deepEqual(r.products.map((p) => p.id), [1, 2], 'anything that is not an object is dropped');
  assert.equal(r.total, 7); assert.equal(r.page, 3); assert.equal(r.pageSize, 2);
});

test('X-Search-Applied: no header on a search = unsupported, and the (unfiltered) list is NOT handed over', async () => {
  const { C } = make(() => reply(200, { products: [product(1), product(2), product(3)], total: 3 }, { applied: false }));
  for (const o of [{ q: 'x' }, { sort: 'newest' }, { inStock: true }, { minPrice: 1 }, { maxPrice: 9 }, { options: { color: 'red' } }]) {
    const r = plain(await C.searchProducts(o));
    assert.deepEqual(r, { ok: false, reason: 'unsupported', error: '' }, JSON.stringify(o));
    assert.ok(!('products' in r));
  }
  // nothing to apply = nothing to confirm (a page of the plain list, or one category)
  assert.equal((await C.searchProducts({ page: 2 })).ok, true);
  assert.equal((await C.searchProducts({ category: 'x', sort: 'default', inStock: false })).ok, true);
});

test('the header must say "1": other values do not count', async () => {
  const { C } = make(() => Promise.resolve({ status: 200, json: () => Promise.resolve({ products: [product(1)], total: 1 }), headers: { get: () => '0' } }));
  assert.equal((await C.searchProducts({ q: 'x' })).reason, 'unsupported');
  const { C: C2 } = make(() => Promise.resolve({ status: 200, json: () => Promise.resolve({ products: [product(1)], total: 1 }), headers: { get: () => 'true' } }));
  assert.equal((await C2.searchProducts({ q: 'x' })).reason, 'unsupported');
});

test('errors: 422 invalid, network offline, other statuses and a malformed body api', async () => {
  let next;
  const { C } = make(() => next());
  next = () => reply(422, { error: { code: 'validation_failed' } });
  assert.equal((await C.searchProducts({ q: 'x' })).reason, 'invalid');
  next = () => Promise.reject(new Error('down'));
  assert.equal((await C.searchProducts({ q: 'x' })).reason, 'offline');
  for (const status of [404, 500, 502, 503]) { next = () => reply(status, { error: 'x' }); const r = await C.searchProducts({ q: 'x' }); assert.equal(r.reason, 'api', String(status)); assert.ok(r.error); }
  next = () => reply(200, { nope: true });
  assert.equal((await C.searchProducts({ q: 'x' })).reason, 'api');
  next = () => reply(200, { products: 'x', total: 1 });
  assert.equal((await C.searchProducts({ q: 'x' })).reason, 'api');
  next = () => reply(200, undefined);
  assert.equal((await C.searchProducts({ q: 'x' })).reason, 'api');
});

test('stale answers: only the newest call resolves with data, older ones say superseded (whatever order the answers come in)', async () => {
  const { C } = make((u) => (u.searchParams.get('q') === 'slow' ? reply(200, { products: [product(9)], total: 1 }, { delay: 60 }) : reply(200, { products: [product(1)], total: 1 }, { delay: 5 })));
  const [a, b] = await Promise.all([C.searchProducts({ q: 'slow' }), C.searchProducts({ q: 'fast' })]);
  assert.equal(a.reason, 'superseded'); assert.equal(a.ok, false);
  assert.equal(b.ok, true); assert.equal(b.products[0].id, 1);
  // the newer call finishes first, the older one answers later: still superseded
  const { C: C2 } = make((u) => reply(200, { products: [product(u.searchParams.get('q') === 'old' ? 9 : 1)], total: 1 }, { delay: u.searchParams.get('q') === 'old' ? 40 : 1 }));
  const p1 = C2.searchProducts({ q: 'old' }), p2 = C2.searchProducts({ q: 'new' });
  const r2 = await p2, r1 = await p1;
  assert.equal(r2.ok, true); assert.equal(r1.reason, 'superseded');
  // an older failure is superseded too (it must not show an error over newer results)
  const { C: C3 } = make((u) => (u.searchParams.get('q') === 'bad' ? Promise.reject(new Error('x')) : ok(1)));
  const q1 = C3.searchProducts({ q: 'bad' }), q2 = C3.searchProducts({ q: 'good' });
  assert.equal((await q1).reason, 'superseded'); assert.equal((await q2).ok, true);
  // even a call refused for its arguments makes the older answers stale
  const { C: C4 } = make(() => reply(200, { products: [product(1)], total: 1 }, { delay: 10 }));
  const s1 = C4.searchProducts({ q: 'x' }), s2 = C4.searchProducts({ minPrice: -1 });
  assert.equal((await s2).reason, 'invalid'); assert.equal((await s1).reason, 'superseded');
});

test('searchProducts sends only the publishable key: no Authorization header, no body', async () => {
  const { C, calls } = make(() => ok());
  await C.searchProducts({ q: 'x' });
  const h = calls[0].init.headers;
  assert.equal(h['X-Publishable-Key'], 'pk_testkey123456');
  assert.equal(h.Authorization, undefined);
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(calls[0].init.body, undefined);
});

test('loadCatalog and the other namespaces are unchanged: the catalogue still reads plain pages without search parameters', async () => {
  const { C, calls } = make((u) => {
    if (u.pathname.endsWith('/products')) return reply(200, { products: [product(1)], total: 1 }, { applied: false });
    if (u.pathname.endsWith('/shipping-methods')) return reply(200, { shipping_methods: [] });
    return reply(200, { categories: [] });
  });
  const r = await C.loadCatalog();
  assert.equal(r.ok, true);
  assert.ok(calls.filter((c) => c.u.pathname.endsWith('/products')).every((c) => ![...c.u.searchParams.keys()].some((k) => ['q', 'sort', 'in_stock', 'min_price', 'max_price', 'option'].includes(k))));
});
