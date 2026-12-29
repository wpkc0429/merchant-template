// Guard tests for ShopCommerce.member (v0.6.0): what scripts/check-layers.mjs enforces about the customer-account surface.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { TEMPLATE, tmp, cleanup, node, read, write, copyHeaderFiles } from './helpers.mjs';

after(cleanup);
const layers = (d) => node(['scripts/check-layers.mjs', '--check'], d);
const fresh = (asTemplate = false) => {
  const dir = tmp('mt-member-');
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
const tag = '<script src="commerce/member.js"></script>\n';
const stripTag = (s) => s.replace(/<!-- member\.js[^>]*-->\n/, '').replace(tag, '');

test('the shipped template passes with the member surface in place', () => {
  const r = layers(fresh(true).dir);
  assert.equal(r.status, 0, r.out);
});

test('check-layers: a design layer may call only the documented ShopCommerce.member functions', () => {
  const d = fresh().dir;
  const orig = read(d, 'public/app.js');
  for (const ok of [
    'var s = window.ShopCommerce.member.status();',
    'ShopCommerce.member.login({ email: "a@b.cc", password: "x", remember: true }).then(function () {});',
    'var off = ShopCommerce.member.onChange(function () {});'
  ]) { write(d, 'public/app.js', orig); withApp(d, ok); const r = layers(d); assert.equal(r.status, 0, ok + '\n' + r.out); }
  for (const [bad, re] of [
    ['ShopCommerce.member.accessToken();', /ShopCommerce\.member\.accessToken is not in commerce\/public-api\.json/],
    ['var m = ShopCommerce.member;', /bare ShopCommerce\.member/],
    ['var S = window.ShopCommerce; S.member.refresh();', /member\.refresh is not in/],
    ['ShopCommerce.member.token;', /member\.token is not in/]
  ]) { write(d, 'public/app.js', orig); withApp(d, bad); const r = layers(d); assert.equal(r.status, 1, bad); assert.match(r.out, re, bad); }
});

test('check-layers: a design layer cannot touch the session key, storage or the network', () => {
  const d = fresh().dir;
  const orig = read(d, 'public/app.js');
  for (const bad of [
    "var k = 'shopcommerce:member:abc';",
    "localStorage.getItem('shopcommerce:member:abc');",
    "sessionStorage.setItem('x', '1');",
    "fetch('/api/v1/site/auth/login', { method: 'POST' });",
    "var u = '/api/v1/site/auth/refresh';"
  ]) { write(d, 'public/app.js', orig); withApp(d, bad); assert.equal(layers(d).status, 1, bad); }
});

test('check-layers: public-api.json must list exactly what ShopCommerce.member exports, and member must be frozen', () => {
  const d = fresh().dir;
  const api = JSON.parse(read(d, 'public/commerce/public-api.json'));
  assert.deepEqual(api['ShopCommerce.member'].slice().sort(), ['cancelOrder', 'completePasswordReset', 'confirmEmail', 'deleteAddress', 'listAddresses', 'listOrders', 'loadOrder', 'loadOrderShipments', 'loadPointHistory', 'loadProfile', 'login', 'logout', 'onChange', 'ready', 'register', 'requestPasswordReset', 'resendVerification', 'saveAddress', 'startPayment', 'status']);
  const keep = JSON.stringify(api, null, 2);
  api['ShopCommerce.member'].push('hidden');
  write(d, 'public/commerce/public-api.json', JSON.stringify(api, null, 2));
  let r = layers(d); assert.equal(r.status, 1); assert.match(r.out, /public-api\.json member != exports/);
  api['ShopCommerce.member'] = api['ShopCommerce.member'].filter((n) => n !== 'hidden' && n !== 'logout');
  write(d, 'public/commerce/public-api.json', JSON.stringify(api, null, 2));
  r = layers(d); assert.equal(r.status, 1); assert.match(r.out, /public-api\.json member != exports/);
  write(d, 'public/commerce/public-api.json', keep);
  write(d, 'public/commerce/checkout.js', read(d, 'public/commerce/checkout.js').replace('if (C.member) Object.freeze(C.member);', ''));
  r = layers(d); assert.equal(r.status, 1); assert.match(r.out, /member must be frozen/);
});

test('check-layers: index.html must load commerce/member.js after api.js and before checkout.js (error in the template, warning in a merchant repo)', () => {
  const m = fresh().dir, t = fresh(true).dir;
  for (const d of [m, t]) assert.ok(read(d, 'public/index.html').includes(tag));
  write(m, 'public/index.html', stripTag(read(m, 'public/index.html')));
  let r = layers(m);
  assert.equal(r.status, 0, r.out); assert.match(r.out, /does not load commerce\/member\.js/);
  write(t, 'public/index.html', stripTag(read(t, 'public/index.html')));
  r = layers(t); assert.equal(r.status, 1); assert.match(r.out, /does not load commerce\/member\.js/);
  const co = '<script src="commerce/checkout.js"></script>';
  write(m, 'public/index.html', stripTag(read(m, 'public/index.html')).replace(co, co + '\n' + tag));
  r = layers(m); assert.equal(r.status, 1); assert.match(r.out, /member\.js after commerce\/checkout\.js/);
  write(m, 'public/index.html', stripTag(read(m, 'public/index.html')).replace('<script src="commerce/api.js"></script>', tag + '<script src="commerce/api.js"></script>'));
  r = layers(m); assert.equal(r.status, 1); assert.match(r.out, /before commerce\/api\.js/);
  // booking.js uses the member session, so between booking.js and checkout.js is too late; right before booking.js is fine
  write(m, 'public/index.html', stripTag(read(m, 'public/index.html')).replace(co, tag + co));
  r = layers(m); assert.equal(r.status, 1); assert.match(r.out, /booking\.js before commerce\/member\.js/);
  const bk = '<script src="commerce/booking.js"></script>';
  write(m, 'public/index.html', stripTag(read(m, 'public/index.html')).replace(bk, tag + bk));
  r = layers(m); assert.equal(r.status, 0, r.out); assert.doesNotMatch(r.out, /does not load commerce[/]member/);
  for (const attr of ['async', 'defer', 'type="module"']) {
    write(m, 'public/index.html', read(m, 'public/index.html').replace('<script src="commerce/member.js">', `<script ${attr} src="commerce/member.js">`));
    r = layers(m); assert.equal(r.status, 1, attr); assert.match(r.out, /plain blocking classic script/, attr);
    write(m, 'public/index.html', read(m, 'public/index.html').replace(`<script ${attr} src="commerce/member.js">`, '<script src="commerce/member.js">'));
  }
});

test('the locked member.js has no way to leak: only two words reach other tabs, nothing is logged, the URL is never touched', () => {
  const src = readFileSync(path.join(TEMPLATE, 'public/commerce/member.js'), 'utf8');
  const posts = [...src.matchAll(/postMessage\(([^)]*)\)/g)].map((m) => m[1]);
  assert.deepEqual(posts, ['msg']);
  assert.deepEqual([...new Set([...src.matchAll(/tell\('(\w+)'\)/g)].map((m) => m[1]))].sort(), ['login', 'logout']);
  assert.ok(!/console\./.test(src), 'nothing is logged');
  assert.ok(!/location\.(href|hash|search)|history\./.test(src), 'member.js never touches the URL');
});
