// The shopper cancels an order: the core's confirm dialog (fixed words, one at a time, Esc and Back), every answer of the platform, a lost
// connection (the order is read back, the cancel is never sent twice), and the member and guest screens. Core and screens together.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shop, json, errBody, order, plain } from './shop-helpers.mjs';

const TOKEN = { 'shopcommerce:orderAccessToken': 'tok-5' };
const refuse = (code) => errBody(409, 'conflict', { details: { code } });
const CANCELLED = { status: 1, can_cancel: false, cancel_blocked_reason: 'already_cancelled', cancelled_by: 'customer' };

// who: 'member' (#/account/orders/5) or 'guest' (#/order-status). o.order = the order now; o.cancel() = the answer of the cancel.
async function open(who, o) {
  const member = who === 'member';
  const t = await shop({ signedIn: member, cart: false, setup: (fx) => {
    const read = () => (o.read ? o.read() : json(200, o.order));
    fx.handle(/^\/orders\/5$/, read); fx.handle(/^\/guest\/order$/, ({ auth }) => (auth === 'Bearer tok-5' ? read() : errBody(401, 'unauthorized')));
    fx.handle(/^\/orders\/5\/shipments/, () => json(200, { shipments: [] }));
    const cancel = (c) => (o.cancel ? o.cancel(c) : (o.order = { ...o.order, ...CANCELLED, ...(o.after || {}) }, json(200, o.order)));
    fx.handle(/^\/orders\/5\/cancel$/, cancel); fx.handle(/^\/guest\/order\/cancel$/, cancel);
  } });
  if (!member) for (const [k, v] of Object.entries(TOKEN)) t.session.set(k, v);
  await t.go(member ? '#/account/orders/5' : '#/order-status');
  t.cancels = () => t.calls('POST', /cancel$/);
  t.dialog = () => t.body.children.find((c) => c.tag === 'dialog');
  t.part = (cls, i = 0) => t.dialog().all('cancel-dialog__' + cls)[i];
  t.ask = async () => { t.ui.click('cancelOrder'); await t.ui.flush(); };
  t.yes = async () => { t.part('confirm').fire('click'); await t.ui.flush(); };
  return t;
}
const both = (name, fn) => { for (const who of ['member', 'guest']) test(`${who}: ${name}`, () => fn(who)); };

both('confirm, send once, show the result; the reason goes along', async (who) => {
  const t = await open(who, { order: order() });
  assert.match(t.ui.html(), /data-act="cancelOrder">取消訂單/);
  await t.ask();
  assert.equal(t.cancels().length, 0, 'opening the question sends nothing');
  assert.equal(t.dialog().open, true);
  assert.equal(t.part('title').textContent, '確定要取消這筆訂單？');
  assert.equal(t.part('text').textContent, '取消後訂單將無法恢復，已保留的商品庫存會釋出。');
  assert.equal(t.sb.document.activeElement, t.part('back'), 'the focus starts on the harmless button');
  t.part('input', 0).value = 'duplicate_order'; t.part('input', 1).value = ' 重複了 ';
  await t.yes();
  assert.equal(t.cancels().length, 1);
  assert.deepEqual(plain(t.cancels()[0].body), { reason_code: 'duplicate_order', reason: '重複了' });
  assert.equal(t.dialog(), undefined, 'the dialog is gone');
  assert.match(t.ui.text(), /訂單已取消。/); assert.match(t.ui.text(), /訂單狀態 已取消/);
  assert.doesNotMatch(t.ui.html(), /data-act="(cancelOrder|payOrder|payAgain)"/, 'nothing to pay or cancel any more');
});

