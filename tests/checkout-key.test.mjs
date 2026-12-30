// Sending an order whose outcome nobody knows, leaving the checkout and coming back: the attempt keeps its Idempotency-Key until there is a
// clear answer, so the platform gives the first order back instead of making a second one. The fake platform below keeps keys the way the
// real one does: a key belongs to one body, a refusal frees it, an order keeps it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shop, json, errBody, order } from './shop-helpers.mjs';

const OPEN = '還不確定剛才的訂單有沒有成立。內容不變再送出一次，不會變成兩筆訂單。';
const BACK = '還不確定剛才的訂單有沒有成立。請回到結帳，內容不變再送出一次，不會變成兩筆訂單。';
const LOOK = '還不確定剛才的訂單有沒有成立。請先查看 email 信箱或會員中心的訂單，確定沒有成立再重新下單。';
const offline = () => Promise.reject(new Error('offline'));

/** p.next: how the coming requests end, one each: 'ok' | 'lost' (made, the answer is lost) | 'gone' (never arrived) | a function | 'hold' (p.release(how)). */
async function open(o = {}) {
  const p = { orders: [], keys: new Map(), next: [] };
  const take = (key, body, how) => {
    if (typeof how === 'function') return how();
    if (how === 'gone') return offline();
    const text = JSON.stringify(body), row = p.keys.get(key);
    if (row && row.text !== text) return errBody(422, 'idempotency_key_reused');
    let id = row && row.id;
    if (!id) { id = 5 + p.orders.length; p.orders.push({ id, body }); p.keys.set(key, { text, id }); }
    return how === 'lost' ? offline() : json(201, { order: order({ id }), order_access_token: 'tok-' + id });
  };
  const t = await shop({ hash: '#/', ...o, setup: (fx) => {
    fx.handle(/^\/guest\/checkout$/, ({ body, init }) => {
      const key = init.headers['Idempotency-Key'], how = p.next.shift() || 'ok';
      return how === 'hold' ? new Promise((r) => { p.release = (x) => r(take(key, body, x)); }) : take(key, body, how);
    });
    fx.handle(/^\/auth\/logout$/, () => json(204, null)); if (o.setup) o.setup(fx);
  } });
  t.p = p;
  t.keys = () => t.calls('POST', /^\/guest\/checkout$/).map((c) => c.headers['Idempotency-Key']);
  t.send = async (...next) => { p.next.push(...next); t.ui.submit('placeOrder'); await t.ui.flush(); };
  t.release = async (how) => { p.release(how); await t.ui.flush(); };
  t.again = async (by = '#/shop') => { await t.go(by); await t.go('#/checkout'); };
  t.has = (x, why) => assert.ok(t.ui.text().includes(x), `${why || ''} ${x} in ${t.ui.text()}`);
  t.hasNot = (x, why) => assert.ok(!t.ui.text().includes(x), `${why || ''} ${x}`);
  await t.go('#/checkout'); t.fill();
  return t;
}
const both = (name, fn) => { for (const signedIn of [false, true]) test(`${signedIn ? 'member' : 'guest'}: ${name}`, () => fn({ signedIn })); };

both('no clear answer, away and back, sent again: the first order, never a second', async (who) => {
  for (const how of ['lost', () => errBody(500, 'x'), () => errBody(503, 'x'), () => errBody(408, 'x'), () => json(200, null), () => errBody(409, 'idempotency_key_in_progress')]) {
    const t = await open(who); await t.send(how);
    await t.again(); t.has(OPEN);
    await t.again('#/story'); await t.send();
    assert.equal(new Set(t.keys()).size, 1); assert.equal(t.p.orders.length, 1);
    t.has('訂單成立了'); t.has('訂單編號 5。'); t.hasNot('還不確定');
    assert.equal(t.C.cart.count(), 0);
  }
});

both('after a clear answer the next order has a key of its own', async (who) => {
  const t = await open(who); await t.send('lost'); await t.again(); await t.send(); t.has('訂單編號 5。');
  await t.go('#/'); t.C.cart.add({ id: 1, slug: 'rose', title: '玫瑰', images: [] }, { id: 11, options: { size: 'M' }, price_amount: 1000, stock_qty: 9, is_active: true }, '', 1, '', null);
  await t.go('#/checkout'); t.hasNot('還不確定'); await t.send(); t.has('訂單編號 6。');
  assert.notEqual(t.keys()[2], t.keys()[1]); assert.equal(t.p.orders.length, 2);
  for (const no of [() => errBody(422, 'checkout_unavailable'), () => errBody(422, 'validation_failed', { details: [{ pointer: '/email', message: 'x' }] }), () => errBody(429, 'rate_limited'), () => errBody(404, 'unknown_publishable_key'), () => errBody(409, 'conflict')]) {
    const u = await open(who); await u.send(no); await u.again(); u.hasNot('還不確定'); await u.send(); assert.notEqual(u.keys()[1], u.keys()[0]);
  }
});

