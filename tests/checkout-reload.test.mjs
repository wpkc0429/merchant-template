// The open checkout attempt outlives the page: reload, closed tab, a second tab. The core keeps { key, at, last, maybe } in localStorage
// (checkout.js); two shops that share `storage` are two tabs of one browser, a closed one is a page that is gone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { json, errBody, conflict, sandbox, platform, memberRoutes } from './booking-helpers.mjs';
import { plain, PRODUCT, SKU, order } from './shop-helpers.mjs';
import { open, OPEN, BACK, LOOK, offline } from './checkout-helpers.mjs';

const HOUR = 3600e3, MADE = '你在另一個分頁送出的訂單已經成立。', WAY_OUT = '請先回到商品頁，再進入結帳重新送出。';
const KEY = /^shopcommerce:checkoutTry:/;
const recordKey = (t) => [...t.store.keys()].find((k) => KEY.test(k));
const stored = (t) => { const k = recordKey(t); return k ? JSON.parse(t.store.get(k)) : null; };
const record = (t) => { const r = stored(t); return r && r.at ? r : null; };   // at: 0 = a key that was not sent yet
const tab = (t, o = {}) => open({ p: t.p, storage: t.store, cart: false, ...o });   // the bag comes out of the storage
const reload = (t, o) => { t.close(); return tab(t, o); };
const keysOf = (...tabs) => new Set(tabs.flatMap((t) => t.keys()));
const older = (t, ms, both = true) => { const r = record(t); t.store.set(recordKey(t), JSON.stringify({ ...r, at: r.at - ms, ...(both ? { last: r.last - ms } : {}) })); };
const running = () => errBody(409, 'idempotency_key_in_progress');
const login = async (t, email = 'amy@example.com') => { await t.C.member.login({ email, password: 'password1', remember: true }); await t.ui.flush(); };

/* ---------- reload, closed tab ---------- */

test('reload, or another tab after closing this one: the same order sent again is the first one, whenever the page went away', async () => {
  for (const when of ['during', 'after']) for (const how of when === 'during' ? ['hold'] : ['lost', () => errBody(500, 'x'), () => errBody(409, 'idempotency_key_in_progress')]) {
    const t = await open(); await t.send(how);
    if (when === 'during') t.p.release('lost');   // it arrives, but there is no page any more
    t.close(); const u = await tab(t); u.has(OPEN); await u.send();
    assert.equal(keysOf(t, u).size, 1); assert.equal(t.p.orders.length, 1); u.has('訂單成立了'); u.has('訂單編號 5。');
    assert.equal(record(u), null); assert.equal(u.C.cart.count(), 0);
  }
});

test('the record is there before the request leaves, and holds a key, two times and a flag: nothing of the person or the bag', async () => {
  let at; const t = await open(); t.type('name', '王大同');
  await t.send(() => { at = record(t); return offline(); });
  assert.ok(at, 'written before the request'); assert.equal(at.maybe, false); assert.equal(at.key, t.keys()[0]);
  for (const r of [at, record(t)]) { assert.deepEqual(Object.keys(r).sort(), ['at', 'key', 'last', 'maybe']); assert.equal(typeof r.at, 'number'); assert.equal(typeof r.last, 'number'); }
  assert.equal(record(t).maybe, true);
  const all = JSON.stringify([...t.store, ...t.session]); for (const x of ['王大同', '0912345678', 'g@example.com', '測試路']) assert.ok(!all.includes(x), x);
});

test('reload, then other content: refused, and the way out works at once; nobody goes round in circles', async () => {
  const t = await open(); await t.send('lost');
  const u = await reload(t); u.type('name', '王大明'); await u.send(); u.has(WAY_OUT); assert.equal(t.p.orders.length, 1); assert.equal(record(u), null);
  await u.again(); u.hasNot('還不確定'); await u.send(); u.has('訂單編號 6。'); assert.equal(t.p.orders.length, 2);
  // a reload in place of the way: free as well
  const v = await open(); await v.send('lost'); const w = await reload(v); w.type('name', '王大明'); await w.send();
  const x = await reload(w); x.hasNot('還不確定'); x.type('name', '王大明'); await x.send(); x.has('訂單編號 6。');
});

test('a clear answer leaves nothing behind for the next page; 429, 404 and a closed site do not settle an earlier try, also after a reload', async () => {
  for (const no of [() => errBody(422, 'checkout_unavailable'), () => errBody(404, 'x'), () => errBody(429, 'x'), () => errBody(503, 'site_disabled')]) {
    const t = await open(); await t.send(no); assert.equal(record(t), null); const u = await reload(t); u.hasNot('還不確定'); await u.send(); assert.equal(keysOf(t, u).size, 2);
  }
  for (const no of [() => errBody(404, 'x'), () => errBody(429, 'x'), () => errBody(503, 'site_disabled')]) {
    const t = await open(); await t.send('lost'); const u = await reload(t); await u.send(no); const v = await reload(u); v.has(OPEN); await v.send();
    assert.equal(keysOf(t, u, v).size, 1); assert.equal(t.p.orders.length, 1);
  }
  const t = await open(); await t.send('gone'); const u = await reload(t); await u.send(() => errBody(422, 'checkout_unavailable')); assert.equal(record(u), null);
});

