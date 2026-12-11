// Guard tests for ShopCommerce.variants and cart.addFromOrder (v0.6.0): what scripts/check-layers.mjs enforces about them.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { TEMPLATE, tmp, cleanup, node, read, write, copyHeaderFiles } from './helpers.mjs';

after(cleanup);
const layers = (d) => node(['scripts/check-layers.mjs', '--check'], d);
// A storefront-only scratch copy of public/ (as a merchant repo, or as the template), re-locked.
const fresh = (asTemplate = false) => {
  const dir = tmp('mt-variants-');
  cpSync(path.join(TEMPLATE, 'public'), path.join(dir, 'public'), { recursive: true });
  mkdirSync(path.join(dir, 'scripts'));
  cpSync(path.join(TEMPLATE, 'scripts/check-layers.mjs'), path.join(dir, 'scripts/check-layers.mjs'));
  copyHeaderFiles(dir);
  const tj = JSON.parse(readFileSync(path.join(TEMPLATE, 'template.json'), 'utf8')); tj.isTemplate = asTemplate;
  writeFileSync(path.join(dir, 'template.json'), JSON.stringify(tj));
  if (!asTemplate) writeFileSync(path.join(dir, 'public/config.js'), readFileSync(path.join(dir, 'public/config.js'), 'utf8').replace('REPLACE_WITH_PLATFORM_API_BASE', 'https://api.example.com').replace('REPLACE_WITH_PUBLISHABLE_KEY', 'pk_test_1234567890'));
  const u = node(['scripts/check-layers.mjs', '--update'], dir);
  assert.equal(u.status, 0, u.out);
  return { dir };
};
const withApp = (d, extra) => write(d, 'public/app.js', read(d, 'public/app.js') + '\n' + extra + '\n');

test('the shipped template passes with the variants surface in place', () => {
  const d = fresh(true).dir;
  const r = layers(d);
  assert.equal(r.status, 0, r.out);
});

test('check-layers: a design layer may call only the documented ShopCommerce.variants functions', () => {
  const d = fresh().dir;
  const orig = read(d, 'public/app.js');
  for (const ok of [
    'var a = window.ShopCommerce.variants.axes({}, {});',
    'var b = ShopCommerce.variants.label(null) + ShopCommerce.variants.priceRange({}).min;',
    'ShopCommerce.cart.addFromOrder({}, []);'
  ]) { write(d, 'public/app.js', orig); withApp(d, ok); const r = layers(d); assert.equal(r.status, 0, ok + '\n' + r.out); }
  for (const [bad, re] of [
    ['ShopCommerce.variants.hidden({});', /ShopCommerce\.variants\.hidden is not in commerce\/public-api\.json/],
    ['var v = ShopCommerce.variants;', /bare ShopCommerce\.variants/],
    ['var S = window.ShopCommerce; S.variants.internal();', /variants\.internal is not in/],
    ['ShopCommerce.cart.rawLines();', /cart\.rawLines is not in/]
  ]) { write(d, 'public/app.js', orig); withApp(d, bad); const r = layers(d); assert.equal(r.status, 1, bad); assert.match(r.out, re, bad); }
});

test('check-layers: public-api.json must list exactly what ShopCommerce.variants exports, and variants must be frozen', () => {
  const d = fresh().dir;
  const api = JSON.parse(read(d, 'public/commerce/public-api.json'));
  assert.deepEqual(api['ShopCommerce.variants'].slice().sort(), ['axes', 'defaultSelection', 'label', 'priceRange', 'resolve']);
  assert.ok(api['ShopCommerce.cart'].includes('addFromOrder'));
  const keep = JSON.stringify(api, null, 2);
  api['ShopCommerce.variants'].push('hidden');
  write(d, 'public/commerce/public-api.json', JSON.stringify(api, null, 2));
  let r = layers(d); assert.equal(r.status, 1); assert.match(r.out, /public-api\.json variants != exports/);
  api['ShopCommerce.variants'] = api['ShopCommerce.variants'].filter((n) => n !== 'hidden' && n !== 'label');
  write(d, 'public/commerce/public-api.json', JSON.stringify(api, null, 2));
  r = layers(d); assert.equal(r.status, 1); assert.match(r.out, /public-api\.json variants != exports/);
  write(d, 'public/commerce/public-api.json', keep);
  // an export that is not frozen by checkout.js is refused
  write(d, 'public/commerce/checkout.js', read(d, 'public/commerce/checkout.js').replace('if (C.variants) Object.freeze(C.variants);', ''));
  r = layers(d); assert.equal(r.status, 1); assert.match(r.out, /variants must be frozen/);
});