both('refused before the key was looked at (429, 404) after a try without an answer: that one is still open; 422 closes it', async (who) => {
  for (const no of [() => errBody(429, 'rate_limited'), () => errBody(404, 'x')]) {
    const t = await open(who); await t.send('lost'); await t.send(no); await t.again(); t.has(OPEN); await t.send();
    assert.equal(new Set(t.keys()).size, 1); assert.equal(t.p.orders.length, 1);
  }
  const t = await open(who); await t.send('gone'); await t.send(() => errBody(422, 'checkout_unavailable')); await t.again(); t.hasNot('還不確定'); await t.send();
  assert.notEqual(t.keys()[2], t.keys()[1]);
});

both('other content: refused, and the way out of the message works at once', async (who) => {
  const t = await open(who); await t.send('lost'); await t.again(); t.type('name', '王大明'); await t.send();
  t.has('請先回到商品頁，再進入結帳重新送出。'); assert.equal(t.p.orders.length, 1);
  await t.send(); t.has('請先回到商品頁'); assert.equal(new Set(t.keys()).size, 1, 'no new key behind the visitor\'s back');
  await t.again(); t.hasNot('還不確定'); await t.send();
  assert.equal(t.p.orders.length, 2); assert.notEqual(t.keys().at(-1), t.keys()[0]); t.has('訂單成立了');
  // and when the last try on that screen got no answer either
  const u = await open(who); await u.send('lost'); u.type('name', '王大明'); await u.send(); await u.send('gone'); await u.again(); await u.send(); u.has('請先回到商品頁'); await u.again(); await u.send(); u.has('訂單成立了');
  // the answer comes after leaving
  const v = await open(who); await v.send('lost'); v.type('name', '王大明'); await v.send('hold'); await v.go('#/shop'); await v.release('ok'); v.has(LOOK);
  await v.go('#/checkout'); await v.send(); v.has('訂單成立了');
});

both('still on its way when leaving and coming back: the form waits for it, nothing is sent twice', async (who) => {
  const t = await open(who); await t.send('hold'); await t.again();
  t.has('送出中，請稍候'); assert.match(t.ui.html(), /data-k="name"[^>]*disabled/);
  t.ui.submit('placeOrder'); await t.ui.flush(); assert.equal(t.keys().length, 1);
  await t.release('ok'); t.has('訂單成立了'); t.has('訂單編號 5。'); assert.equal(t.p.orders.length, 1); assert.doesNotMatch(t.ui.html(), /page-note/);
  const u = await open(who); await u.send('hold'); await u.again(); await u.release('lost'); t.hasNot('送出中');
  assert.match(u.ui.text(), /重新送出/); await u.send(); u.has('訂單編號 5。'); assert.equal(u.p.orders.length, 1);
});

both('answered while away: told there with the way back, and gone from the page once it is taken', async (who) => {
  const t = await open(who); await t.send('hold'); await t.go('#/shop'); await t.release('lost');
  t.has(BACK); assert.match(t.ui.html(), /class="page-note"[\s\S]*href="#\/checkout"/);
  await t.go('#/checkout'); t.has(OPEN); assert.doesNotMatch(t.ui.html(), /class="page-note"/); await t.send(); assert.equal(t.p.orders.length, 1);
  const u = await open(who); await u.send('hold'); await u.go('#/shop'); await u.release('ok'); u.has('訂單已送出 · 單號 5。');
  await u.go('#/checkout'); u.hasNot('還不確定');
});

both('a key is given up before the platform forgets it; "still running" does not go on for ever', async (who) => {
  const at = (t, ms) => { const now = Date.now(); t.sb.Date.now = () => now + ms; };
  for (const [ms, same] of [[22 * 3600e3, true], [23.5 * 3600e3, false]]) {
    const t = await open(who), real = t.sb.Date.now;
    await t.send('gone'); at(t, ms); await t.again(); await t.send(); assert.equal(t.keys()[1] === t.keys()[0], same, String(ms)); t.sb.Date.now = real;
  }
  const busy = () => errBody(409, 'idempotency_key_in_progress'), t = await open(who), real = t.sb.Date.now;
  await t.send('gone'); await t.send(busy); t.has('還在處理，請稍等一下再按一次'); await t.again(); await t.send(busy); t.has('還在處理');
  at(t, 6 * 60e3); await t.send(busy); t.has('一直沒有結果'); await t.send(busy); t.has('一直沒有結果');
  await t.again(); t.hasNot('還不確定'); await t.send(); t.sb.Date.now = real;
  assert.notEqual(t.keys().at(-1), t.keys()[0]); t.has('訂單成立了');
});