test('the age counts from the first try, over reloads: 23 hours, and five minutes for "still being processed"', async () => {
  for (const [ms, same] of [[22 * HOUR, true], [23.1 * HOUR, false]]) {
    const t = await open(); await t.send('gone'); older(t, ms); const u = await reload(t);
    if (same) u.has(OPEN); else u.hasNot('還不確定'); await u.send('gone'); assert.equal(keysOf(t, u).size, same ? 1 : 2, String(ms));
    if (same) { assert.ok(Date.now() - record(u).at >= ms, 'sending again does not make it younger'); older(u, 1.1 * HOUR); const v = await reload(u); v.hasNot('還不確定'); }
  }
  const busy = () => errBody(409, 'idempotency_key_in_progress'), t = await open(); await t.send('gone');
  const u = await reload(t); await u.send(busy); u.has('請稍等一下再按一次'); older(u, 6 * 60e3);
  const v = await reload(u); await v.send(busy); v.has('一直沒有結果'); assert.equal(record(v), null); await v.again(); await v.send(); v.has('訂單成立了');
});

test('"still being processed" is measured from the last request that can be running, not from the first', async () => {
  // the first try never arrived; minutes later it is sent again, and that one runs when another tab, or a retry, asks
  const t = await open(); await t.send('gone'); older(t, 6 * 60e3); const u = await reload(t); await u.send('hold'); const first = u.p.release, v = await tab(u);
  await v.send(running); v.has('請稍等一下再按一次'); assert.equal(keysOf(t, u, v).size, 1); first('ok'); await u.ui.flush(); await v.ui.flush(); v.has(MADE); assert.equal(t.p.orders.length, 1);
  const a = await open(); await a.send('gone'); older(a, 6 * 60e3); const b = await reload(a); await b.send('gone'); await b.send(running); b.has('請稍等一下再按一次');
  const c = await reload(b); await c.send(running); c.has('請稍等一下再按一次'); assert.equal(keysOf(a, b, c).size, 1);
  // both at one moment: what the other tab wrote comes as an event only
  const d = await open(); await d.send('gone'); older(d, 6 * 60e3); const e = await reload(d), f = await tab(e), before = d.store.get(recordKey(d));
  await e.send('hold'); f.sb.localStorage.getItem = ((get) => (k) => (KEY.test(k) && f.late ? before : get(k)))(f.sb.localStorage.getItem); f.late = true;
  f.p.next.push('hold'); f.ui.submit('placeOrder'); f.late = false; f.fire('storage', { key: recordKey(e), newValue: JSON.stringify({ ...JSON.parse(before), last: Date.now() - 5 }) });
  await f.ui.flush(); await f.release(running); f.has('請稍等一下再按一次');
  // and the other way round: no event comes, only the record tells
  const g = await open(); await g.send('gone'); older(g, 6 * 60e3); const h = await reload(g), i = await tab(h);
  await i.send('hold'); const answer = i.p.release; i.close(); await h.send('hold'); answer(running); await i.ui.flush(); i.has('請稍等一下再按一次');
});

test('a run that really broke off: pressing again and again, also over a reload, does not start the five minutes anew', async () => {
  let t = await open(); await t.send('gone');
  for (let i = 0; i < 4; i++) { older(t, 60e3); t = await reload(t); await t.send(running); t.has('請稍等一下再按一次'); await t.send(() => errBody(429, 'x')); }
  older(t, 61e3); t = await reload(t); await t.send(running); t.has('一直沒有結果'); await t.send(running); t.has('一直沒有結果'); await t.again(); await t.send(); t.has('訂單成立了'); assert.equal(t.p.orders.length, 1);
});

test('a record of before, without the time of the last request: the five minutes start with the next one', async () => {
  for (const last of [undefined, 'x', Date.now() + HOUR, 5]) {
    let t = await open(); await t.send('gone'); const r = record(t); t.store.set(recordKey(t), JSON.stringify({ key: r.key, at: r.at - HOUR, maybe: true, last }));
    t = await reload(t); t.has(OPEN); await t.send(running); t.has('請稍等一下再按一次', String(last)); older(t, 6 * 60e3); t = await reload(t); await t.send(running); t.has('一直沒有結果', String(last));
  }
});

/* ---------- the order that comes back is an old one ---------- */

