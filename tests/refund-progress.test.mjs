// The single order, member and guest: how far a refund is, an order the platform cancelled because nobody paid in time, and paying an order
// that was cancelled meanwhile. A platform that sends none of the keys looks as before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shop, json, errBody, order } from './shop-helpers.mjs';

const TK = 'shopcommerce:orderAccessToken', LATE = '超過付款期限，系統已自動取消', GONE = '這張訂單已取消，請重新下單。';
const CANCELLED = { status: 1, can_cancel: false, cancel_blocked_reason: 'already_cancelled' };
const TIMEOUT = { ...CANCELLED, cancelled_by: null, cancel_reason_code: 'unpaid_timeout' };

// o.order = the order now; o.read / o.pay / o.cancel answer instead when given.
async function open(who, o) {
  const member = who === 'member';
  const t = await shop({ signedIn: member, cart: false, setup: (fx) => {
    const read = () => (o.read ? o.read() : json(200, o.order)), pay = () => o.pay(), cancel = () => o.cancel();
    fx.handle(/^\/orders\/5$/, read); fx.handle(/^\/orders\/6$/, () => json(200, order({ id: 6 })));
    fx.handle(/^\/guest\/order$/, ({ auth }) => (auth === 'Bearer tok-5' ? read() : json(200, order({ id: 6, ...CANCELLED }))));
    fx.handle(/^\/orders\/\d+\/shipments/, () => json(200, { shipments: [] }));
    fx.handle(/^\/orders\/5\/payments$/, pay); fx.handle(/^\/guest\/order\/payments$/, pay);
    fx.handle(/^\/orders\/5\/cancel$/, cancel); fx.handle(/^\/guest\/order\/cancel$/, cancel);
  } });
  if (!member) t.session.set(TK, 'tok-5');
  t.here = member ? '#/account/orders/5' : '#/order-status';
  await t.go(t.here);
  t.pay = async () => { if (member) t.ui.click('payOrder', 5); else t.ui.click('payAgain'); await t.ui.flush(); };
  t.reads = () => t.calls('GET', member ? /^\/orders\/5$/ : /^\/guest\/order$/).length;
  return t;
}
const both = (name, fn) => { for (const who of ['member', 'guest']) test(`${who}: ${name}`, () => fn(who)); };
const conflict = (code) => errBody(409, 'conflict', { details: { code } });

both('refund: the state, the amount so far and the date; without amount and date only the state', async (who) => {
  const refund = (status, refunded_amount = null, refunded_on = null) => ({ status, refunded_amount, refunded_on });
  for (const [r, want] of [
    [refund('processing'), ['退款狀態 退款處理中']],
    [refund('processing', 300, '2027-01-09'), ['退款狀態 退款處理中', '目前已退金額 NT$300', '最近退款日期 2027-01-09']],
    [refund('refunded'), ['退款狀態 已退款']],
    [refund('refunded', 1100, '2027-01-10'), ['退款狀態 已退款', '已退金額 NT$1,100', '最近退款日期 2027-01-10']]
  ]) for (const over of [{}, { ...CANCELLED, cancelled_by: 'merchant' }]) {
    const t = await open(who, { order: order({ payment_status: 1, refund_state: r.status === 'refunded' ? 2 : 1, ...over, refund: r }) }), x = t.ui.text();
    for (const w of want) assert.ok(x.includes(w), `${w} in ${x}`);
    if (r.refunded_amount === null) assert.doesNotMatch(x, /已退金額|退款日期|NaN|null/);
    if (r.status === 'processing') assert.doesNotMatch(x, /已退款|已退回|全額/);
    assert.equal(x.split('退款處理中').length - 1, r.status === 'processing' ? 1 : 0, 'said once, the older banner stays away');
    assert.doesNotMatch(x, /款項已退回|全額|工作天|入帳/);
  }
});

both('refund: no key, null, or something unknown = exactly the page of before', async (who) => {
  for (const base of [order(), order({ ...CANCELLED, payment_status: 1, refund_state: 1 }), order({ ...CANCELLED, payment_status: 1, refund_state: 2 })]) {
    const before = (await open(who, { order: base })).ui.html();
    assert.doesNotMatch(before, /退款狀態/);
    for (const refund of [null, 'x', {}, { status: 'later', refunded_amount: 5, refunded_on: '2027-01-01' }]) assert.equal((await open(who, { order: { ...base, refund } })).ui.html(), before);
  }
  const t = await open(who, { order: order({ refund: { status: 'refunded', refunded_amount: '<b>9', refunded_on: '<img src=x>' } }) });
  assert.match(t.ui.text(), /退款狀態 已退款/); assert.doesNotMatch(t.ui.html(), /<b>9|<img src=x>|已退金額|退款日期/);
});

