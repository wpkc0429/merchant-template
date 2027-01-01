// What the checkout leaves for the next person at the device (nothing), and three ways back to an order: a delivery that is gone is asked for
// again also while a policy page is read, the link of the note on the order page, and 再買一次 pressed twice.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { json, errBody, conflict } from './booking-helpers.mjs';
import { order, plain } from './shop-helpers.mjs';
import { open } from './checkout-helpers.mjs';
import { domFor } from './dom-helpers.mjs';

const TK = 'shopcommerce:orderAccessToken', CLEARED = '你已經登出，結帳填寫的資料已清除。';
const DOCS = ['privacy', 'returns', 'delivery'].map((k) => ({ key: 'legal-' + k, type_key: 'page', title: '政策 ' + k, published_at: '2027-01-01T00:00:00Z', etag: '"x"', content: { summary: '', body: '<p>內文</p>', hero_image: '' }, meta: {} }));
const docs = (fx) => fx.handle(/^\/content\?/, () => json(200, { schema_version: 1, documents: DOCS }));
const bodies = (t) => t.calls('POST', /^\/guest\/checkout$/).map((c) => plain(c.body));
const DAY = new Date(Date.now() + 30 * 86400000).toLocaleDateString('sv');   // YYYY-MM-DD; a day in the past would be refused
const MINE = ['王小明', '0912345678', '測試路', DAY, 'SECRET10', 'amy@example.com'];
const nobody = (t, why) => { const h = t.ui.html().replace(/placeholder="[^"]*"/g, ''); for (const x of MINE) assert.ok(!h.includes(x), `${why}: ${x}`); };
const isOn = (t) => [...t.ui.html().matchAll(/class="ship is-on"[^>]*data-a="(\d+)"/g)].map((m) => +m[1]);
const tab = (t, o = {}) => open({ p: t.p, storage: t.store, cart: false, ...o });
const login = async (t, email = 'amy@example.com') => { await t.C.member.login({ email, password: 'password1', remember: true }); await t.ui.flush(); };
const typeAll = (t) => { t.fill(); t.type('date', DAY); t.type('promo', 'SECRET10'); t.ui.click('setShip', 2); };
const PROMO = { config: { promoCodes: true } };
const METHODS = [{ id: 1, name: '宅配', carrier: '', flat_rate: 100, is_active: true }, { id: 2, name: '冷藏專送', carrier: '', flat_rate: 60, is_active: true }];
const delivery = (fx, gone) => fx.handle(/^\/shipping-methods/, () => json(200, { shipping_methods: gone() ? METHODS.slice(0, 1) : METHODS }));
const refused = () => errBody(422, 'validation_failed', { details: [{ pointer: '/items/0', message: 'x' }] });

test('signing out empties the whole checkout, whatever page it happens on', async () => {
  for (const at of ['#/account', '#/checkout', '#/legal/privacy', '#/shop']) {
    const t = await open({ signedIn: true, setup: docs, ...PROMO }); typeAll(t); if (at !== '#/checkout') await t.go(at);
    t.ui.click('doLogout'); await t.ui.flush(); nobody(t, at); t.hasNot(CLEARED, 'asked for it'); await t.go('#/checkout'); nobody(t, at); assert.deepEqual(isOn(t), [1], 'the delivery choice starts again');
  }
});

test('another tab: signed out there, or another member signed in there', async () => {
  for (const other of [false, 'seen', 'late']) {   // late: this tab only hears of it at its next refresh
    let mail = 'amy@example.com', n = 0;
    const setup = (fx) => { fx.handle(/^\/me$/, () => json(200, { id: 7, email: mail })); fx.handle(/^\/auth\/(refresh|login)/, () => json(200, { access_token: 'acc', refresh_token: 'ref' + ++n, token_type: 'Bearer', expires_in: 1 })); };
    const t = await open({ enter: false, setup, ...PROMO }); await login(t); await t.go('#/checkout'); typeAll(t);
    const u = await tab(t, { enter: false, setup }); await u.ui.flush(); assert.equal(u.C.member.status().signedIn, true);
    if (other === 'late') t.close();
    await u.C.member.logout(); await t.ui.flush(20);
    if (other) { mail = 'bob@example.com'; await login(u, mail); }
    if (other === 'late') { t.thaw(); await t.C.member.loadProfile(); }
    await t.ui.flush(20); nobody(t, 'other ' + other); assert.deepEqual(isOn(t), [1]); t.has(other ? 'bob@example.com' : CLEARED);
  }
});

test('a session that expired by itself counts as signed out, and the page says why the form is empty', async () => {
  let over = false; const issue = () => json(200, { access_token: 'acc', refresh_token: 'ref', token_type: 'Bearer', expires_in: 1 });
  const t = await open({ enter: false, setup: (fx) => { fx.handle(/^\/auth\/login/, issue); fx.handle(/^\/auth\/refresh/, () => (over ? errBody(401, 'unauthorized') : issue())); } });
  await login(t); await t.go('#/checkout'); t.fill(); over = true; await t.C.member.loadProfile(); await t.ui.flush();
  assert.equal(t.C.member.status().signedIn, false); nobody(t, 'expired'); t.has(CLEARED); assert.match(t.ui.html(), /class="page-note"[\s\S]*href="#\/login"/);
  const e = await open({ signedIn: true, enter: false }); await e.go('#/checkout'); await e.C.member.logout(); await e.ui.flush(); e.hasNot(CLEARED, 'nothing was typed');
});

test('a guest who signs in keeps what was typed and the delivery', async () => {
  for (const way of ['here', 'login page']) {
    const t = await open(PROMO); typeAll(t); if (way !== 'here') await t.go('#/login'); await login(t); if (way !== 'here') await t.go('#/checkout');
    await t.send('ok'); const b = bodies(t)[0]; assert.equal(b.email, 'amy@example.com'); assert.equal(b.shipping_method_id, 2); assert.equal(b.requested_delivery_date, DAY); assert.equal(b.promo_code, 'SECRET10'); assert.equal(b.shipping_address.recipient_name, '王小明');
  }
});

test('an order on its way keeps what was sent; nothing of it is left on the page', async () => {
  const t = await open({ signedIn: true, ...PROMO }); typeAll(t); await t.send('hold'); await t.C.member.logout(); await t.ui.flush(); nobody(t, 'on its way'); const b = bodies(t)[0]; assert.equal(b.shipping_address.recipient_name, '王小明');
  await t.release('ok'); assert.deepEqual(plain(t.p.orders[0].body), b); nobody(t, 'after'); assert.equal(t.p.orders.length, 1); t.hasNot('訂單編號 5'); assert.equal(t.session.get(TK), undefined);
});

test('a delivery that is gone is asked for again, also while a policy page is read, and never replaced', async () => {
  for (const legal of [false, true]) {
    let gone = false; const t = await open({ setup: (fx) => { docs(fx); delivery(fx, () => gone); } });
    t.ui.click('setShip', 2); await t.send('hold'); if (legal) await t.go('#/legal/privacy'); gone = true; await t.release(refused); await t.ui.flush(); if (legal) await t.go('#/checkout');
    assert.deepEqual(isOn(t), [], String(legal)); t.has('請重新選擇配送方式'); await t.send(); assert.equal(bodies(t).length, 1); t.ui.click('setShip', 1); await t.send('ok'); assert.equal(bodies(t).at(-1).shipping_method_id, 1);
  }
});

test('back from a policy page to a screen without that link: the focus goes to the title', async () => {
  const t = await open({ setup: docs }), dom = domFor(t), q = (s) => t.appEl.querySelector(s);
  await t.send('hold'); dom.focus(q('.summary__go [data-legal="privacy"]')); await t.go('#/legal/privacy'); await t.release(() => json(201, { order: order({}) })); dom.focus(q('.legal__back a')); await t.go('#/checkout');
  t.has('訂單編號 5。'); assert.ok(dom.active()); assert.equal(dom.active().localName, 'h1');
});

test('查看這筆訂單 on the order page reads the order that was just made', async () => {
  let n = 0; const t = await open({ enter: false, setup: (fx) => fx.handle(/^\/guest\/order$/, ({ auth }) => { n++; return json(200, order({ id: auth === 'Bearer tok-5' ? 5 : 77 })); }) }), dom = domFor(t);
  t.session.set(TK, 'old'); await t.go('#/checkout'); t.fill(); await t.send('hold'); await t.go('#/order-status'); t.has('訂單 #77'); await t.release('ok'); t.has('單號 5。');
  const before = n, act = t.appEl.querySelector('.page-note a').getAttribute('data-act'); t.ui.click(act); await t.ui.flush(); t.has('訂單 #5'); t.hasNot('訂單 #77'); assert.equal(n, before + 1); assert.doesNotMatch(t.ui.html(), /class="page-note"/); assert.equal(dom.active() && dom.active().localName, 'h1');
});

test('再買一次 adds once, then offers only the way to checkout; again when nothing was added or the bag is empty', async () => {
  const start = async (member, sku) => {
    let st = 0; const items = [{ sku_id: sku, product_id: 1, product_title: '玫瑰', quantity: 1, price_amount: 1000, line_total: 1000 }];
    const t = await open({ enter: false, cart: false, signedIn: member, setup: (fx) => { fx.handle(/^\/(orders\/5|guest\/order)$/, () => json(200, order({ status: st, items }))); fx.handle(/^\/orders\/5\/shipments$/, () => json(200, { shipments: [] })); fx.handle(/^\/guest\/order\/payments$/, () => conflict('order_cancelled')); } });
    if (member) await t.go('#/account/orders/5'); else { t.session.set(TK, 'tok-5'); await t.go('#/order-status'); st = 1; t.ui.click('payAgain'); await t.ui.flush(); }
    return t;
  };
  for (const member of [false, true]) {
    const t = await start(member, 11), btn = () => /data-act="rebuy"/.test(t.ui.html()), dom = domFor(t); assert.ok(btn(), String(member));
    t.ui.click('rebuy'); assert.equal(t.C.cart.count(), 1); assert.ok(!btn()); assert.equal(t.ui.html().split('>前往結帳<').length, 2, 'one link'); assert.ok(dom.active().hasAttribute('data-rebought')); t.ui.click('rebuy'); await t.ui.flush(); assert.equal(t.C.cart.count(), 1, 'pressed twice');
    t.C.cart.lines().forEach((l) => t.C.cart.remove(l.key)); t.ui.click('bagNoteOk'); assert.ok(btn(), 'the bag is empty again'); t.ui.click('rebuy'); assert.equal(t.C.cart.count(), 1);
    const none = await start(member, 99); none.ui.click('rebuy'); none.has('沒有商品可以加入購物袋。'); assert.match(none.ui.html(), /data-act="rebuy"/);
  }
});