const old = (over, reason) => (fx) => { fx.handle(/^\/guest\/order\/payments$/, () => (reason ? conflict(reason) : errBody(503, 'x'))); fx.handle(/^\/guest\/order$/, () => json(200, order({ items: [{ id: 1, product_id: 1, product_title: '玫瑰', sku_id: 11, sku_code: 'A', options: { size: 'M' }, quantity: 1, price_amount: 1000, line_total: 1000, gift_message: '' }], ...over }))); };
const PAID = { payment_status: 1 }, GONE = { status: 1, can_cancel: false }, UNPAID = /還沒有?付款|目前打不開付款頁/;
const again = async (setup, o = {}) => { const t = await open(o); await t.send('lost'); return reload(t, { ...o, setup }); };

test('sent again, and the first order was paid meanwhile: its page, never "not paid yet"', async () => {
  const t = await again(old(PAID, 'order_not_payable')); await t.send(); await t.ui.flush();
  assert.equal(t.location.hash, '#/order-status'); t.has('這張訂單不用再付款。'); t.has('已付款'); assert.doesNotMatch(t.ui.text(), UNPAID); assert.doesNotMatch(t.ui.html(), /data-act="payAgain"/);
  await t.go('#/'); await t.go('#/order-status'); t.hasNot('不用再付款', 'said once');
});

test('sent again, and the first order was cancelled meanwhile: said, and one press puts the goods back for a new order', async () => {
  const t = await again(old(GONE, 'order_cancelled')); await t.send(); await t.ui.flush();
  assert.equal(t.location.hash, '#/order-status'); t.has('這張訂單已取消，請重新下單。'); assert.match(t.ui.html(), /href="#\/shop">重新選購/); assert.doesNotMatch(t.ui.text(), UNPAID); assert.equal(t.C.cart.count(), 0);
  t.ui.click('rebuy'); await t.ui.flush(); assert.equal(t.C.cart.count(), 1); t.has('已把 1 項商品加入購物袋'); assert.match(t.ui.html(), /href="#\/checkout"[^>]*>前往結帳/);
  await t.go('#/checkout'); t.hasNot('還不確定'); await t.send(); assert.equal(t.p.orders.length, 2, 'a genuinely new order'); assert.notEqual(t.keys().at(-1), t.keys()[0]);
});

