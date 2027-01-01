// An order access token that is over, what the site changed in the bag, one bag for several tabs, and the note of a line.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { json, errBody, order, plain, PRODUCT, SKU } from './shop-helpers.mjs';
import { open, MOVED } from './checkout-helpers.mjs';

const TK = 'shopcommerce:orderAccessToken', OVER = '這個訂單連結已經失效。', ELSE = '購物袋剛才在另一個分頁改過，請再確認內容與金額。';
const gone = () => errBody(401, 'unauthorized');
const tab = (t, o = {}) => open({ p: t.p, storage: t.store, cart: false, ...o });
const bagKey = (t) => [...t.store.keys()].find((k) => /^shopcommerce:cart:/.test(k));
const stored = (t) => JSON.parse(t.store.get(bagKey(t))).map((l) => [l.skuId, l.msg, l.qty]);
const mine = (t) => plain(t.C.cart.lines()).map((l) => [l.skuId, l.msg, l.qty]);
const S2 = { ...SKU, id: 12, options: { size: 'L' }, price_amount: 1500 }, P2 = { ...PRODUCT, skus: [SKU, S2] };
/** A shop with a stored order token; read/pay/cancel: how the platform answers now. */
async function holder(o = {}) {
  const w = { read: () => json(200, order()), pay: () => errBody(500, 'x'), cancel: gone, ...o };
  const t = await open({ enter: false, cart: false, signedIn: o.signedIn, setup: (fx) => {
    fx.handle(/^\/guest\/order$/, () => w.read()); fx.handle(/^\/guest\/order\/payments$/, () => w.pay()); fx.handle(/^\/guest\/order\/cancel$/, () => w.cancel());
  } });
  t.w = w; t.session.set(TK, 'tok-old'); return t;
}

/* ---------- the token of an order ---------- */

test('core: a token that is over has a reason of its own and is dropped, wherever it is found out', async () => {
  for (const [name, run] of [['loadOrderStatus', (C) => C.checkout.loadOrderStatus()], ['startPayment', (C) => C.checkout.startPayment('tok-old')], ['cancelOrder', (C) => C.checkout.cancelOrder()], ['confirmCancel', (C) => C.checkout.confirmCancel(5, { guest: true })]]) {
    const t = await holder({ read: gone, pay: gone }); const r = plain(await run(t.C));
    assert.equal(r.reason, 'token_expired', name); assert.equal(t.C.checkout.getOrderToken(), '', name);
    if (name === 'loadOrderStatus') { assert.equal(r.ok, false); assert.match(r.error, /已經失效.*email 登入或註冊/); assert.equal((await t.C.checkout.loadOrderStatus()).reason, 'no_token'); }
    if (name === 'startPayment') assert.deepEqual([r.kind, r.status], ['failed', 401]);
  }
});

test('core: only the platform saying so counts, and the token of another order stays', async () => {
  for (const [answer, reason] of [[() => json(401, null), 'api'], [() => json(401, { error: { code: 'x' } }), 'api'], [() => errBody(500, 'internal'), 'api'], [() => errBody(404, 'unknown_publishable_key'), 'api'], [() => errBody(503, 'site_disabled'), 'api']]) {
    const t = await holder({ read: answer }); assert.equal((await t.C.checkout.loadOrderStatus()).reason, reason); assert.equal(t.C.checkout.getOrderToken(), 'tok-old');
  }
  const t = await holder({ pay: gone }); t.session.set(TK, 'tok-new'); assert.equal((await t.C.checkout.startPayment('tok-old')).reason, 'token_expired'); assert.equal(t.C.checkout.getOrderToken(), 'tok-new');
});

test('the order page says that the link is over and leads on, and the empty bag does not link to it any more', async () => {
  const t = await holder({ read: gone }); await t.go('#/order-status');
  t.has(OVER); t.has('請用下單時填寫的 email 登入或註冊會員，就能查看訂單；也可以與我們聯絡。'); t.hasNot('稍後再試'); assert.match(t.ui.html(), /href="#\/login"[^]*href="#\/register"/);
  await t.go('#/checkout'); t.has('購物袋是空的'); t.hasNot('查看剛才的訂單');
  await t.go('#/order-status'); t.has('找不到這筆訂單的存取資訊。'); t.has('請用下單時填寫的 email 登入或註冊會員');
  const m = await holder({ read: gone, signedIn: true }); await m.go('#/order-status'); m.has(OVER); m.has('我的訂單'); m.hasNot('註冊會員'); assert.match(m.ui.html(), /data-link-over[^]*href="#\/account\/orders"/);
});

