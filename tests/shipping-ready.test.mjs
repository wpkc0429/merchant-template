// The checkout never sends what it could not show: no order before the delivery methods are read, no payment page before the visitor has
// seen another total than the one they agreed to, and a note that is too long is called that, not a stock problem.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { json, errBody, invalid, order, PRODUCT, SKU } from './shop-helpers.mjs';
import { open } from './checkout-helpers.mjs';

const both = (name, fn) => { for (const signedIn of [false, true]) test(`${signedIn ? 'member' : 'guest'}: ${name}`, () => fn({ signedIn })); };
const SHIPS = [{ id: 1, name: '宅配', carrier: '黑貓', flat_rate: 100, is_active: true }, { id: 2, name: '超商取貨', carrier: '', flat_rate: 60, is_active: true }];
const button = (t) => /<button class="btn-primary" type="submit" form="checkout-form"([^>]*)>([^<]*)/.exec(t.ui.html());
const pays = (t) => t.calls('POST', /^\/guest\/order\/payments$/).length;
/** ships: how /shipping-methods answers now: a list | 'fail' | 'hold' (release with t.ship(list)). */
async function at(who, ships, more = {}) {
  const w = { ships, release: null };
  const t = await open({ ...who, ...more, setup: (fx) => {
    fx.handle(/^\/shipping-methods/, () => w.ships === 'fail' ? errBody(500, 'x') : w.ships === 'hold' ? new Promise((r) => { w.release = (l) => r(json(200, { shipping_methods: l })); }) : json(200, { shipping_methods: w.ships }));
    if (more.setup) more.setup(fx);
  } });
  t.w = w; t.ship = async (l) => { w.release(l); await t.ui.flush(); }; t.retry = async () => { t.ui.click('retryCatalog'); await t.ui.flush(); };
  return t;
}

both('delivery methods that could not be read: no order, no "free", and a retry that works', async (who) => {
  const t = await at(who, 'fail');
  t.has('目前讀不到配送方式與運費，暫時不能送出訂單。'); t.has('還不知道'); t.has('合計（未含運費）'); t.hasNot('免運');
  assert.match(button(t)[1], /disabled/); assert.equal(button(t)[2], '送出訂單');
  await t.send(); assert.equal(t.keys().length, 0, 'the form was submitted all the same: nothing is sent'); assert.equal(t.p.orders.length, 0);
  t.w.ships = SHIPS; await t.retry();
  t.hasNot('目前讀不到'); t.hasNot('未含運費'); assert.doesNotMatch(button(t)[1], /disabled/); assert.equal(button(t)[2], '送出訂單，NT$1,100');
  assert.match(t.ui.html(), /data-k="name"[^>]*value="王小明"/);
  await t.send(); assert.equal(t.p.orders.length, 1); assert.equal(t.p.orders[0].body.shipping_method_id, 1);
});

both('still loading: the same, until they are there', async (who) => {
  const t = await at(who, 'hold');
  t.has('正在讀取配送方式與運費，請稍候…'); t.hasNot('免運'); assert.match(button(t)[1], /disabled/);
  await t.send(); assert.equal(t.keys().length, 0);
  await t.ship(SHIPS); await t.send(); assert.equal(t.p.orders.length, 1); assert.equal(t.p.orders[0].body.shipping_method_id, 1);
});

both('the bags say the same', async (who) => {
  const t = await at(who, 'fail'); await t.go('#/cart'); t.ui.click('openCart'); await t.ui.flush();
  t.has('合計（未含運費）'); t.hasNot('免運'); t.w.ships = SHIPS; await t.retry(); t.has('NT$1,100'); t.hasNot('未含運費');
});

both('a site that truly has no delivery methods sells as before', async (who) => {
  const t = await at(who, []); t.has('免運'); t.has('合計');
  t.p.next.push(() => json(201, { order: order({ shipping_fee: 0, total_amount: 1000 }), order_access_token: 'tok-5' }));
  t.ui.submit('placeOrder'); await t.ui.flush(); assert.equal(t.keys().length, 1); t.hasNot('剛才顯示的合計');
});