test('check-layers: index.html must load commerce/variants.js before checkout.js (error in the template, warning in a merchant repo)', () => {
  const m = fresh().dir, t = fresh(true).dir;
  const tag = '<script src="commerce/variants.js"></script>\n';
  const strip = (s) => s.replace(/<!-- variants\.js[^>]*-->\n/, '').replace(tag, '');
  for (const d of [m, t]) assert.ok(read(d, 'public/index.html').includes(tag));
  write(m, 'public/index.html', strip(read(m, 'public/index.html')));
  let r = layers(m);
  assert.equal(r.status, 0, r.out); assert.match(r.out, /does not load commerce\/variants\.js/);
  write(t, 'public/index.html', strip(read(t, 'public/index.html')));
  r = layers(t); assert.equal(r.status, 1); assert.match(r.out, /does not load commerce\/variants\.js/);
  // after checkout.js is an error in both
  const late = strip(read(m, 'public/index.html')).replace('<script src="commerce/checkout.js"></script>', '<script src="commerce/checkout.js"></script>\n' + tag);
  write(m, 'public/index.html', late);
  r = layers(m); assert.equal(r.status, 1); assert.match(r.out, /after commerce\/checkout\.js/);
  // anywhere before checkout.js is fine (a merchant that follows the changelog line puts it right before checkout.js)
  write(m, 'public/index.html', strip(read(m, 'public/index.html')).replace('<script src="commerce/checkout.js"></script>', tag + '<script src="commerce/checkout.js"></script>'));
  r = layers(m); assert.equal(r.status, 0, r.out); assert.doesNotMatch(r.out, /does not load commerce[/]variants/);
});

test('check-layers: the design layer still cannot reach storage or the network to build its own cart or variants', () => {
  const d = fresh().dir;
  const orig = read(d, 'public/app.js');
  for (const bad of ["localStorage.setItem('shopcommerce:cart:x', '[]');", "var k = 'shopcommerce:cart:abc';", "fetch('/api/v1/site/products');"]) {
    write(d, 'public/app.js', orig); withApp(d, bad);
    assert.equal(layers(d).status, 1, bad);
  }
});

test('check-layers: variants.js must come after api.js, and no commerce script may be async, deferred or a module', () => {
  const m = fresh().dir;
  const orig = read(m, 'public/index.html');
  const tag = '<script src="commerce/variants.js"></script>\n';
  write(m, 'public/index.html', orig.replace(/<!-- variants\.js[^>]*-->\n/, '').replace(tag, '').replace('<script src="commerce/api.js"></script>', tag + '<script src="commerce/api.js"></script>'));
  let r = layers(m); assert.equal(r.status, 1); assert.match(r.out, /before commerce\/api\.js/);
  for (const attr of ['async', 'defer', 'type="module"']) {
    write(m, 'public/index.html', orig.replace('<script src="commerce/variants.js">', `<script ${attr} src="commerce/variants.js">`));
    r = layers(m); assert.equal(r.status, 1, attr); assert.match(r.out, /plain blocking classic script/, attr);
  }
  write(m, 'public/index.html', orig.replace('<script src="commerce/cart.js">', '<script async src="commerce/cart.js">'));
  r = layers(m); assert.equal(r.status, 1); assert.match(r.out, /commerce\/cart\.js must be a plain/);
  write(m, 'public/index.html', orig.replace('<script src="commerce/variants.js">', '<script type="text/javascript" src="commerce/variants.js">'));
  r = layers(m); assert.equal(r.status, 0, r.out);
});