both('a paid order: the refund sentence before, "to be handled" after, "returned" only when the platform says so', async (who) => {
  const t = await open(who, { order: order({ payment_status: 1 }), after: { refund_state: 1 } });
  await t.ask();
  assert.match(t.part('text').textContent, /人工退款/);
  await t.yes();
  assert.match(t.ui.text(), /訂單已取消，退款將由本站處理。/); assert.doesNotMatch(t.ui.text(), /已退回/);
  for (const [refund_state, want] of [[0, null], [1, '已取消，退款處理中'], [2, '已取消，款項已退回'], [3, null]]) {
    const u = await open(who, { order: order({ ...CANCELLED, payment_status: 1, refund_state }) });
    if (want) assert.ok(u.ui.text().includes(want)); else assert.doesNotMatch(u.ui.text(), /退款處理中|已退回/);
  }
});

both('double press everywhere: one dialog, one request; buttons are locked and Esc does nothing while it is sent', async (who) => {
  let release, o = { order: order(), cancel: () => new Promise((r) => { release = () => r(json(200, { ...o.order, ...CANCELLED })); }) };
  const t = await open(who, o);
  t.ui.click('cancelOrder'); t.ui.click('cancelOrder'); await t.ui.flush(); t.ui.click('cancelOrder'); await t.ui.flush();
  assert.equal(t.body.children.filter((c) => c.tag === 'dialog').length, 1);
  const yes = t.part('confirm');
  yes.fire('click'); yes.fire('click'); yes.disabled = false; yes.fire('click'); await t.ui.flush();
  assert.equal(t.cancels().length, 1);
  assert.equal(t.part('back').disabled, true);
  t.dialog().fire('cancel'); t.dialog().close();
  assert.equal(t.dialog().open, true, 'a browser that closes it anyway gets it back');
  t.ui.hash('#/'); await t.ui.flush();
  assert.ok(t.dialog(), 'leaving the page does not hide a request on its way');
  release(); await t.ui.flush();
  assert.equal(t.dialog(), undefined);
  assert.match(t.ui.text(), /訂單已取消。/, 'and the result is still told');
});

test('core: a second call while one runs is the same promise; a broken id never reaches the guest order', async () => {
  const t = await open('guest', { order: order() });
  const p = t.C.checkout.confirmCancel(5, { guest: true });
  assert.equal(t.C.checkout.confirmCancel('5', { guest: true }), p);
  assert.deepEqual(plain(await t.C.checkout.confirmCancel(6, { guest: true })), { kind: 'error', reason: 'busy' }, 'another order is not this one');
  await t.ui.flush(); t.part('back').fire('click');
  assert.deepEqual(plain(await p), { kind: 'dismissed' });
  for (const bad of [undefined, null, 0, '', NaN, -1, '5/x', {}]) assert.deepEqual(plain(await t.C.checkout.confirmCancel(bad, { guest: true })), { kind: 'error', reason: 'not_found' });
  assert.equal(t.cancels().length, 0);
});

both('back button, Esc and the browser Back button send nothing', async (who) => {
  for (const leave of [(t) => t.part('back').fire('click'), (t) => t.dialog().fire('cancel'), (t) => t.ui.hash('#/')]) {
    const t = await open(who, { order: order() });
    await t.ask(); leave(t); await t.ui.flush();
    assert.equal(t.dialog(), undefined); assert.equal(t.cancels().length, 0);
    await t.go(who === 'member' ? '#/account/orders/5' : '#/order-status');
    assert.match(t.ui.html(), /data-act="cancelOrder">取消訂單/, 'can be asked again');
  }
});

both('the order is read again before asking: shipped meanwhile = no question, the reason is told', async (who) => {
  const o = { order: order() }, t = await open(who, o);
  o.order = order({ can_cancel: false, cancel_blocked_reason: 'shipped' });
  await t.ask();
  assert.equal(t.dialog(), undefined); assert.equal(t.cancels().length, 0);
  assert.match(t.ui.text(), /訂單已出貨，無法取消。如需協助請聯絡本站。/);
});