test('paying with a token that is over: on the order page and right after the order', async () => {
  const t = await holder({ pay: gone }); await t.go('#/order-status'); t.has('訂單 #5'); t.ui.click('payAgain'); await t.ui.flush(); t.has(OVER); t.hasNot('目前打不開付款頁'); assert.equal(t.C.checkout.getOrderToken(), '');
  const u = await open({ setup: (fx) => { let n = 0; fx.handle(/^\/guest\/order\/payments$/, () => (n++ ? gone() : errBody(500, 'x'))); } });
  await u.send(); u.has('訂單編號 5。'); u.ui.click('payAgain'); await u.ui.flush(); u.has('訂單編號 5。' + OVER); assert.match(u.ui.html(), /href="#\/register"/); assert.doesNotMatch(u.ui.html(), /data-act="payAgain"|href="#\/order-status"/);
});

/* ---------- what changed in the bag ---------- */

test('core: reconcile says what changed on every line, and nothing about the others', async () => {
  const t = await open({ enter: false }), C = t.C; C.cart.add(P2, S2, '', 3, '', null); C.cart.add(P2, S2, '', 1, '生日快樂', null);
  assert.deepEqual(plain(C.cart.reconcile([P2])), { removed: 0, soldOut: 0, changes: [] });
  const r = plain(C.cart.reconcile([{ ...P2, skus: [{ ...SKU, price_amount: 1200 }, { ...S2, stock_qty: 2 }] }]));
  assert.deepEqual(r.changes, [{ key: '11::', name: '玫瑰', variant: 'M', removed: '', qty: null, price: { from: 1000, to: 1200 } }, { key: '12::', name: '玫瑰', variant: 'L', removed: '', qty: { from: 3, to: 2 }, price: null }]);
  assert.deepEqual(plain(C.cart.reconcile([{ ...P2, skus: [{ ...SKU, stock_qty: 0 }] }])).changes.map((c) => [c.key, c.removed]), [['11::', 'sold_out'], ['12::', 'gone'], ['12::生日快樂', 'gone']]);
});

/** The bag as an earlier visit left it, opened while the catalogue has other prices and stock. */
async function later(skus, route = '#/cart') {
  const a = await open({ enter: false }); a.C.cart.add(P2, S2, '', 3, '', null); a.close();
  const t = await open({ enter: false, storage: new Map(a.store), cart: false, setup: (fx) => fx.handle(/^\/products/, () => json(200, { products: [{ ...P2, skus: skus() }], total: 1 })) });
  await t.go(route); return t;
}

test('the bag and the checkout keep saying what the site changed until it was read', async () => {
  const t = await later(() => [{ ...SKU, price_amount: 1200 }, { ...S2, stock_qty: 2 }], '#/checkout'), P = '「玫瑰（M）」的價格從 NT$1,000 改為 NT$1,200。', Q = '「玫瑰（L）」庫存不足，數量從 3 改為 2。';
  t.has('購物袋有變動'); t.has(P); t.has(Q); await t.go('#/shop'); t.hasNot(P); t.ui.click('openCart'); t.has(P); t.has(Q);
  t.ui.click('bagNoteOk'); t.hasNot('購物袋有變動'); await t.go('#/checkout'); t.hasNot(P);
  const u = await later(() => [{ ...S2 }], '#/checkout'); u.has('「玫瑰（M）」已售完或下架，已從購物袋移除。'); u.hasNot('「玫瑰（L）」');
});

test('a line that changes twice is compared with what was last read; the way back leaves no note', async () => {
  let price = 1200; const t = await later(() => [{ ...SKU, price_amount: price }, S2], '#/checkout'); t.has('從 NT$1,000 改為 NT$1,200'); t.fill();
  const refuse = () => errBody(422, 'validation_failed', { details: [{ pointer: '/items/0/quantity', message: 'x' }] });
  price = 1400; await t.send(refuse); await t.ui.flush(); t.has('從 NT$1,000 改為 NT$1,400'); t.hasNot('1,200'); t.has('有商品目前無法購買，請到購物袋調整數量或移除，再重新送出。'); t.hasNot('已更新購物袋數量');
  price = 1000; await t.send(refuse); await t.ui.flush(); t.hasNot('購物袋有變動');
  await t.send(); t.has('訂單編號 5。');
});

/* ---------- several tabs ---------- */