both('refund: after a cancel the refund that was read before it is not shown as if it were current', async (who) => {
  const o = { order: order({ payment_status: 1, refund: { status: 'refunded', refunded_amount: 100, refunded_on: '2027-01-02' } }) };
  o.cancel = () => json(200, order({ ...CANCELLED, cancelled_by: 'customer', payment_status: 1, refund_state: 1 }));   // no `refund` in this answer
  const t = await open(who, o); assert.match(t.ui.text(), /已退款/);
  t.ui.click('cancelOrder'); await t.ui.flush();
  t.body.children.find((c) => c.tag === 'dialog').all('cancel-dialog__confirm')[0].fire('click'); await t.ui.flush();
  assert.match(t.ui.text(), /訂單已取消，退款將由本站處理。/); assert.doesNotMatch(t.ui.text(), /已退款|退款狀態/);
});

both('a cancel refused because the order was cancelled and partly refunded meanwhile: never "returned"', async (who) => {
  const o = { order: order({ payment_status: 1 }) };
  o.cancel = () => { o.order = order({ ...CANCELLED, payment_status: 1, refund_state: 2, refund: { status: 'refunded', refunded_amount: 100, refunded_on: '2027-01-02' } }); return conflict('already_cancelled'); };
  const t = await open(who, o);
  t.ui.click('cancelOrder'); await t.ui.flush();
  t.body.children.find((c) => c.tag === 'dialog').all('cancel-dialog__confirm')[0].fire('click'); await t.ui.flush();
  assert.match(t.ui.text(), /訂單已取消。/); assert.match(t.ui.text(), /已退金額 NT\$100/); assert.doesNotMatch(t.ui.text(), /款項已退回/);
});

both('cancelled because it was not paid in time: the reason and the way back to the products; nothing is guessed for others', async (who) => {
  const t = await open(who, { order: order(TIMEOUT) });
  assert.ok(t.ui.text().includes(LATE)); assert.match(t.ui.html(), /href="#\/shop">重新選購</);
  assert.doesNotMatch(t.ui.html(), /data-act="(payOrder|payAgain|cancelOrder)"/);
  for (const over of [{ cancel_reason_code: null, cancelled_by: null }, { cancel_reason_code: 'other', cancelled_by: 'merchant' }, {}]) {
    const u = await open(who, { order: order({ ...CANCELLED, ...over }) });
    assert.doesNotMatch(u.ui.text(), /付款期限|自動取消|重新選購/);
  }
  assert.doesNotMatch((await open(who, { order: order({ cancel_reason_code: 'unpaid_timeout' }) })).ui.text(), /自動取消/, 'only a cancelled order');
  const paidLate = await open(who, { order: order({ ...TIMEOUT, payment_status: 1, refund_state: 1 }) });
  assert.ok(paidLate.ui.text().includes(LATE)); assert.match(paidLate.ui.text(), /已取消，退款處理中/);
});

both('paying an order that was cancelled meanwhile: said, focused, and the order as it is now', async (who) => {
  for (const [over, again] of [[TIMEOUT, true], [{ ...CANCELLED, cancelled_by: 'merchant' }, false]]) {
    const o = { order: order(), pay: () => { o.order = order(over); return conflict('order_cancelled'); } }, t = await open(who, o);
    await t.pay();
    const x = t.ui.text();
    assert.ok(x.includes(GONE)); assert.match(x, /訂單狀態 已取消/); assert.equal(x.includes(LATE), again);
    assert.equal(t.ui.html().split('重新選購').length - 1, 1, 'one way back');
    assert.doesNotMatch(t.ui.html(), /data-act="(payOrder|payAgain|cancelOrder)"/); assert.doesNotMatch(x, /暫時無法建立|目前打不開|已經保留/);
    await t.go('#/'); await t.go(t.here); assert.ok(!t.ui.text().includes(GONE), 'said once');
  }
});