both('409: the platform reason, and the order as it is now', async (who) => {
  for (const [code, want] of [['shipped', /已出貨，無法取消/], ['order_changed', /狀態剛剛有變動/], ['too_close_to_delivery', /無法自行取消/], ['policy_off', /無法自行取消/], ['refunding', /無法自行取消/], ['', /狀態剛剛有變動/], ['already_cancelled', /訂單已取消。/]]) {
    const o = { order: order() }; o.cancel = () => { o.order = code === 'already_cancelled' ? order(CANCELLED) : order({ can_cancel: false, cancel_blocked_reason: code || 'shipped', fulfillment_status: 1 }); return refuse(code); };
    const t = await open(who, o);
    await t.ask(); await t.yes();
    assert.match(t.ui.text(), want, code); assert.equal(t.cancels().length, 1);
    assert.doesNotMatch(t.ui.html(), /data-act="cancelOrder"/, code);
  }
});

both('lost connection: the order is read back, never cancelled a second time', async (who) => {
  for (const lost of [() => Promise.reject(new Error('offline')), () => errBody(503, 'x'), () => json(200, null)]) {
    let o = { order: order() }; o.cancel = () => { o.order = order(CANCELLED); return lost(); };   // it did arrive
    let t = await open(who, o); await t.ask(); await t.yes();
    assert.match(t.ui.text(), /訂單已取消。/); assert.equal(t.cancels().length, 1);
    t = await open(who, { order: order(), cancel: lost });   // it did not
    await t.ask(); await t.yes();
    assert.match(t.ui.text(), /訂單目前沒有取消/); assert.equal(t.cancels().length, 1);
    assert.match(t.ui.html(), /data-act="cancelOrder">取消訂單/);
    let gone = false; o = { read: () => (gone ? errBody(503, 'x') : json(200, order())), cancel: () => { gone = true; return lost(); } };   // nobody knows
    t = await open(who, o); await t.ask(); await t.yes();
    assert.match(t.ui.text(), /還不確定訂單有沒有取消/); assert.equal(t.cancels().length, 1);
  }
});

both('429, 422 and an ended session', async (who) => {
  for (const [r, want] of [[errBody(429, 'rate_limited'), /操作太頻繁，請稍後再試。/], [errBody(404, 'not_found'), who === 'guest' ? /這個訂單連結已經失效/ : /找不到這筆訂單/], [errBody(422, 'validation_failed'), /請|稍後/]]) {
    const t = await open(who, { order: order(), cancel: () => r });
    await t.ask(); await t.yes();
    assert.match(t.ui.text(), want); assert.equal(t.cancels().length, 1);
  }
  const g = await open('guest', { order: order(), cancel: () => errBody(401, 'unauthorized') });
  await g.ask(); await g.yes();
  assert.match(g.ui.text(), /這個訂單連結已經失效。 請用下單時填寫的 email 登入或註冊會員/);
});

both('not offered: the reason is shown; an older platform without can_cancel looks as before', async (who) => {
  for (const [reason, want] of [['shipped', /已出貨，無法取消/], ['policy_off', /無法自行取消/], ['paid_not_allowed', /無法自行取消/]]) {
    const t = await open(who, { order: order({ can_cancel: false, cancel_blocked_reason: reason }) });
    assert.match(t.ui.text(), want); assert.doesNotMatch(t.ui.html(), /data-act="cancelOrder"/);
    t.ui.click('cancelOrder'); await t.ui.flush(); assert.equal(t.cancels().length, 0);
  }
  const old = order(); for (const k of ['can_cancel', 'cancel_blocked_reason', 'cancelled_by', 'refund_state']) delete old[k];
  const t = await open(who, { order: old });
  assert.doesNotMatch(t.ui.text(), /取消/);
});

/* ---- the order on the screen is the order that is cancelled ---- */