test('an order made in one tab takes the bag of the other along, and a later change does not bring it back', async () => {
  const t = await open(), u = await tab(t, { enter: false }); await u.go('#/cart'); u.ui.click('openCart'); u.has('玫瑰');
  await t.send(); t.has('訂單編號 5。'); await u.ui.flush(); assert.deepEqual(mine(u), []); u.has('購物袋是空的'); u.hasNot('NT$1,000');
  u.ui.click('lineInc', '11::'); u.C.cart.add(P2, S2, '', 1, '', null); assert.deepEqual(stored(u), [[12, '', 1]]); await t.ui.flush(); assert.deepEqual(mine(t), [[12, '', 1]]);
});

test('the same while the news has not arrived yet: every change starts from the stored bag', async () => {
  const t = await open({ enter: false }), u = await tab(t, { enter: false }); t.close(); u.close();   // no `storage` event reaches either
  t.C.cart.add(P2, S2, '', 2, '', null); u.C.cart.inc('11::'); assert.deepEqual(stored(t), [[11, '', 2], [12, '', 2]]);
  t.C.cart.dec('12::'); assert.deepEqual(stored(t), [[11, '', 2], [12, '', 1]]); u.C.cart.remove('11::'); assert.deepEqual(stored(t), [[12, '', 1]]);
  t.C.cart.inc('11::'); assert.deepEqual(stored(t), [[12, '', 1]], 'what was removed there stays away'); u.C.cart.inc('12::'); assert.equal(t.C.cart.setNote('12::', '早安').ok, true); assert.deepEqual(stored(t), [[12, '早安', 2]]);
  u.C.cart.reconcile([P2]); assert.deepEqual(stored(t), [[12, '早安', 2]]);
  t.C.cart.add(P2, SKU, '', 1, '', null); assert.deepEqual(stored(t), [[12, '早安', 2], [11, '', 1]]); u.C.cart.add(P2, SKU, '', 1, '', null); assert.deepEqual(stored(t), [[12, '早安', 2], [11, '', 2]]);
});

for (const heard of [true, false]) test(`an order takes what it was made of; what another tab put in meanwhile stays${heard ? '' : ', also when this tab has not heard of it'}`, async () => {
  const t = await open(), u = await tab(t, { enter: false }); await t.send('hold'); if (!heard) t.close(); u.C.cart.add(P2, S2, '', 1, '', null); u.C.cart.inc('11::'); await u.ui.flush(); await t.release('ok');
  assert.deepEqual(t.p.orders[0].body.items.map((i) => [i.sku_id, i.quantity]), [[11, 1]]); assert.deepEqual(stored(t), [[11, '', 1], [12, '', 1]]); await u.ui.flush(); assert.deepEqual(mine(u), [[11, '', 1], [12, '', 1]]);
});

test('checkout says that the bag was changed in another tab, once; other pages just show it', async () => {
  const t = await open(), u = await tab(t, { enter: false }); u.C.cart.add(P2, S2, '', 1, '', null); u.C.cart.inc('12::'); await t.ui.flush();
  t.has(ELSE); t.has('NT$4,000'); assert.equal(t.ui.text().split(ELSE).length, 2); t.ui.click('bagNoteOk'); t.hasNot(ELSE);
  await t.go('#/shop'); u.C.cart.inc('12::'); await t.ui.flush(); assert.equal(t.C.cart.count(), 4); await t.go('#/checkout'); t.hasNot(ELSE);
});

test('a page that comes back from the back/forward cache takes the stored bag over; nothing changed: nothing is told', async () => {
  const t = await open({ enter: false }), u = await tab(t, { enter: false }); let told = 0; const stop = t.C.cart.onChange(() => { told++; }); t.close();
  t.fire('pageshow', { persisted: true }); assert.equal(told, 0); u.C.cart.clear(); t.fire('pageshow', { persisted: false }); assert.equal(told, 0); t.fire('pageshow', { persisted: true });
  assert.equal(told, 1); assert.deepEqual(mine(t), []); stop(); u.C.cart.add(P2, S2, '', 1, '', null); t.fire('pageshow', { persisted: true }); assert.equal(told, 1); assert.equal(t.C.cart.count(), 1);
  assert.equal(typeof t.C.cart.onChange(null), 'function'); t.C.cart.onChange(() => { throw new Error('x'); }); u.C.cart.clear(); t.fire('storage', { key: null, newValue: null }); assert.equal(t.C.cart.count(), 0); t.has('你的商店');
});

