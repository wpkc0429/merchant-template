// The open checkout attempt outlives the page: reload, closed tab, a second tab. The core keeps { key, at, maybe } in localStorage
// (checkout.js); two shops that share `storage` are two tabs of one browser, a closed one is a page that is gone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { json, errBody, conflict, sandbox, platform, memberRoutes } from './booking-helpers.mjs';
import { plain, PRODUCT, SKU, order } from './shop-helpers.mjs';
import { open, OPEN, offline } from './checkout-helpers.mjs';

const HOUR = 3600e3, MADE = '你在另一個分頁送出的訂單已經成立。', WAY_OUT = '請先回到商品頁，再進入結帳重新送出。';
const KEY = /^shopcommerce:checkoutTry:/;
const recordKey = (t) => [...t.store.keys()].find((k) => KEY.test(k));
const stored = (t) => { const k = recordKey(t); return k ? JSON.parse(t.store.get(k)) : null; };
const record = (t) => { const r = stored(t); return r && r.at ? r : null; };   // at: 0 = a key that was not sent yet
const tab = (t, o = {}) => open({ p: t.p, storage: t.store, cart: false, ...o });   // the bag comes out of the storage
const reload = (t, o) => { t.close(); return tab(t, o); };
const keysOf = (...tabs) => new Set(tabs.flatMap((t) => t.keys()));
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

test('the record is there before the request leaves, and holds a key, a time and a flag: nothing of the person or the bag', async () => {
  let at; const t = await open(); t.type('name', '王大同');
  await t.send(() => { at = record(t); return offline(); });
  assert.ok(at, 'written before the request'); assert.equal(at.maybe, false); assert.equal(at.key, t.keys()[0]);
  for (const r of [at, record(t)]) { assert.deepEqual(Object.keys(r).sort(), ['at', 'key', 'maybe']); assert.equal(typeof r.at, 'number'); }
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
  const older = (t, ms) => { const r = record(t); t.store.set(recordKey(t), JSON.stringify({ ...r, at: r.at - ms })); };
  for (const [ms, same] of [[22 * HOUR, true], [23.1 * HOUR, false]]) {
    const t = await open(); await t.send('gone'); older(t, ms); const u = await reload(t);
    if (same) u.has(OPEN); else u.hasNot('還不確定'); await u.send('gone'); assert.equal(keysOf(t, u).size, same ? 1 : 2, String(ms));
    if (same) { assert.ok(Date.now() - record(u).at >= ms, 'sending again does not make it younger'); older(u, 1.1 * HOUR); const v = await reload(u); v.hasNot('還不確定'); }
  }
  const busy = () => errBody(409, 'idempotency_key_in_progress'), t = await open(); await t.send('gone');
  const u = await reload(t); await u.send(busy); u.has('請稍等一下再按一次'); older(u, 6 * 60e3);
  const v = await reload(u); await v.send(busy); v.has('一直沒有結果'); assert.equal(record(v), null); await v.again(); await v.send(); v.has('訂單成立了');
});

/* ---------- two tabs ---------- */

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
  await t.ui.flush(); t.hasNot('還不確定'); t.has(MADE + '在這裡送出，會是另一筆新訂單。'); assert.equal(t.C.checkout.attempt().maybe, false);
  await t.send(); assert.notEqual(t.keys().at(-1), u.keys()[0], 'a settled key is not used again');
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
  await t.ui.flush(); t.has(OPEN); await t.send(); t.has('訂單編號 5。'); assert.equal(t.p.orders.length, 2);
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