both('the chosen delivery is gone after the catalogue was read again: asked, never sent with the old one', async (who) => {
  const t = await at(who, SHIPS); t.w.ships = [SHIPS[1]];
  await t.send(() => invalid('/items/0/quantity')); await t.ui.flush();
  t.has('請先選擇配送方式'); t.has('請重新選擇配送方式'); const n = t.keys().length; await t.send(); assert.equal(t.keys().length, n); t.has('請選擇配送方式');
  t.ui.click('setShip', '2'); await t.send(() => json(201, { order: order({ shipping_fee: 60, total_amount: 1060 }), order_access_token: 'tok-5' })); t.hasNot('剛才顯示的合計');
  assert.equal(t.calls('POST', /^\/guest\/checkout$/).at(-1).body.shipping_method_id, 2);
});

both('a line was refused and the catalogue cannot be read: nothing is said to be corrected, nothing more is sent', async (who) => {
  const t = await at(who, SHIPS); t.w.ships = 'fail';
  await t.send(() => invalid('/items/0/quantity')); await t.ui.flush();
  t.has('現在讀不到最新庫存'); t.hasNot('已更新購物袋數量'); assert.match(button(t)[1], /disabled/); await t.send(); assert.equal(t.keys().length, 1);
  t.w.ships = SHIPS; await t.retry(); t.hasNot('現在讀不到最新庫存'); await t.send(); assert.equal(t.p.orders.length, 1);
});

const dearer = () => json(201, { order: order({ subtotal_amount: 1300, total_amount: 1400 }), order_access_token: 'tok-5' });
both('another total than the one shown: both are on the screen, and nothing is paid before the visitor goes on', async (who) => {
  const t = await at(who, SHIPS); await t.send(dearer);
  t.has('實際金額和剛才顯示的不同，請確認後再付款。'); t.has('剛才顯示的合計'); t.has('NT$1,100'); t.has('應付金額'); t.has('NT$1,400'); t.has('訂單編號 5。'); assert.equal(pays(t), 0);
  t.ui.click('payAgain'); await t.ui.flush(); assert.equal(pays(t), 1); assert.equal(t.keys().length, 1);
  const less = await at(who, SHIPS); await less.send(() => json(201, { order: order({ discount_amount: 100, total_amount: 1000 }), order_access_token: 'tok-5' })); less.has('折扣'); less.has('−NT$100'); assert.equal(pays(less), 0);
});

both('the same total goes straight to the payment page', async (who) => { const t = await at(who, SHIPS); await t.send(); assert.equal(pays(t), 1); t.hasNot('剛才顯示的合計'); });

both('another total after a try without an answer: read first, an order paid or cancelled meanwhile is not offered for payment', async (who) => {
  for (const [over, say] of [[{}, '剛才顯示的合計'], [{ status: 1 }, '取消']]) {
    const t = await at(who, SHIPS, { setup: (fx) => fx.handle(/^\/guest\/order$/, () => json(200, order({ subtotal_amount: 1300, total_amount: 1400, ...over }))) });
    await t.send('gone'); await t.send(dearer); await t.ui.flush(); assert.equal(pays(t), 0); t.has(say);
  }
});

both('it is answered after leaving: the note asks to look at the amount', async (who) => {
  const t = await at(who, SHIPS); await t.send('hold'); await t.go('#/shop'); t.p.release(dearer); await t.ui.flush();
  t.has('請確認金額後再付款。'); assert.equal(pays(t), 0);
});

both('a note that is too long: its own words, not the stock text', async (who) => {
  const t = await at(who, SHIPS), reads = () => t.calls('GET', /^\/products/).length, n = reads(); await t.send(() => invalid('/items/0/gift_message'));
  t.has('「玫瑰」的'); t.has('超過 500 字。請從購物袋移除這項商品，改短後再加入。'); t.hasNot('庫存'); assert.equal(reads(), n, 'no reason to read the catalogue again');
  const u = await at(who, SHIPS); u.C.cart.add(PRODUCT, SKU, '', 1, '祝'.repeat(501), null); await u.send(); assert.equal(u.keys().length, 0, 'a bag filled before the limit is stopped here'); u.has('超過 500 字');
  const v = await at(who, SHIPS); v.C.cart.add(PRODUCT, SKU, '', 1, '祝'.repeat(500), null); await v.send(); assert.equal(v.keys().length, 1);
  await v.go('#/product/rose'); assert.match(v.ui.html(), /data-k="msg"[^>]*maxlength="500"/);
});

both('the summary says how many of each', async (who) => {
  const t = await at(who, SHIPS); t.C.cart.add(PRODUCT, SKU, '', 2, '三束', null); await t.go('#/cart'); await t.go('#/checkout');
  assert.match(t.ui.html(), /class="summary__meta">[^<]* × 2</);
});