test('blocked or full storage: the page keeps its own bag, as before', async () => {
  for (const fail of ['all', 'write']) {
    const t = await open({ enter: false }); t.store.fail = fail; t.C.cart.add(P2, S2, '', 1, '', null); t.C.cart.inc('12::'); t.fire('pageshow', { persisted: true }); assert.deepEqual(mine(t), [[11, '', 1], [12, '', 2]], fail);
    await t.go('#/checkout'); t.fill(); await t.send(); t.has('訂單編號 5。'); assert.deepEqual(mine(t), []);
  }
});

/* ---------- the note of a line ---------- */

test('core: setNote keeps place and quantity, joins an equal line, and never goes over the stock', async () => {
  const t = await open({ enter: false, cart: false }), c = t.C.cart; c.add(P2, SKU, '', 2, '甲', null); c.add(P2, S2, '', 1, '', null); c.add(P2, SKU, '', 3, '乙', null);
  assert.deepEqual(plain(c.setNote('11::甲', '丙')), { ok: true, key: '11::丙' }); assert.deepEqual(stored(t), [[11, '丙', 2], [12, '', 1], [11, '乙', 3]]);
  assert.deepEqual(plain(c.setNote('11::甲', 'x')), { ok: false, reason: 'not_found' }); assert.equal(c.setNote('11::丙', '丙').ok, true); assert.deepEqual(stored(t), [[11, '丙', 2], [12, '', 1], [11, '乙', 3]]);
  assert.equal(c.setNote('11::丙', '乙').key, '11::乙'); assert.deepEqual(stored(t), [[11, '乙', 5], [12, '', 1]]);
  c.add(P2, SKU, '', 5 - 1, '', null); assert.equal(c.count(), 10); c.inc('11::'); assert.deepEqual(plain(c.setNote('11::', '乙')), { ok: false, reason: 'stock_limit' }); assert.deepEqual(stored(t), [[11, '乙', 5], [12, '', 1], [11, '', 5]]);
  assert.equal(c.setNote('12::', null).key, '12::');
});

test('the note is changed in the bag, on both layouts', async () => {
  for (const at of ['drawer', 'page']) {
    const t = await open({ enter: false, cart: false }); t.C.cart.add(P2, SKU, '', 2, '生日快樂', null); t.C.cart.add(P2, S2, '', 1, '', null);
    if (at === 'page') { t.sb.innerWidth = 390; t.fire('resize'); await t.go('#/cart'); } else t.ui.click('openCart');
    assert.equal(t.ui.html().match(/data-act="noteEdit"/g).length, 1, 'only where something was written'); t.ui.click('noteEdit', '11::生日快樂'); assert.match(t.ui.html(), /data-k="line-note"[^>]*maxlength="500"[^>]*>生日快樂</);
    t.ui.input('input:linenote', '祝'.repeat(501)); t.ui.click('noteSave'); t.has('最多 500 字。'); t.ui.input('input:linenote', '<b>永遠幸福</b> '); t.ui.click('noteSave');
    assert.deepEqual(stored(t)[0], [11, '<b>永遠幸福</b>', 2]); assert.ok(!t.ui.html().includes('<b>永遠')); assert.doesNotMatch(t.ui.html(), /data-k="line-note"/);
    t.ui.click('noteEdit', '11::<b>永遠幸福</b>'); t.ui.input('input:linenote', 'x'); t.ui.click('noteCancel'); assert.equal(stored(t)[0][1], '<b>永遠幸福</b>');
    t.ui.click('noteEdit', '11::<b>永遠幸福</b>'); const u = await tab(t, { enter: false }); u.C.cart.remove('11::<b>永遠幸福</b>'); await t.ui.flush(); assert.doesNotMatch(t.ui.html(), /data-k="line-note"/);
  }
});

test('a note that is too long can be made shorter without taking the line out', async () => {
  const t = await open({ cart: false, enter: false }); t.C.cart.add(P2, SKU, '', 1, '祝'.repeat(501), null); await t.go('#/checkout'); t.fill(); await t.send(); assert.equal(t.keys().length, 0); t.has('請打開購物袋把它改短');
  t.ui.click('openCart'); t.ui.click('noteEdit', '11::' + '祝'.repeat(501)); t.ui.input('input:linenote', '祝福'); t.ui.click('noteSave'); t.ui.click('closeCart'); await t.send(); assert.equal(t.p.orders[0].body.items[0].gift_message, '祝福');
});

/* ---------- follow-ups of the review ---------- */