both('paying fails for another reason, or the order cannot be read: the sentence of before, the button stays', async (who) => {
  let first = true;
  for (const make of [() => ({ order: order(), pay: () => errBody(503, 'x') }), () => { let n = 0; return { read: () => (n++ ? errBody(503, 'x') : json(200, order())), pay: () => conflict('order_cancelled') }; }]) {
    const t = await open(who, make()); await t.pay();
    assert.match(t.ui.text(), who === 'member' ? /暫時無法建立付款連結/ : /目前打不開付款頁/);
    assert.match(t.ui.html(), who === 'member' ? /data-act="payOrder" data-a="5">前往付款/ : /data-act="payAgain" data-a="5">前往付款/); assert.ok(!t.ui.text().includes(GONE));
    assert.equal(t.calls('POST', /payments$/).length, 1); assert.equal(t.reads(), who === 'guest' && first ? 1 : 2, 'the order is read again only when the refusal can mean that it was cancelled'); first = false;
  }
});

both('left before the answer: nothing appears on the other page, and the order page starts clean', async (who) => {
  let answer; const o = { order: order(), pay: () => new Promise((r) => { answer = () => { o.order = order(CANCELLED); r(conflict('order_cancelled')); }; }) };
  const t = await open(who, o); await t.pay(); await t.go('#/shop'); answer(); await t.ui.flush();
  assert.ok(!t.ui.text().includes(GONE)); assert.equal(t.location.hash, '#/shop');
  await t.go(t.here); assert.match(t.ui.text(), /訂單狀態 已取消/); assert.ok(!t.ui.text().includes(GONE));
});

test('member: signed out while the order is read again: nothing of it is shown', async () => {
  let read, n = 0;
  const t = await open('member', { read: () => (n++ ? new Promise((r) => { read = r; }) : json(200, order())), pay: () => conflict('order_cancelled') });
  await t.pay(); await t.C.member.logout(); await t.ui.flush(); read(json(200, order(CANCELLED))); await t.ui.flush();
  assert.ok(!t.ui.text().includes(GONE)); assert.doesNotMatch(t.ui.text(), /訂單 #5/);
});

test('guest: another order was stored meanwhile and is cancelled: the order on the screen is not called cancelled', async () => {
  const t = await open('guest', { order: order(), pay: () => errBody(503, 'x') });
  t.session.set(TK, 'tok-6'); await t.pay();
  assert.match(t.ui.text(), /訂單 #5/); assert.match(t.ui.text(), /目前打不開付款頁/); assert.ok(!t.ui.text().includes(GONE));
});

test('guest, confirm screen after the checkout: the order page opens and says it', async () => {
  let now = order();
  const t = await shop({ setup: (fx) => {
    fx.handle(/^\/guest\/checkout$/, () => json(201, { order: order(), order_access_token: 'tok-5' }));
    fx.handle(/^\/guest\/order$/, () => json(200, now)); fx.handle(/^\/guest\/order\/payments$/, () => (now.status ? conflict('order_cancelled') : errBody(503, 'x')));
  } });
  await t.go('#/checkout'); t.fill(); t.ui.submit('placeOrder'); await t.ui.flush();
  t.ui.click('payAgain'); await t.ui.flush(); assert.match(t.ui.text(), /目前打不開付款頁/); assert.equal(t.location.hash, '#/checkout');
  now = order(TIMEOUT); t.ui.click('payAgain'); await t.ui.flush();
  if (t.location.hash === '#/order-status') await t.go('#/order-status');
  assert.equal(t.location.hash, '#/order-status');
  assert.ok(t.ui.text().includes(GONE)); assert.ok(t.ui.text().includes(LATE));
});

test('guest, confirm screen: left before the refusal comes, or another order is stored by then: nobody is pulled to the order page', async () => {
  for (const other of [false, true]) {
    let refuse, hold = false;
    const t = await shop({ setup: (fx) => {
      fx.handle(/^\/guest\/checkout$/, () => json(201, { order: order(), order_access_token: 'tok-5' }));
      fx.handle(/^\/guest\/order$/, () => json(200, order(CANCELLED))); fx.handle(/^\/guest\/order\/payments$/, () => (hold ? new Promise((r) => { refuse = r; }) : errBody(503, 'x')));
    } });
    await t.go('#/checkout'); t.fill(); t.ui.submit('placeOrder'); await t.ui.flush();
    hold = true; t.ui.click('payAgain'); await t.ui.flush();
    if (other) t.session.set(TK, 'tok-6'); else await t.go('#/shop');
    refuse(conflict('order_cancelled')); await t.ui.flush();
    assert.equal(t.location.hash, other ? '#/checkout' : '#/shop'); assert.equal(t.ui.text().includes(GONE), other);
    if (other) { assert.match(t.ui.text(), /訂單編號 5。/); assert.doesNotMatch(t.ui.text(), /打不開付款頁|還沒有?付款/); assert.doesNotMatch(t.ui.html(), /href="#\/order-status"/, 'no way to the page of the other order'); }
  }
});