const TK = 'shopcommerce:orderAccessToken';
// Two guest orders, 5 and 6, each with its own token.
async function two(o = {}) {
  const orders = { 5: order(), 6: order({ id: 6 }) }, cancelled = [];
  let release;
  const t = await shop({ setup: (fx) => {
    fx.handle(/^\/guest\/checkout$/, () => new Promise((r) => { release = () => r(json(201, { order: order({ id: 6 }), order_access_token: 'tok-6' })); }));
    fx.handle(/^\/guest\/order\/payments$/, () => json(503, {}));
    fx.handle(/^\/guest\/order$/, ({ auth }) => json(200, orders[auth.slice(-1)]));
    fx.handle(/^\/guest\/order\/cancel$/, ({ auth }) => { const id = auth.slice(-1); cancelled.push(auth); if (o.lost) return Promise.reject(new Error('offline')); orders[id] = { ...orders[id], ...CANCELLED }; return json(200, orders[id]); });
  } });
  t.session.set(TK, 'tok-5');
  await t.go('#/checkout'); t.fill(); t.ui.submit('placeOrder'); await t.ui.flush();   // a slow checkout of order 6
  await t.go('#/order-status');
  assert.match(t.ui.text(), /訂單 #5/);
  const dialog = () => t.body.children.find((c) => c.tag === 'dialog');
  return Object.assign(t, { orders, cancelled, dialog, checkoutAnswers: async () => { release(); await t.ui.flush(); assert.equal(t.session.get(TK), 'tok-6'); },
    yes: async () => { dialog().all('cancel-dialog__confirm')[0].fire('click'); await t.ui.flush(); } });
}

test('guest: another order\'s token is stored while the question is open: the order asked about is the one cancelled, and read back', async () => {
  for (const lost of [false, true]) {
    const t = await two({ lost });
    t.ui.click('cancelOrder'); await t.ui.flush();
    assert.equal(t.dialog().all('cancel-dialog__order')[0].textContent, '訂單 #5');
    await t.checkoutAnswers();
    const n = t.fx.log.length;
    await t.yes();
    assert.deepEqual(t.cancelled, ['Bearer tok-5']);
    assert.equal(t.orders[6].status, 0);
    assert.ok(t.fx.log.slice(n).every((r) => r.auth === 'Bearer tok-5'), 'the read-back too');
    assert.match(t.ui.text(), lost ? /訂單目前沒有取消/ : /訂單 #5 訂單已取消。/);
  }
});

test('guest: another order\'s token was stored before the button is pressed: nothing is asked or sent, the page is loaded again and says so', async () => {
  const t = await two();
  await t.checkoutAnswers();
  t.ui.click('cancelOrder'); await t.ui.flush();
  assert.equal(t.dialog(), undefined); assert.deepEqual(t.cancelled, []);
  assert.match(t.ui.text(), /訂單 #6 這個頁面剛才顯示的是另一筆訂單，已經重新載入，沒有取消任何訂單。/);
  t.ui.click('cancelOrder'); await t.ui.flush();
  assert.equal(t.dialog().all('cancel-dialog__order')[0].textContent, '訂單 #6');
});

test('member: an answer about another order is never asked about; another order opened while the first is being read gets its own question', async () => {
  const wrong = await shop({ signedIn: true, setup: (fx) => fx.handle(/^\/orders\/5$/, () => json(200, order({ id: 6 }))) });
  assert.deepEqual(plain(await wrong.C.checkout.confirmCancel(5)), { kind: 'other_order' });
  const wait = [];
  let slow = false;
  const t = await shop({ signedIn: true, setup: (fx) => {
    fx.handle(/^\/orders\/(\d+)$/, ({ m }) => (slow && m[1] === '5' ? new Promise((r) => { wait.push(() => r(json(200, order()))); }) : json(200, order({ id: Number(m[1]) }))));
    fx.handle(/^\/orders\/(\d+)\/cancel$/, ({ m }) => json(200, order({ id: Number(m[1]), ...CANCELLED })));
  } });
  const dialogs = () => t.body.children.filter((c) => c.tag === 'dialog');
  await t.go('#/account/orders/5'); slow = true; t.ui.click('cancelOrder'); await t.ui.flush();
  await t.go('#/account/orders/6'); wait.forEach((f) => f()); await t.ui.flush();
  assert.equal(dialogs().length, 0, 'no question about a page that was left');
  t.ui.click('cancelOrder'); await t.ui.flush();
  assert.equal(dialogs().length, 1); assert.equal(dialogs()[0].all('cancel-dialog__order')[0].textContent, '訂單 #6');
  dialogs()[0].all('cancel-dialog__confirm')[0].fire('click'); await t.ui.flush();
  assert.deepEqual(t.calls('POST', /cancel$/).map((c) => c.path), ['/orders/6/cancel']);
});

both('leaving the page after confirming: every outcome is told with the order number and stays until it is closed', async (who) => {
  const offline = () => Promise.reject(new Error('offline'));
  for (const [answer, want, gone] of [[() => json(200, order(CANCELLED)), /訂單 #5：訂單已取消。/], [() => refuse('shipped'), /訂單 #5：訂單已出貨，無法取消。/], [offline, /訂單 #5：連線中斷，訂單目前沒有取消。/],
    [offline, /訂單 #5：連線中斷，還不確定訂單有沒有取消。/, true], [() => errBody(429, 'rate_limited'), /訂單 #5：操作太頻繁/]]) {
    let release, unread = false;
    const t = await open(who, { read: () => (unread ? errBody(503, 'x') : json(200, order())), cancel: () => new Promise((r, j) => { release = () => Promise.resolve(answer()).then(r, j); }) });
    await t.ask(); await t.yes(); await t.go('#/'); unread = !!gone;
    release(); await t.ui.flush();
    assert.match(t.ui.text(), want);
    assert.equal(t.cancels().length, 1);
    await t.go('#/shop'); assert.match(t.ui.text(), want, 'still there on the next page');
    t.ui.click('closeNote'); assert.doesNotMatch(t.ui.text(), /訂單 #5：/);
  }
  const t = await open(who, { order: order() }); await t.ask(); await t.ui.flush(); t.part('back').fire('click'); await t.go('#/');
  assert.doesNotMatch(t.ui.html(), /page-note/, 'going back is not an outcome');
});

test('the outcome stays longer than a toast', async () => {
  let release;
  const t = await open('guest', { order: order(), cancel: () => new Promise((r) => { release = () => r(refuse('shipped')); }) });
  await t.ask(); await t.yes(); await t.go('#/'); release(); await t.ui.sleep(2500);
  assert.match(t.ui.text(), /訂單 #5：/);
});

both('left and came back before the answer: the page is read again, so it does not offer to cancel a cancelled order', async (who) => {
  let release; const o = { order: order() }; o.cancel = () => new Promise((r) => { release = () => { o.order = order(CANCELLED); r(json(200, o.order)); }; });
  const t = await open(who, o), here = who === 'member' ? '#/account/orders/5' : '#/order-status';
  await t.ask(); await t.yes(); await t.go('#/'); await t.go(here); release(); await t.ui.flush();
  assert.match(t.ui.text(), /訂單 #5：訂單已取消。/); assert.match(t.ui.text(), /訂單狀態 已取消/); assert.doesNotMatch(t.ui.html(), /data-act="cancelOrder"/);
});

both('cancelled by the site meanwhile, refund pending: the refund text is what is shown, before or after the question', async (who) => {
  const gone = order({ ...CANCELLED, cancelled_by: 'merchant', payment_status: 1, refund_state: 1 });
  const o = { order: order({ payment_status: 1 }) }, t = await open(who, o);
  o.order = gone; await t.ask();
  assert.equal(t.dialog(), undefined); assert.match(t.ui.text(), /已取消，退款處理中/);
  const p = { order: order({ payment_status: 1 }) }; p.cancel = () => { p.order = gone; return refuse('already_cancelled'); };
  const u = await open(who, p); await u.ask(); await u.yes();
  assert.match(u.ui.text(), /已取消，退款處理中/);
  p.order = order({ payment_status: 1 }); p.cancel = () => { p.order = gone; return refuse('order_changed'); };
  const v = await open(who, p); await v.ask(); await v.yes();
  assert.match(v.ui.text(), /已取消，退款處理中/);
});