const A = '11::甲', SAME = '內容不變再送出一次';
const sent = (t, i = 0) => t.calls('POST', /\/guest\/checkout$/)[i].body.items.map((x) => [x.sku_id, x.gift_message, x.quantity]);
/** A bag with one line with the note 甲, its field open with `text`. */
async function editing(text = '乙', o = {}) {
  const t = await open({ enter: false, cart: false, ...o }); t.C.cart.add(P2, SKU, '', 1, '甲', null); t.ui.click('openCart'); t.ui.click('noteEdit', A); t.ui.input('input:linenote', text); return t;
}
const field = (t) => /data-k="line-note"/.test(t.ui.html());

test('core: without a listener another tab changes nothing here; the next change follows', async () => {
  const t = await holder(), { sandbox } = await import('./booking-helpers.mjs');
  const old = sandbox({ fx: t.fx, storage: t.store }); t.C.cart.add(P2, SKU, '', 1, '', null); old.fire('pageshow', { persisted: true }); await t.ui.flush(); assert.deepEqual(mine(old), []);   // an app.js that never asked
  old.C.cart.add(P2, S2, '', 1, '', null); assert.deepEqual(mine(old), [[11, '', 1], [12, '', 1]]); await t.ui.flush();
  t.C.cart.inc('11::'); await t.ui.flush(); assert.deepEqual(mine(old), [[11, '', 1], [12, '', 1]]); old.C.cart.reconcile([P2]); assert.deepEqual(mine(old), [[11, '', 2], [12, '', 1]]);
  t.C.cart.add(P2, S2, '', 1, '', null); await t.ui.flush(); const shown = mine(old).map(([a, , q]) => [a, q]);
  await old.C.checkout.placeOrder({ key: 'k1', form: { email: 'a@example.com' } }); assert.deepEqual(t.calls('POST', /\/guest\/checkout$/)[0].body.items.map((i) => [i.sku_id, i.quantity]), shown); assert.deepEqual(stored(t), [[12, '', 1]]);
});

test('core: an event about another storage key does not touch the bag', async () => {
  const t = await open({ enter: false }), u = await tab(t, { enter: false }); let told = 0; t.C.cart.onChange(() => { told++; }); t.close(); u.C.cart.inc('11::');
  t.fire('storage', { key: 'shopcommerce:other', newValue: 'x' }); assert.deepEqual([told, t.C.cart.count()], [0, 1]); t.fire('storage', { key: bagKey(t), newValue: 'x' }); assert.deepEqual([told, t.C.cart.count()], [1, 2]);
});

test('core: an order takes its own lines, also under another note, and never one that was added on purpose', async () => {
  const run = async (change, first = (c) => c.add(P2, SKU, '', 2, '甲', null)) => {
    const t = await open({ enter: false, cart: false }); first(t.C.cart); const u = await tab(t, { enter: false }); await t.go('#/checkout'); t.fill(); await t.send('hold'); change(u.C.cart); await t.ui.flush(); await t.release('ok'); assert.equal(t.p.orders.length, 1); return stored(t);
  };
  assert.deepEqual(await run((c) => c.setNote(A, '乙')), []);
  assert.deepEqual(await run((c) => { c.setNote(A, '乙'); c.setNote('11::乙', '丙'); c.inc('11::丙'); }), [[11, '丙', 1]]);
  assert.deepEqual(await run((c) => { c.setNote(A, '乙'); c.add(P2, SKU, '', 1, '甲', null); }), [[11, '甲', 1]], 'the new line has the old text');
  assert.deepEqual(await run((c) => { c.remove(A); c.add(P2, SKU, '', 2, '乙', null); }), [[11, '乙', 2]]);
  assert.deepEqual(await run((c) => { c.remove(A); c.add(P2, SKU, '', 2, '甲', null); }), [[11, '甲', 2]]);
  assert.deepEqual(await run((c) => { c.add(P2, SKU, '', 1, '乙', null); c.setNote(A, '乙'); }), [[11, '乙', 1]], 'joined with a new one');
  assert.deepEqual(await run((c) => c.setNote(A, '乙'), (c) => { c.add(P2, SKU, '', 2, '甲', null); c.add(P2, SKU, '', 1, '乙', null); }), [], 'both were ordered');
});