test('the same with a discount code: the order is looked up before anybody is asked to pay', async () => {
  for (const [over, say] of [[PAID, '這張訂單不用再付款。'], [GONE, '這張訂單已取消，請重新下單。'], [{ id: 6 }, '確認要購買再前往付款。']]) {
    const t = await again(old(over), { config: { promoCodes: true } }); t.type('promo', ''); t.type('promo', 'SAVE'); t.p.keys.clear(); await t.send(); await t.ui.flush();
    t.has(say); assert.equal(t.location.hash, say.startsWith('確認') ? '#/checkout' : '#/order-status'); assert.equal(t.calls('POST', /payments$/).length, 0);
    if (!say.startsWith('確認')) continue;
    t.has('這筆訂單可能已經付過款。如果已經付過，請不要再付。'); assert.match(t.ui.html(), /<a class="btn-primary auth-btn" href="#\/order-status">查看付款狀態/); assert.match(t.ui.html(), /auth-btn--ghost" type="button" data-act="payAgain">還沒付過，前往付款/); t.hasNot('查看這筆訂單');
    await t.go('#/order-status'); t.has('還沒有收到付款結果。'); assert.match(t.ui.html(), /class="btn-primary auth-btn" type="button" data-act="recheckOrder"/);
  }
});

test('sent again, and the payment page cannot be opened for another reason: nobody knows whether it is paid, so nothing is claimed', async () => {
  const t = await again(old({})); await t.send(); t.has('這筆訂單可能已經付過款。如果已經付過，請不要再付。'); assert.doesNotMatch(t.ui.text(), UNPAID);
  const u = await open({ setup: old({}) }); await u.send(); u.has('這筆訂單還沒付款', 'a first order is not paid, as before');
});

test('left, or reading a policy page, when the old order comes back: the same truth there', async () => {
  for (const [over, reason, say] of [[PAID, 'order_not_payable', '不用再付款'], [GONE, 'order_cancelled', '已取消，請重新下單']]) for (const at of ['#/shop', '#/legal/privacy']) {
    let answer; const t = await again((fx) => { old(over, reason)(fx); fx.handle(/^\/guest\/order\/payments$/, () => new Promise((r) => { answer = () => r(conflict(reason)); })); });
    await t.send(); await t.go(at); answer(); await t.ui.flush(); t.has(say, at); assert.doesNotMatch(t.ui.text(), UNPAID, at);
    if (at !== '#/shop') { await t.go('#/checkout'); t.has(say, 'back in checkout'); assert.doesNotMatch(t.ui.text(), UNPAID); await t.go('#/order-status'); t.has(say); }
    const u = await again(old(over, reason)); await u.send('hold'); await u.go(at === '#/shop' ? at : '#/story'); await u.release('ok'); u.has('付款狀態請看訂單頁。'); assert.doesNotMatch(u.ui.text(), UNPAID);
  }
});

test('前往付款 for an order that needs none: the order as it is now; another order in the storage is not mixed up with it', async () => {
  let paid = false; const setup = (fx) => { fx.handle(/^\/guest\/order\/payments$/, () => (paid ? conflict('order_not_payable') : errBody(503, 'x'))); fx.handle(/^\/guest\/order$/, () => json(200, order(paid ? PAID : {}))); };
  for (const from of ['#/checkout', '#/order-status']) for (const other of [false, true]) {
    paid = false; const t = await open({ setup }); await t.send(); if (from !== '#/checkout') await t.go(from); assert.match(t.ui.html(), /data-act="payAgain"/);
    paid = true; if (other) t.session.set('shopcommerce:orderAccessToken', 'tok-77');
    t.ui.click('payAgain'); await t.ui.flush(); await t.ui.flush(); t.has('這張訂單不用再付款。', from + other); assert.doesNotMatch(t.ui.text(), UNPAID);
    assert.equal(t.location.hash, other ? from : '#/order-status');
  }
});

test('the last piece: the bag is empty after the reload, and the order that may exist is still named', async () => {
  const gone = (fx) => fx.handle(/^\/products/, () => json(200, { products: [{ ...PRODUCT, skus: [{ ...SKU, stock_qty: 0 }] }], total: 1 }));
  const t = await open(); await t.send('lost'); const u = await reload(t, { setup: gone }); u.has('購物袋是空的'); u.has(LOOK);
  const v = await open({ enter: false, cart: false }); await v.go('#/checkout'); v.has('購物袋是空的'); v.hasNot('還不確定');
});

/* ---------- two tabs ---------- */

test('a frozen page (back/forward cache) that comes back asks again: not a used key, and no word about it when nothing happened', async () => {
  const back = async (t) => { t.thaw(); t.fire('pageshow', { persisted: true }); await t.ui.flush(); }, MAY = '你可能已經在另一個分頁送出訂單。';
  for (const sent of [false, true]) {   // the frozen page had sent it itself, or only shared the key
    const t = await open(); if (sent) await t.send('lost'); t.close(); const u = await tab(t); await u.send(); await back(t);
    t.has(sent ? LOOK : MAY); t.hasNot(sent ? MAY : '還不確定'); t.has('購物袋是空的'); t.refill(); await t.send(); assert.ok(!u.keys().includes(t.keys().at(-1)), 'a key of its own'); assert.equal(t.p.orders.length, 2); t.has('訂單編號 6。');
  }
  const t = await open(); t.close(); await back(t); t.hasNot(MAY); await t.send('lost'); t.close(); await back(t); t.has(OPEN); t.hasNot(MAY);
  const u = await open(); u.close(); const v = await tab(u); await v.send(() => errBody(422, 'checkout_unavailable')); await v.again(); await v.send('lost'); await back(u); u.has(OPEN);   // another attempt is open: that one
  const w = await open(); await w.send('lost'); w.type('name', '王大明'); await w.send(); await back(w); w.has(WAY_OUT); w.hasNot(MAY);
  for (const send of [false, true]) { const x = await open({ enter: false }); x.store.fail = 'all'; await x.go('#/checkout'); x.fill(); if (send) await x.send('lost'); await back(x); x.hasNot(MAY, 'blocked storage'); if (send) x.has(OPEN); await x.send(); assert.equal(new Set(x.keys()).size, 1); }
});

test('frozen without an answer, and another tab closed the attempt with other content: the own order is what is uncertain', async () => {
  for (const reload1 of [false, true]) {   // sent by this page, or by this one before a reload
    let t = await open(); await t.send('lost'); if (reload1) t = await reload(t); t.close(); const u = await tab(t); u.type('name', '王大明'); await u.send(); u.has(WAY_OUT); u.close();
    t.thaw(); t.fire('pageshow', { persisted: true }); await t.ui.flush(); t.has(LOOK); t.hasNot('另一個分頁'); t.hasNot('不會變成兩筆訂單');
  }
});

// A page without an answer that is frozen somewhere, and another tab that ends the attempt meanwhile: with other content (the record goes, nobody knows), or by getting the order.
const thaw = async (t) => { t.thaw(); t.fire('pageshow', { persisted: true }); await t.ui.flush(); };
const ends = async (t, how = 'other') => { t.close(); const u = await tab(t); if (how === 'other') u.type('name', '王大明'); await u.send(); u.has(how === 'other' ? WAY_OUT : '訂單成立了'); u.close(); };

test('no answer, left the checkout, frozen: wherever the page was, the next entry says once that the order may exist', async () => {
  for (const at of ['#/shop', '#/product/rose', '#/order-status', '#/legal/privacy', '#/story', '#/booking', '#/login']) for (const how of ['other', 'same']) {
    const t = await open(); await t.send('lost'); await t.go('#/shop'); await t.go(at); await ends(t, how); await thaw(t); t.hasNot('不會變成兩筆訂單', at);
    await t.go('#/checkout'); t.has(LOOK, at + how); assert.equal(t.ui.text().split('還不確定').length, 2, 'said once on the screen'); await t.again(); t.hasNot('還不確定', at + how);
  }
  const t = await open(); await t.send('lost'); await t.go('#/shop'); await ends(t); await thaw(t); await t.go('#/checkout'); t.has(LOOK); await t.send(); t.hasNot('還不確定'); assert.equal(new Set(t.keys()).size, 2); assert.equal(t.p.orders.length, 2, 'the customer went on after reading it');
  const u = await open(); await u.send('lost'); await u.go('#/shop'); await thaw(u); await u.go('#/checkout'); u.has(OPEN, 'nothing happened: the attempt goes on'); u.hasNot('請先查看'); await u.send(); assert.equal(u.p.orders.length, 1);
});

test('frozen on a policy page opened from checkout: said in checkout, and also when the visitor goes somewhere else first', async () => {
  const t = await open(); await t.send('lost'); await t.go('#/legal/privacy'); await ends(t); await thaw(t); await t.go('#/checkout'); t.has(LOOK); await t.again(); t.hasNot('還不確定');
  const u = await open(); await u.send('lost'); await u.go('#/legal/privacy'); await ends(u); await thaw(u); await u.go('#/shop'); await u.go('#/checkout'); u.has(LOOK); await u.again(); u.hasNot('還不確定');
});

test('left while the order was on its way: the note on the page does not promise one order any more', async () => {
  const t = await open(); await t.send('hold'); await t.go('#/shop'); await t.release('lost'); t.has(BACK); await ends(t); await thaw(t);
  t.has(LOOK); t.hasNot('不會變成兩筆訂單'); await t.go('#/checkout'); t.has(LOOK); assert.equal(t.ui.text().split('還不確定').length, 2); await t.again(); t.hasNot('還不確定');
});

test('a third attempt that is open by then does not hide the own one; the last piece is gone: said over the empty bag', async () => {
  const t = await open(); await t.send('lost'); await t.go('#/shop'); t.close(); const u = await tab(t); u.type('name', '王大明'); await u.send(); await u.again(); await u.send('lost'); u.close();
  await thaw(t); await t.go('#/checkout'); t.has(LOOK); await t.again(); t.has(OPEN);
  const v = await open(); await v.send('lost'); await v.go('#/shop'); await ends(v); await thaw(v); v.C.cart.clear(); await v.go('#/checkout'); v.has('購物袋是空的'); v.has(LOOK);
});

test('what became of the order is known: nothing uncertain is said on the next entry', async () => {
  const none = async (t, why) => { await thaw(t); await t.again(); t.hasNot('還不確定', why); };
  const t = await open(); await t.send('lost'); await t.send(); await t.go('#/shop'); assert.equal(t.C.cart.add(PRODUCT, SKU, 'M', 1, '', null).ok, true); await none(t, 'made here');
  const u = await open(); await u.send('lost'); await u.send(() => errBody(422, 'checkout_unavailable')); await none(u, 'refused with a look at the key');
  const v = await open(); await v.send('lost'); await v.go('#/shop'); const w = await tab(v); await w.send(); await none(v, 'made elsewhere, and heard');
  const x = await open(); await x.send('lost'); await x.go('#/shop'); await ends(x); await thaw(x); const y = await tab(x); await y.send(); await x.go('#/checkout'); x.has(LOOK, 'the news of a later order is not the news of this one');
});

test('sign-out or another member: the next person is told nothing about it', async () => {
  for (const next of ['nobody', 'bob']) for (const lost of [false, true]) {
    const mail = { now: 'amy@example.com' }, setup = (fx) => fx.handle(/^\/me$/, () => json(200, { id: 7, email: mail.now }));
    const t = await open({ enter: false, setup }); await login(t); await t.go('#/checkout'); t.fill(); await t.send('lost'); await t.go('#/shop');
    if (lost) { t.close(); t.store.delete(recordKey(t)); await thaw(t); }
    if (next === 'nobody') await t.C.member.logout(); else { mail.now = 'bob@example.com'; await login(t, 'bob@example.com'); }
    await t.ui.flush(); await t.go('#/checkout'); t.hasNot('還不確定', next + lost);
  }
  const g = await open(); await g.send('lost'); await g.go('#/shop'); await ends(g); await thaw(g); await login(g); await g.go('#/checkout'); g.has(LOOK, 'a guest who signs in is the same person');
});

test('refused, then frozen while another tab used the key: a new key, and the form still says what was wrong', async () => {
  const back = async (t) => { t.thaw(); t.fire('pageshow', { persisted: true }); await t.ui.flush(); };
  for (const [refusal, say] of [[() => errBody(422, 'checkout_unavailable'), '目前無法為此帳號完成結帳'], [() => errBody(422, 'validation_failed', { details: [{ pointer: '/shipping_address/phone', message: 'x' }] }), '']]) {
    const t = await open(), u = await tab(t); await t.send(refusal); const text = t.ui.text(), wrong = (t.ui.html().match(/aria-invalid="true"/g) || []).length; if (say) t.has(say); else assert.equal(wrong, 1);
    t.close(); await u.send(); u.refill(); u.close(); assert.equal(u.keys()[0], t.keys()[0], 'the same key'); await back(t);
    assert.equal(t.ui.text(), text); assert.equal((t.ui.html().match(/aria-invalid="true"/g) || []).length, wrong); t.hasNot('另一個分頁');
    await t.send(); assert.notEqual(t.keys().at(-1), u.keys()[0]); assert.equal(t.p.orders.length, 2); t.has('訂單編號 6。');
  }
  // the way out of a used key goes over a new entry: coming back makes no new key, so pressing again makes no second order
  const w = await open(); await w.send('lost'); w.type('name', '王大明'); await w.send(); w.has(WAY_OUT); await back(w); await w.send(); w.has(WAY_OUT); assert.equal(new Set(w.keys()).size, 1); assert.equal(w.p.orders.length, 1);
});

test('the news of the order comes after this tab wrote the attempt down again: the record goes', async () => {
  const t = await open(), u = await tab(t); await t.send('hold'); const first = t.p.release; await u.send('hold'); u.close(); const key = t.keys()[0], at = record(t).at;
  first('ok'); await t.ui.flush(); assert.equal(record(t), null); await u.release(running); assert.equal(record(u).key, key, 'written again'); u.has('請稍等一下');
  u.fire('storage', { key: recordKey(u), newValue: JSON.stringify({ key, at, made: true }) }); await u.ui.flush(); assert.equal(record(u), null); u.has(MADE); const v = await tab(u); v.hasNot('還不確定');
});

test('tabs in checkout share the key before anything is sent: sent at the very same moment, it is one order', async () => {
  const t = await open(), u = await tab(t); const r = stored(t); assert.deepEqual([r.at, r.maybe], [0, false]); t.hasNot('還不確定'); u.hasNot('還不確定');
  const late = u.sb.localStorage.getItem(recordKey(t)); await t.send('hold'); const first = t.p.release;
  u.sb.localStorage.getItem = ((get) => (k) => (KEY.test(k) ? late : get(k)))(u.sb.localStorage.getItem);   // what the first tab wrote has not arrived yet
  await u.send('hold'); first('ok'); await t.ui.flush(); await u.release('ok');
  assert.equal(keysOf(t, u).size, 1); assert.equal(t.p.orders.length, 1); u.has('訂單編號 5。');
  const v = await reload(await open()); v.hasNot('還不確定', 'a key that was never sent says nothing'); await v.send(); v.has('訂單成立了');
});

test('second tab, one after the other: it goes on with the attempt of the first', async () => {
  const t = await open(), u = await tab(t); await t.send('lost');
  await u.go('#/shop'); await u.go('#/checkout'); u.has(OPEN); await u.send(); u.has('訂單編號 5。'); assert.equal(t.p.orders.length, 1); assert.equal(keysOf(t, u).size, 1);
  await t.ui.flush(); t.hasNot('還不確定'); t.has(MADE); t.has('購物袋是空的'); t.hasNot('在這裡送出'); assert.equal(t.C.checkout.attempt().maybe, false);
  t.refill(); await t.send(); assert.notEqual(t.keys().at(-1), u.keys()[0], 'a settled key is not used again');
});

test('both tabs stand in checkout already and send at the same time: one key, one order', async () => {
  const t = await open(), u = await tab(t); await t.send('hold');
  await u.send(() => errBody(409, 'idempotency_key_in_progress')); u.has('還在處理，請稍等一下再按一次'); assert.equal(keysOf(t, u).size, 1);
  await t.release('ok'); await u.ui.flush(); t.has('訂單編號 5。'); u.has(MADE); u.hasNot('還在處理'); assert.equal(record(t), null); assert.equal(t.p.orders.length, 1);
  // the answer of the second comes last: it is told the same, and nothing of the attempt comes back
  const v = await open(), w = await tab(v); await v.send('hold'); const first = v.p.release; await w.send('hold'); first('ok'); await v.ui.flush(); await w.ui.flush();
  w.has('送出中'); await w.release(() => errBody(409, 'idempotency_key_in_progress')); w.has(MADE); assert.equal(record(w), null); assert.equal(w.C.checkout.attempt().maybe, false);
  // or it gets the same order
  const x = await open(), y = await tab(x); await x.send('hold'); const go = x.p.release; await y.send('hold'); go('ok'); await x.ui.flush(); await y.release('ok'); y.has('訂單編號 5。'); assert.equal(x.p.orders.length, 1);
});

test('a tab with a key of its own asks again before it sends: an order that another tab has open by then goes first', async () => {
  const t = await open(), u = await tab(t); await u.send(() => errBody(422, 'checkout_unavailable'));   // settled, and the screen keeps its key
  await t.again(); await t.send('lost'); assert.notEqual(t.keys()[0], u.keys()[0]);
  await u.send(); assert.equal(u.keys()[1], t.keys()[0]); u.has('訂單編號 5。'); assert.equal(t.p.orders.length, 1);
});

test('two tabs, other content: refused, the way out works, and the first tab still knows its own attempt', async () => {
  const t = await open(), u = await tab(t); await t.send('lost'); u.type('name', '王大明'); await u.send(); u.has(WAY_OUT); assert.equal(t.p.orders.length, 1);
  await u.again(); await u.send(); u.has('訂單編號 6。');
  await t.ui.flush(); t.has('購物袋是空的'); t.has(LOOK); t.refill(); await t.again(); t.has(OPEN); t.fill(); await t.send(); t.has('訂單編號 5。'); assert.equal(t.p.orders.length, 2);
});

test('a refusal of one tab does not close what another one has on its way', async () => {
  const t = await open(), u = await tab(t); await t.send('hold'); const first = t.p.release; await u.send('hold');
  first(() => errBody(404, 'x')); await t.ui.flush(); assert.ok(record(t), 'the other request may still make it'); t.has(OPEN);
  await u.release('lost'); u.has(OPEN); await t.send(); t.has('訂單編號 5。'); assert.equal(t.p.orders.length, 1);
});

test('a tab touches only the record of its own key', async () => {
  const t = await open(), other = { key: 'other-attempt-1', at: Date.now(), maybe: true };
  await t.send('hold'); const k = recordKey(t); t.store.set(k, JSON.stringify(other)); await t.release('ok'); assert.deepEqual(record(t), other);
  const u = await open(); await u.send('hold'); u.store.set(recordKey(u), JSON.stringify(other)); await u.release('lost'); assert.deepEqual(record(u), other); u.has(OPEN);
  await u.again(); await u.send(); assert.equal(u.p.orders.length, 1, 'its own attempt lives on in memory');
});

test('elsewhere on the site: the note about the open order goes when another tab has it', async () => {
  const t = await open(), u = await tab(t); await t.send('hold'); await t.go('#/shop'); await t.release('lost'); t.has('請回到結帳');
  await u.again(); await u.send(); await t.ui.flush(); t.hasNot('還不確定'); assert.doesNotMatch(t.ui.html(), /page-note/);
});

/* ---------- whose it is ---------- */

test('sign-out, here or in another tab: the record goes, and what is still on its way does not bring it back', async () => {
  for (const where of ['here', 'there']) for (const how of ['lost', 'hold']) {
    const t = await open({ enter: false }); await login(t); const u = await tab(t, { enter: false }); await u.ui.flush();
    if (!u.C.member.status().signedIn) await login(u);
    await t.go('#/checkout'); t.fill(); await t.send(how); assert.ok(record(t));
    await (where === 'here' ? t : u).C.member.logout(); await t.ui.flush(); await u.ui.flush(); assert.equal(record(t), null, `${where} ${how}`);
    if (how === 'hold') await t.release('lost');
    assert.equal(record(t), null, `${where} ${how}: late answer`); await t.again(); t.hasNot('還不確定'); await u.go('#/checkout'); u.hasNot('還不確定');
    t.type('email', 'g@example.com'); t.type('name', '王小明'); t.type('phone', '0912345678'); t.type('addr', '台北市中正區測試路 1 號'); await t.send(); assert.equal(keysOf(t).size, 2);
  }
});

test('another member takes over: the record goes. A guest who signs in keeps it, also over a reload', async () => {
  const mail = { now: 'amy@example.com' };
  const t = await open({ enter: false, setup: (fx) => fx.handle(/^\/me$/, () => json(200, { id: 7, email: mail.now })) }); await login(t); await t.go('#/checkout'); t.fill(); await t.send('lost');
  mail.now = 'bob@example.com'; await login(t, 'bob@example.com'); assert.equal(record(t), null);
  const u = await open(); u.type('email', 'amy@example.com'); await u.send('lost'); const v = await reload(u, { enter: false }); await login(v); assert.ok(record(v));
  await v.go('#/checkout'); v.has(OPEN); v.fill(); await v.send(); v.has('訂單編號 5。'); assert.equal(v.p.orders.length, 1);
});

/* ---------- storage that does not work ---------- */

test('storage blocked or full: as before, in the memory of the page, and never an exception', async () => {
  for (const fail of ['all', 'write']) {
    const t = await open(); t.store.fail = fail; await t.send('lost'); t.has(OPEN); assert.equal(record(t), null); await t.again(); t.has(OPEN); await t.send(); t.has('訂單編號 5。'); assert.equal(t.p.orders.length, 1);
    const u = await open(); u.store.fail = fail; await u.send('lost'); u.type('name', '王大明'); await u.send(); u.has(WAY_OUT); await u.again(); await u.send(); u.has('訂單編號 6。');
    assert.deepEqual([...t.logs, ...u.logs].filter((l) => /^error/.test(l)), []);
  }
});

test('broken, old or foreign data in the storage counts as nothing, and does not stop the next attempt from being kept', async () => {
  const probe = await open(); await probe.send('lost'); const name = recordKey(probe), good = { key: 'good-key-1234', at: Date.now(), maybe: true };
  for (const raw of ['', '{', 'null', '[]', '7', '"x"', '{}', JSON.stringify({ ...good, key: 5 }), JSON.stringify({ ...good, key: 'x' }), JSON.stringify({ ...good, key: 'x'.repeat(5000) }), JSON.stringify({ ...good, at: 'now' }), JSON.stringify({ ...good, at: null }),
    JSON.stringify({ ...good, at: Date.now() - 24 * HOUR }), JSON.stringify({ ...good, at: Date.now() + HOUR }), JSON.stringify({ ...good, made: true })]) {
    const t = await open({ storage: { [name]: raw } }); t.hasNot('還不確定', raw); await t.send('lost'); assert.notEqual(t.keys()[0], good.key, raw); assert.equal(record(t).key, t.keys()[0], raw);
  }
  const t = await open({ storage: { [name]: JSON.stringify(good) } }); t.has(OPEN); await t.send(); assert.equal(t.keys()[0], good.key, 'the control: a sound record is used');
  const other = await open({ storage: { [name]: JSON.stringify(good) }, config: { publishableKey: 'pk_othershop123' } }); other.hasNot('還不確定');
});

/* ---------- the surface ---------- */

const core = (storage, answers) => {
  const fx = memberRoutes(platform()), s = sandbox({ fx, storage });
  fx.handle(/^\/guest\/checkout$/, () => (answers.shift() || offline)());
  s.C.cart.add(PRODUCT, SKU, '', 1, '', null);
  s.place = (key) => s.C.checkout.placeOrder({ key, form: { email: 'g@example.com', name: 'a', phone: '1', addr: 'b', date: '' }, shipId: 1 });
  s.sent = () => fx.log.filter((l) => l.path === '/guest/checkout').map((l) => l.headers['Idempotency-Key']);
  return s;
};

test('a design that knows nothing of it (newKey, placeOrder) works as before: its own keys are sent, its results only gain fields', async () => {
  const made = () => json(201, { order: order(), order_access_token: 'tok' });
  const s = core({}, [offline, offline, () => errBody(422, 'idempotency_key_reused'), made]);
  const r = await s.place('attempt-one'); assert.deepEqual(plain(r), { kind: 'error', status: 0, code: '', details: [], message: '', unknown: true, open: true, madeElsewhere: false });
  await s.place('attempt-two'); await s.place('attempt-two'); const ok = await s.place('attempt-three');
  assert.deepEqual(plain(ok), { kind: 'created', order: { id: 5, subtotal: 1000, shipFee: 100, total: 1100 }, token: 'tok' });
  assert.deepEqual(s.sent(), ['attempt-one', 'attempt-two', 'attempt-two', 'attempt-three']); assert.notEqual(s.C.checkout.newKey(), s.C.checkout.newKey());
});

test('placeOrder says what is known: open and unknown', async () => {
  for (const [how, open_, unknown] of [[offline, true, true], [() => errBody(500, 'x'), true, true], [() => errBody(408, 'x'), true, true], [() => json(200, null), true, true], [() => errBody(409, 'idempotency_key_in_progress'), true, false],
    [() => errBody(422, 'x'), false, false], [() => errBody(409, 'conflict'), false, false], [() => errBody(404, 'x'), false, false], [() => errBody(429, 'x'), false, false], [() => errBody(503, 'site_disabled'), false, false]]) {
    const s = core({}, [how]), r = await s.place('attempt-one'); assert.deepEqual([r.open, r.unknown], [open_, unknown], r.status + r.code); assert.equal(s.C.checkout.attempt().maybe, open_);
  }
  const s = core({}, []); let n = 0; const stop = s.C.checkout.onMadeElsewhere(() => n++); stop(); s.C.checkout.onMadeElsewhere(null)(); assert.equal(n, 0);
});

test('startPayment says why it was refused, in the shape of cancelOrder', async () => {
  const s = core({}, []); let how = () => conflict('order_cancelled'); s.fx.handle(/^\/guest\/order\/payments$/, () => how());
  assert.deepEqual(plain(await s.C.checkout.startPayment('tok')), { kind: 'failed', status: 409, code: 'conflict', reason: 'order_cancelled' });
  how = () => errBody(422, 'payment_environment_unavailable', { details: [{ pointer: '/provider', message: 'x' }] }); assert.deepEqual(plain(await s.C.checkout.startPayment('tok')), { kind: 'failed', status: 422, code: 'payment_environment_unavailable', reason: '' });
  how = offline; assert.deepEqual(plain(await s.C.checkout.startPayment('tok')), { kind: 'failed', status: 0, code: '', reason: '' });
  how = () => json(201, { redirect_url: 'https://pay.example.test/x' }); assert.deepEqual(plain(await s.C.checkout.startPayment('tok')), { kind: 'url', url: 'https://pay.example.test/x' });
});
