// The order pages say what is known: an order that may be paid already is looked up before it is paid again, money that came in for a cancelled
// order is not called unpaid, a refund that is owed is named; and what the visitor has to know stays longer than a toast.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { json, errBody, order, plain, PRODUCT, SKU } from './shop-helpers.mjs';
import { open } from './checkout-helpers.mjs';
import { domFor } from './dom-helpers.mjs';

const TK = 'shopcommerce:orderAccessToken', NO = '請不要再付', NONE = '還沒有收到付款結果。', ASKED = '剛剛查過了', HERE = '#/account/orders/5';
const CANCELLED = { status: 1, can_cancel: false, cancel_blocked_reason: 'already_cancelled' };
const closed = () => errBody(503, 'unavailable');
const controls = (t) => [...t.ui.html().matchAll(/<(?:button|a) ([^>]*class="btn-primary[^>]*)>/g)].map((m) => m[1]).filter((x) => /payAgain|payOrder|recheckOrder|href="#\/order-status"/.test(x));
const name = (x) => /data-act="(\w+)"/.exec(x)?.[1].replace('payOrder', 'payAgain') || /href="([^"]*)"/.exec(x)[1];
const main = (t) => controls(t).filter((x) => !/--ghost/.test(x)).map(name), second = (t) => controls(t).filter((x) => /--ghost/.test(x)).map(name);
const pay = async (t) => { t.ui.click(/data-act="payOrder"/.test(t.ui.html()) ? 'payOrder' : 'payAgain', 5); await t.ui.flush(); };
/** o.order: the order now; o.pay: how the payment page answers. */
const routes = (o) => (fx) => {
  const one = () => json(200, o.order);
  fx.handle(/^\/guest\/order$/, one); fx.handle(/^\/orders\/5$/, one); fx.handle(/^\/orders\/5\/shipments/, () => json(200, { shipments: [] }));
  fx.handle(/^\/orders\?/, () => json(200, { orders: [o.order], page: 1, page_size: 10, total: 1 }));
  for (const re of [/^\/orders\/5\/payments$/, /^\/guest\/order\/payments$/]) fx.handle(re, () => (o.pay || (() => json(201, { redirect_url: 'https://pay.example.test/x' })))());
};
const at = async (o, more = {}) => { const t = await open({ enter: false, cart: false, setup: routes(o), ...more }); await t.ui.flush(); return t; };
const first = (t, what, why = '') => {
  assert.deepEqual(main(t), [what], why); assert.deepEqual(second(t).filter((x) => x !== '#/order-status'), [what === 'payAgain' ? 'recheckOrder' : 'payAgain'], why); t.has(NO, why);
  if (what === 'recheckOrder') { t.has(NONE, why); t.hasNot('這筆訂單還沒付款。', why); } else { t.has('這筆訂單還沒付款。', why); t.hasNot(NONE, why); }
};
const back = async (t) => { t.fire('pageshow', { persisted: true }); await t.ui.flush(); };

test('back from the payment page (an address without a hash), or loaded again: looking it up comes first, paying is still possible', async () => {
  for (const o of [{ bare: true }, { hash: '#/order-status' }]) {
    const t = await at({ order: order() }, { kept: { [TK]: 'tok-5' }, ...o }); t.has('訂單 #5'); first(t, 'recheckOrder'); t.has('付款狀態 未付款', 'the platform\'s own state stays');
    t.ui.click('recheckOrder'); await t.ui.flush(); first(t, 'recheckOrder'); t.has(ASKED); await pay(t); assert.equal(t.location.href, 'https://pay.example.test/x');
  }
});
test('looked up again and paid by now: no pay button, and nothing says there is no result', async () => {
  const o = { order: order() }, t = await at(o, { bare: true, kept: { [TK]: 'tok-5' } }); o.order = order({ payment_status: 1 });
  t.ui.click('recheckOrder'); await t.ui.flush(); t.has('付款狀態 已付款'); t.hasNot(ASKED); t.hasNot(NONE); assert.deepEqual(controls(t), []);
});
test('a member pays an order that is paid by now: the order as it is, no other try', async () => {
  const o = { order: order(), pay: () => errBody(409, 'order_not_payable') }, t = await at(o, { signedIn: true }); await t.go(HERE); o.order = order({ payment_status: 1 });
  await pay(t); t.has('這張訂單不用再付款。'); t.has('付款狀態 已付款'); t.hasNot('暫時無法建立付款連結'); assert.deepEqual(controls(t), []);
});
test('looking it up fails: it can be asked again', async () => {
  const o = { order: order() }; let down = false; const t = await open({ enter: false, cart: false, bare: true, kept: { [TK]: 'tok-5' }, setup: (fx) => { routes(o)(fx); fx.handle(/^\/guest\/order$/, () => (down ? closed() : json(200, o.order))); } }); await t.ui.flush();
  down = true; t.ui.click('recheckOrder'); await t.ui.flush(); assert.match(t.ui.html(), /data-act="recheckOrder"/); down = false; t.ui.click('recheckOrder'); await t.ui.flush(); first(t, 'recheckOrder');
});
test('the browser shows the page as it was left: guest, member and the checkout', async () => {
  for (const where of ['#/order-status', HERE]) {
    const t = await at({ order: order() }, { signedIn: where === HERE }); if (where !== HERE) t.session.set(TK, 'tok-5');
    await t.go(where); first(t, 'payAgain', where); await pay(t); assert.equal(t.location.href, 'https://pay.example.test/x'); await back(t); first(t, 'recheckOrder', where); assert.doesNotMatch(t.ui.html(), /data-act="pay\w+"[^>]* disabled/, 'not stuck on its way');
  }
  const t = await open({ setup: routes({ order: order() }) }); await t.send('ok'); await back(t); assert.deepEqual(main(t), ['#/order-status']); assert.deepEqual(second(t), ['payAgain']); t.has(NO);
  await t.go('#/order-status'); first(t, 'recheckOrder');
});
test('a member goes back and the page is loaded again: the history entry remembers that order, and only that one', async () => {
  const a = await at({ order: order() }, { signedIn: true }); await a.go(HERE); await pay(a); assert.deepEqual(plain(a.sb.history.state), { sentToPay: 5 });
  for (const [id, want] of [[5, 'recheckOrder'], [9, 'payAgain']]) { const t = await at({ order: order() }, { signedIn: true, entry: { sentToPay: id } }); await t.go(HERE); first(t, want, String(id)); }
});
test('an unpaid order whose payment page never opened: paying stays first', async () => {
  const t = await open({ setup: routes({ order: order(), pay: closed }) }); await t.send('ok'); assert.deepEqual(main(t), ['payAgain']); t.hasNot(NO);
  await t.go('#/order-status'); first(t, 'payAgain'); await pay(t); first(t, 'payAgain');
  const m = await at({ order: order(), pay: closed }, { signedIn: true }); await m.go(HERE); first(m, 'payAgain'); await pay(m); first(m, 'payAgain');
});
test('who asks for the state again thinks it is paid: from then on that comes first, for this order', async () => {
  for (const where of ['#/order-status', HERE]) {
    const t = await at({ order: order(), pay: closed }, { signedIn: where === HERE }); if (where !== HERE) t.session.set(TK, 'tok-5');
    await t.go(where); first(t, 'payAgain', where); t.ui.click('recheckOrder'); await t.ui.flush(); first(t, 'recheckOrder', where); t.has(ASKED, where);
    await pay(t); first(t, 'recheckOrder', where); await t.go('#/'); await t.go(where); first(t, 'recheckOrder', where); t.hasNot(ASKED, where);
  }
});
test('a member\'s order cannot be read: it can be asked again; one that does not exist cannot', async () => {
  let how = closed; const t = await at({ order: order() }, { signedIn: true, setup: (fx) => { routes({ order: order() })(fx); fx.handle(/^\/orders\/5$/, () => how()); } });
  await t.go(HERE); assert.match(t.ui.html(), /role="alert"/); assert.match(t.ui.html(), /data-act="recheckOrder"/); how = () => json(200, order()); t.ui.click('recheckOrder'); await t.ui.flush(); t.has('訂單 #5'); first(t, 'recheckOrder');
  how = () => errBody(404, 'not_found'); await t.go('#/'); await t.go(HERE); t.has('找不到這筆訂單'); assert.doesNotMatch(t.ui.html(), /data-act="recheckOrder"/);
});
test('after asking again the focus is on the title, also while it is read, when it is paid and when it fails', async () => {
  for (const where of ['#/order-status', HERE]) {
    let how = () => json(200, order()); const t = await at({ order: order() }, { signedIn: where === HERE, setup: (fx) => { routes({ order: order() })(fx); for (const re of [/^\/orders\/5$/, /^\/guest\/order$/]) fx.handle(re, () => how()); } });
    if (where !== HERE) t.session.set(TK, 'tok-5'); await t.go(where); const dom = domFor(t), titled = (why) => { const e = dom.active(); assert.equal(e && e.localName, 'h1', why); assert.ok(e.hasAttribute('tabindex'), why); };
    for (const next of [closed, () => json(200, order({ payment_status: 1 }))]) { how = next; t.ui.click('recheckOrder'); titled(where + ' reading'); await t.ui.flush(); titled(where + ' read'); if (next === closed) assert.equal(t.ui.html().split('role="alert"').length, 2, 'said once'); }
  }
});
test('an order that came back for a second try can be an old one that is paid: look first', async () => {
  const t = await open({ setup: routes({ order: order(), pay: closed }) }); await t.send('lost'); await t.send('ok');
  assert.deepEqual(main(t), ['#/order-status']); assert.deepEqual(second(t), ['payAgain']); t.has(NO); await t.go('#/order-status'); first(t, 'recheckOrder');
});
test('a newer order, and the next person at this device, start anew', async () => {
  const t = await open({ kept: { [TK]: 'old' }, setup: routes({ order: order(), pay: closed }) }); await t.send('ok'); await t.go('#/order-status'); first(t, 'payAgain');
  const m = await at({ order: order() }, { signedIn: true }); await m.go(HERE); await pay(m); await back(m); first(m, 'recheckOrder'); await m.C.member.logout(); await m.ui.flush();
  await m.C.member.login({ email: 'amy@example.com', password: 'password1' }); await m.go('#/'); await m.go(HERE); first(m, 'payAgain');
});

test('cancelled, and paid afterwards: never 未付款 next to a refund', async () => {
  for (const over of [{ refund_state: 1 }, { refund_state: 2 }, { refund_state: 1, refund: { status: 'processing', refunded_amount: null, refunded_on: null } }, { refund_state: 2, refund: { status: 'refunded', refunded_amount: 1100, refunded_on: '2027-01-02' } }, { refund_state: 1, cancel_reason_code: 'unpaid_timeout' }]) {
    const why = JSON.stringify(over), t = await at({ order: order({ ...CANCELLED, ...over }) }, { signedIn: true }); t.session.set(TK, 'tok-5');
    for (const where of ['#/order-status', HERE]) { await t.go(where); t.hasNot('未付款', where + why); t.has('付款狀態 已收到付款', where + why); t[over.refund_state === 1 ? 'has' : 'hasNot']('已收到這筆訂單的付款，但訂單已經取消。', where + why); }
  }
});
test('cancelled, paid afterwards, and the refund was settled as not owed: the money did come in, and no refund is announced', async () => {
  const t = await at({ order: order({ ...CANCELLED, refund_state: 3 }) }, { signedIn: true }); t.session.set(TK, 'tok-5');
  for (const where of ['#/order-status', HERE]) { await t.go(where); t.has('付款狀態 已收到付款', where); t.hasNot('未付款', where); t.hasNot('退款', where); t.hasNot('但訂單已經取消', where); }
  await t.go('#/account/orders'); t.has('已取消'); t.hasNot('退款');
});
test('the order list names the refund of a cancelled order while it is owed', async () => {
  for (const [over, want] of [[{ refund_state: 1 }, true], [{ refund_state: 1, payment_status: 1 }, true], [{ refund_state: 2, payment_status: 1 }, false], [{ refund_state: 0 }, false]]) {
    const t = await at({ order: order({ ...CANCELLED, ...over }) }, { signedIn: true }); for (const where of ['#/account/orders', '#/account']) { await t.go(where); t.has('已取消', where); t[want ? 'has' : 'hasNot']('已取消，退款處理中', where + JSON.stringify(over)); }
  }
});
test('the other cancelled orders keep what the platform says', async () => {
  for (const [over, want] of [[{ refund_state: 0 }, '未付款'], [{ refund_state: 1, payment_status: 1 }, '已付款']]) {
    const t = await at({ order: order({ ...CANCELLED, ...over }) }); t.session.set(TK, 'tok-5'); await t.go('#/order-status'); t.has('付款狀態 ' + want); t.hasNot('已收到');
  }
});
test('a paid order that owes a refund says so, with or without refund records, also in the list; why is not said', async () => {
  const see = async (over) => { const t = await at({ order: order({ payment_status: 1, ...over }) }, { signedIn: true }); t.session.set(TK, 'tok-5'); await t.go('#/account/orders'); const list = t.ui.text(); await t.go('#/order-status'); const guest = t.ui.text(); await t.go(HERE); return [list, guest, t.ui.text()]; };
  const times = (x, s) => x.split(s).length - 1;
  for (const over of [{ refund_state: 1 }, { refund_state: 1, refund: { status: 'processing', refunded_amount: null, refunded_on: null } }]) {
    const [list, ...pages] = await see(over); assert.match(list, /已付款，退款處理中/); for (const x of pages) { assert.equal(times(x, '退款狀態 退款處理中'), 1); assert.equal(times(x, '有款項需要退還，正在處理中。'), 1); assert.doesNotMatch(x, /已取消|重複|兩次/); }
  }
  for (const x of (await see({ refund_state: 2 })).slice(1)) { assert.equal(times(x, '退款狀態 已退款'), 1); assert.doesNotMatch(x, /需要退還/); }
  for (const over of [{ refund_state: 0 }, { refund_state: 3 }, { refund_state: 3, refund: null }]) for (const x of await see(over)) assert.doesNotMatch(x, /退款|退還/);
});

const note = (t) => (/class="page-note"[^>]*><p>([^<]*)/.exec(t.ui.html()) || [])[1];
test('everything in the bag sold out while the order was sent: why stays on the product list until it is closed or something is added', async () => {
  const SAY = '「玫瑰（M）」已售完或下架，訂單沒有送出，請重新挑選。', P2 = { ...PRODUCT, id: 2, slug: 'lily', title: '百合', skus: [{ ...SKU, id: 12, sku_code: 'B' }] };
  const sold = async () => { let gone = false; const t = await open({ enter: false, setup: (fx) => fx.handle(/^\/products/, () => json(200, { products: [gone ? { ...PRODUCT, skus: [{ ...SKU, stock_qty: 0 }] } : PRODUCT, P2], total: 2 })) });
    await t.go('#/checkout'); t.fill(); await t.send('hold'); gone = true; await t.release(() => errBody(422, 'validation_failed', { details: [{ pointer: '/items/0', message: 'x' }] })); await t.ui.flush(20); assert.equal(t.location.hash, '#/shop'); return t; };
  const t = await sold(); assert.equal(note(t), SAY); await t.ui.sleep(2400); assert.equal(note(t), SAY, 'longer than a toast'); await t.go('#/story'); assert.equal(note(t), SAY); t.ui.click('closeNote'); assert.equal(note(t), undefined);
  const u = await sold(); await u.go('#/product/lily'); u.ui.click('addCurrent'); await u.ui.flush(); assert.equal(u.C.cart.count(), 1); assert.equal(note(u), undefined, 'handled');
});
test('the bag is empty when the order is sent: said on the product list, longer than a toast', async () => {
  const t = await open(); t.C.cart.clear(); t.ui.submit('placeOrder'); await t.ui.flush(); assert.equal(t.p.orders.length, 0); assert.equal(t.location.hash, '#/shop'); await t.ui.sleep(2400); assert.equal(note(t), '購物袋是空的，訂單沒有送出。');
});