test('core: a bag of an earlier version gets the same treatment', async () => {
  const strip = (t) => t.store.set(bagKey(t), JSON.stringify(JSON.parse(t.store.get(bagKey(t))).map(({ ids, ...l }) => { assert.equal(ids.length, 1); return l; })));
  const a = await open({ enter: false }); strip(a); a.close(); const t = await open({ enter: false, storage: new Map(a.store), cart: false }); assert.equal(plain(t.C.cart.lines())[0].ids.length, 1, 'with the catalogue');
  strip(t); t.fire('storage', { key: null }); await t.go('#/checkout'); t.fill(); await t.send(); assert.deepEqual(stored(t), [], 'and without it by the key');
});

test('signing out takes an unsaved note and what was said about the bag along', async () => {
  const t = await editing('私人祕密', { signedIn: true }); t.ui.click('openCart'); assert.ok(t.ui.html().includes('私人祕密')); await t.C.member.logout(); await t.ui.flush(); assert.ok(!t.ui.html().includes('私人祕密')); assert.ok(!field(t)); assert.deepEqual(mine(t), [[11, '甲', 1]]);
  const u = await open({ signedIn: true }), v = await tab(u, { enter: false }); v.C.cart.inc('11::'); await u.ui.flush(); u.has(ELSE); await u.C.member.logout(); await u.ui.flush(); u.hasNot(ELSE);
  const w = await open({ signedIn: true, enter: false }); await w.go('#/product/rose'); w.ui.input('input:msg', '私人祕密'); await w.C.member.logout(); await w.ui.flush(); assert.ok(!w.ui.html().includes('私人祕密'));
});

test('every way into checkout saves the note that is being changed, or stays with it', async () => {
  for (const way of ['button', 'address']) {
    const go = async (t) => { if (way === 'button') t.ui.click('goCheckout'); else t.location.hash = '#/checkout'; await t.ui.flush(); };
    const t = await editing(' 乙 '); await go(t); assert.match(t.location.hash, /checkout/); assert.ok(!field(t)); t.fill(); await t.send(); assert.deepEqual(sent(t), [[11, '乙', 1]], way);
    const u = await editing('祝'.repeat(501)); await go(u); assert.ok(field(u), way); u.has('最多 500 字。'); assert.equal(/checkout/.test(u.location.hash), way === 'address'); assert.deepEqual(mine(u), [[11, '甲', 1]]);
    const v = await editing('乙'); v.C.cart.add(P2, SKU, '', SKU.stock_qty, '乙', null); await go(v); assert.ok(field(v), way); v.has('合併後會超過庫存');
  }
});

test('sending the order saves it too, and never sends what is not on the screen', async () => {
  const start = async (text) => { const t = await open({ enter: false, cart: false }); t.C.cart.add(P2, SKU, '', 1, '甲', null); await t.go('#/checkout'); t.fill(); t.ui.click('openCart'); t.ui.click('noteEdit', A); t.ui.input('input:linenote', text); return t; };
  const t = await start('乙'); await t.send(); assert.deepEqual(sent(t), [[11, '乙', 1]]); assert.deepEqual(stored(t), []);
  const u = await start('祝'.repeat(501)); await u.send(); assert.equal(u.keys().length, 0); assert.ok(field(u)); u.has('最多 500 字。');
  const v = await start('乙'), w = await tab(v, { enter: false }); v.close(); w.C.cart.add(P2, S2, '', 1, '', null); await v.send(); assert.equal(v.keys().length, 0); v.has(ELSE); v.has('NT$2,500'); await v.send(); assert.deepEqual(sent(v), [[11, '乙', 1], [12, '', 1]]);
});

test('no promise about the same content once the bag is another one', async () => {
  const wait = async () => { const t = await open(), u = await tab(t, { enter: false }); await t.send('hold'); return [t, u]; };
  const [t, u] = await wait(); u.C.cart.add(P2, S2, '', 1, '', null); await t.ui.flush(); t.hasNot(ELSE); await t.release('lost'); t.has(MOVED); t.hasNot(SAME); t.has(ELSE); await t.again(); t.has(MOVED); t.hasNot(SAME);
  t.C.cart.remove('12::'); await t.again(); t.has(SAME); t.hasNot(MOVED); await t.send(); assert.equal(t.p.orders.length, 1); t.has('訂單編號 5。');
  const [a, b] = await wait(); await a.go('#/shop'); b.C.cart.inc('11::'); await a.ui.flush(); await a.release('lost'); a.has(MOVED); a.hasNot(SAME);
  const [c, d] = await wait(); await c.go('#/legal/privacy'); d.C.cart.inc('11::'); await c.ui.flush(); await c.release('lost'); c.has(MOVED); c.hasNot(SAME); await c.go('#/checkout'); c.has(ELSE);
  const e = await open(), f = await tab(e, { enter: false }); await e.send('lost'); e.has(SAME); f.C.cart.inc('11::'); await e.ui.flush(); e.has(MOVED); await e.send('gone'); e.has(MOVED); await e.send(); e.has('這次沒有再送一筆'); assert.equal(e.p.orders.length, 1);
  const [g, h] = await wait(); h.C.cart.inc('11::'); await g.ui.flush(); await g.release(() => errBody(429, 'rate_limited')); g.has(ELSE); g.hasNot(MOVED);
});