/* ---- whose attempt it is ---- */

const login = async (t, email = 'amy@example.com') => { await t.C.member.login({ email, password: 'password1' }); await t.ui.flush(); };

test('member signs out with an open attempt: nothing of it is left for whoever is here now', async () => {
  for (const where of ['#/checkout', '#/shop', '#/legal/privacy']) {
    const t = await open({ signedIn: true }); await t.send('lost'); await t.go(where);
    await t.C.member.logout(); await t.ui.flush(); t.hasNot('還不確定', where);
    await t.go('#/checkout'); t.hasNot('還不確定', where); t.fill(); t.type('email', 'g@example.com'); await t.send();
    assert.notEqual(t.keys()[1], t.keys()[0], where); assert.equal(t.p.orders.length, 2); t.hasNot('訂單編號 5。');
  }
  const t = await open({ signedIn: true }); await t.send('hold'); await t.C.member.logout(); await t.ui.flush(); await t.again(); t.hasNot('送出中');
  await t.release('lost'); t.hasNot('還不確定'); t.fill(); t.type('email', 'g@example.com'); await t.send(); assert.notEqual(t.keys()[1], t.keys()[0]);
});

test('guest signs in with an open attempt and goes on with it: the same e-mail and content give the first order back', async () => {
  const amy = async (...next) => { const t = await open(); t.type('email', 'amy@example.com'); await t.send(...next); return t; };
  const one = (t, why) => { assert.equal(new Set(t.keys()).size, 1, why); assert.equal(t.keys().length, 2, why); assert.equal(t.p.orders.length, 1, why); t.has('訂單編號 5。', why); };
  const t = await amy('lost'); await t.go('#/login'); await login(t); t.hasNot(LOOK); await t.go('#/checkout'); t.has(OPEN); await t.send(); one(t, 'on the login page');
  const u = await amy('hold'); await u.go('#/login'); await login(u); await u.release('lost'); u.has(BACK); await u.go('#/checkout'); u.has(OPEN); await u.send(); one(u, 'answered after signing in');
  const v = await amy('lost'); await login(v); v.has(OPEN); await v.send(); one(v, 'signed in on the checkout itself');
  const w = await open(); await w.go('#/login'); await login(w); w.hasNot('還不確定', 'nothing was sent');
});

test('guest signs in with an open attempt, other e-mail or other bag: refused, and the way out works', async () => {
  const more = (t) => t.C.cart.add({ id: 1, slug: 'rose', title: '玫瑰', images: [] }, { id: 11, options: { size: 'M' }, price_amount: 1000, stock_qty: 9, is_active: true }, '', 1, '', null);
  for (const [mail, change] of [['g@example.com', () => {}], ['amy@example.com', more]]) {
    const t = await open(); t.type('email', mail); await t.send('lost'); await t.go('#/login'); await login(t); change(t);
    await t.go('#/checkout'); t.has(OPEN); await t.send();
    t.has('請先回到商品頁，再進入結帳重新送出。', mail); assert.equal(new Set(t.keys()).size, 1, mail); assert.equal(t.p.orders.length, 1, mail);
    await t.again(); t.hasNot('還不確定'); await t.send(); t.has('訂單編號 6。', mail); assert.notEqual(t.keys()[2], t.keys()[0], mail);
  }
});

both('what the checkout says at once: unknown is not "failed", and "not sent" only when the platform turned it away', async (who) => {
  const NOT = '訂單沒有送出，請稍後再試。', closed = () => errBody(503, 'site_disabled'), noSite = () => errBody(404, 'unknown_publishable_key');
  for (const how of ['lost', 'gone', () => errBody(500, 'x'), () => errBody(503, 'x'), () => errBody(408, 'x'), () => json(200, null)]) {
    const t = await open(who); await t.send(how); t.has(OPEN); t.hasNot('失敗'); t.hasNot('沒有送出');
  }
  for (const no of [closed, noSite]) {
    const t = await open(who); await t.send(no); t.has(NOT); t.hasNot('還不確定'); await t.again(); t.hasNot('還不確定'); await t.send(); assert.notEqual(t.keys()[1], t.keys()[0]);
    const u = await open(who); await u.send('lost'); await u.send(no); u.has(OPEN, 'the try before may have made it'); u.hasNot(NOT); await u.again(); await u.send(); assert.equal(u.p.orders.length, 1); assert.equal(new Set(u.keys()).size, 1);
    const v = await open(who); await v.send('hold'); await v.go('#/shop'); await v.release(no); v.has('剛才的訂單沒有送出。');
  }
});

test('nothing about the attempt is written to the browser storage', async () => {
  const t = await open(); await t.send('lost'); await t.again();
  assert.ok(![...t.session.values()].some((v) => String(v).includes(t.keys()[0])));
});