test('while an order is on its way no note is changed, wherever the visitor is', async () => {
  for (const away of [false, true]) {
    const t = await open({ enter: false, cart: false }); t.C.cart.add(P2, SKU, '', 1, '甲', null); await t.go('#/checkout'); t.fill(); await t.send('hold'); if (away) await t.go('#/shop');
    t.ui.click('openCart'); assert.match(t.ui.html(), /data-act="noteEdit"[^>]* disabled/); t.ui.click('noteEdit', A); assert.ok(!field(t));
    await t.release(() => errBody(429, 'rate_limited')); assert.doesNotMatch(t.ui.html(), /data-act="noteEdit"[^>]* disabled/); t.ui.click('noteEdit', A); assert.ok(field(t));
  }
});

test('another stock number is no news for the visitor; a price, a quantity or a note is', async () => {
  const t = await open({ cart: false, enter: false }); t.C.cart.add(P2, SKU, '', 1, '甲', null); await t.go('#/checkout'); const u = await tab(t, { enter: false }), key = () => plain(u.C.cart.lines())[0].key;
  u.C.cart.reconcile([{ ...P2, skus: [{ ...SKU, stock_qty: 4 }, S2] }]); await t.ui.flush(); assert.equal(plain(t.C.cart.lines())[0].max, 4); t.hasNot(ELSE);
  for (const change of [() => u.C.cart.reconcile([{ ...P2, skus: [{ ...SKU, price_amount: 1100 }, S2] }]), () => u.C.cart.inc(key()), () => u.C.cart.setNote(key(), '乙'), () => u.C.cart.add(P2, S2, '', 1, '', null)]) { change(); await t.ui.flush(); t.has(ELSE); t.ui.click('bagNoteOk'); t.hasNot(ELSE); }
});

test('the line under edit goes or changes elsewhere: the text is dropped, said once, and never comes back', async () => {
  const LOST = '「玫瑰」剛才在另一個分頁改過或移除，你還沒儲存的商品備註沒有保留。';
  for (const change of [(c) => c.remove(A), (c) => c.setNote(A, '丙')]) {
    const t = await editing('乙'), u = await tab(t, { enter: false }); change(u.C.cart); await t.ui.flush(); assert.ok(!field(t)); t.has(LOST); assert.equal(t.ui.text().split(LOST).length, 2);
    t.ui.click('bagNoteOk'); u.C.cart.add(P2, SKU, '', 1, '甲', null); await t.ui.flush(); assert.ok(!field(t)); t.hasNot(LOST);
  }
  const t = await editing('乙'); t.ui.click('lineRemove', A); t.C.cart.add(P2, SKU, '', 1, '甲', null); t.ui.click('openCart'); assert.ok(!field(t)); t.hasNot(LOST);
  const u = await editing('乙'), v = await tab(u, { enter: false }); v.C.cart.inc(A); await u.ui.flush(); assert.ok(field(u), 'another quantity leaves the text alone'); u.ui.click('noteSave'); assert.deepEqual(stored(u), [[11, '乙', 2]]);
  const w = await editing('乙'), x = await tab(w, { enter: false }); w.close(); x.C.cart.remove(A); w.ui.click('noteSave'); assert.ok(!field(w)); w.has(LOST); assert.deepEqual(stored(w), []);
});

test('after an order nothing is left of what was said or written about its bag', async () => {
  const t = await open({ enter: false, cart: false }); t.C.cart.add(P2, SKU, '', 1, '甲', null); await t.go('#/checkout'); t.fill(); const u = await tab(t, { enter: false }); u.C.cart.inc(A); await t.ui.flush(); t.has(ELSE); await t.send(); t.has('訂單編號 5。');
  t.C.cart.add(P2, SKU, '', 1, '甲', null); await t.go('#/shop'); t.ui.click('openCart'); t.hasNot(ELSE); t.hasNot('購物袋有變動'); assert.ok(!field(t));
});

test('a refused order is no measure for the bag: corrected, sent again and left without an answer, it is the same content', async () => {
  const no = () => errBody(422, 'validation_failed', { details: [{ pointer: '/items/0/quantity', message: 'x' }] });
  const t = await open({ enter: false, cart: false }); t.C.cart.add(P2, SKU, '', 2, '', null); await t.go('#/checkout'); t.fill(); await t.send(no); await t.ui.flush(); t.C.cart.dec('11::'); await t.send('lost'); t.has(SAME); t.hasNot(MOVED); await t.send(); t.has('訂單編號 5。'); assert.equal(t.p.orders.length, 1);
  const u = await open(); await u.send('lost'); u.C.cart.inc('11::'); await u.send(() => errBody(429, 'rate_limited')); await u.send('gone'); u.has(MOVED); u.hasNot(SAME);   // turned away before anybody looked: the first one may still be the order
});

test('however the bag is closed, the note that is being changed is saved, or it stays open and says why', async () => {
  const ways = { close: (t) => t.ui.click('closeCart'), away: (t) => t.go('#/shop'), back: (t) => t.go('#/legal/privacy') };
  for (const [way, leave] of Object.entries(ways)) {
    const start = async (text) => { const t = await open({ enter: false, cart: false }); t.C.cart.add(P2, SKU, '', 1, '甲', null); await t.go('#/checkout'); t.fill(); t.ui.click('openCart'); t.ui.click('noteEdit', A); t.ui.input('input:linenote', text); await leave(t); return t; };
    const t = await start('乙'); assert.ok(!/class="drawer"/.test(t.ui.html()), way); assert.deepEqual(stored(t), [[11, '乙', 1]], way); await t.go('#/checkout'); t.has('商品備註：乙'); t.hasNot('商品備註：甲'); t.fill(); await t.send(); assert.deepEqual(sent(t), [[11, '乙', 1]], way);
    const u = await start('祝'.repeat(501)); assert.ok(/class="drawer"/.test(u.ui.html()) && field(u), way); u.has('最多 500 字。'); assert.deepEqual(stored(u), [[11, '甲', 1]], way);
  }
  const p = await open({ enter: false, cart: false }); p.sb.innerWidth = 390; p.fire('resize'); p.C.cart.add(P2, SKU, '', 1, '甲', null); await p.go('#/cart'); p.ui.click('noteEdit', A); p.ui.input('input:linenote', '乙'); await p.go('#/'); assert.deepEqual(stored(p), [[11, '乙', 1]], 'the page of the phone');
  await p.go('#/cart'); p.ui.click('noteEdit', '11::乙'); p.ui.input('input:linenote', '祝'.repeat(501)); await p.go('#/shop'); assert.ok(field(p)); await p.go('#/cart'); assert.equal(p.ui.html().match(/data-k="line-note"/g).length, 1, 'one field, not two');
  const d = await editing('祝'.repeat(501)); await d.go('#/cart'); assert.ok(field(d), 'the wide layout has no page for the bag');
});

for (const heard of [true, false]) test(`two tabs get the same order: it takes its lines once, what was added meanwhile stays${heard ? '' : ', also when the news comes after the answer'}`, async () => {
  const a = await open(), b = await tab(a); await a.send('hold'); const first = a.p.release; await b.send('hold'); const second = a.p.release; b.C.cart.inc('11::'); await a.ui.flush(); if (!heard) b.close();
  a.writes.length = 0; first('ok'); await a.ui.flush(); assert.deepEqual(stored(a), [[11, '', 1]]); const at = (re) => a.writes.findIndex(([, k, v]) => re.test(k + v)); assert.ok(at(/^shopcommerce:cart:/) >= 0 && at(/^shopcommerce:cart:/) < at(/"made":true/), 'the bag is written before the word that the order was made');
  second('ok'); await b.ui.flush(); assert.equal(a.p.orders.length, 1); b.has('訂單編號 5。'); assert.deepEqual(stored(b), [[11, '', 1]]); assert.deepEqual(mine(b), [[11, '', 1]]);
  if (!heard) { b.thaw(); b.fire('storage', { key: [...a.writes].find(([, , v]) => /"made":true/.test(v))[1], newValue: a.writes.find(([, , v]) => /"made":true/.test(v))[2] }); await b.ui.flush(); assert.deepEqual(mine(b), [[11, '', 1]]); b.has('訂單編號 5。'); b.hasNot('你在另一個分頁送出的訂單已經成立'); }
});
