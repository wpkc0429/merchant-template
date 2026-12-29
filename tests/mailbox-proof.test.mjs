// A platform that shows a member's data only after the mailbox was verified (403 email_not_verified on every member route but /me, the mailed
// link wants a session or the password as well, and a verification makes older access tokens stale). Core and screens together.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shop, json, errBody, order, plain } from './shop-helpers.mjs';
import { healthy, appt } from './booking-helpers.mjs';

const TOK = 'VERIFYTOKEN123', LINK = '#/verify-email/' + TOK, PW = 'password1';
const CLOSED = /^\/(points|orders|me\/|booking\/me)/;

// The rule as the platform has it: a token carries the number of verifications at the time it was issued.
function proof(o = {}) {
  const p = { proved: 0, used: false, n: 0, live: new Set(), locked: false, mail: 0, ...o };
  const issue = () => { const r = 'ref_' + ++p.n; p.live.add(r); return json(200, { access_token: `acc_${p.proved}_${p.n}`, refresh_token: r, token_type: 'Bearer', expires_in: 900 }); };
  const fresh = (auth) => new RegExp(`^Bearer acc_${p.proved}_`).test(auth || '');
  p.setup = (fx) => {
    const closed = (fn) => (c) => (!fresh(c.auth) ? errBody(401, 'unauthorized') : !p.proved ? errBody(403, 'email_not_verified') : fn(c));
    fx.handle(/^\/auth\/login$/, ({ body }) => (body.password === PW ? issue() : errBody(401, 'unauthorized')));
    fx.handle(/^\/auth\/register$/, () => issue());
    fx.handle(/^\/auth\/refresh$/, ({ body }) => (p.live.delete(body.refresh_token) ? issue() : errBody(401, 'unauthorized')));
    fx.handle(/^\/me$/, ({ auth }) => (!fresh(auth) ? errBody(401, 'unauthorized') : json(200, p.proved ? { id: 7, email: 'amy@example.com', email_verified: true } : { id: 0, email: 'amy@example.com', email_verified: false })));
    fx.handle(/^\/points/, closed(({ m, u }) => (u.pathname.endsWith('transactions') ? json(200, { transactions: [], page: 1, page_size: 10, total: 0 }) : json(200, { points: 34, level: null }))));
    fx.handle(/^\/orders(\?|$)/, closed(() => json(200, { orders: [order()], page: 1, page_size: 10, total: 1 })));
    fx.handle(/^\/orders\/5$/, closed(() => json(200, order()))); fx.handle(/^\/orders\/5\/shipments/, closed(() => json(200, { shipments: [] })));
    fx.handle(/^\/me\/addresses/, closed(() => json(200, { addresses: [{ id: 1, label: '家裡', recipient_name: '王小明', phone: '0912345678', line1: '台北市測試路 1 號', is_default: true }] })));
    fx.handle(/^\/auth\/email-verification\/resend$/, () => json(202, { status: 'received' }));
    fx.handle(/^\/auth\/email-verification\/confirm$/, ({ body, auth }) => {
      if (body.token !== TOK || (p.used && !p.stranger)) return errBody(401, 'invalid_token');
      if (!(fresh(auth) && !p.stranger) && (body.password !== PW || p.locked)) return errBody(403, 'password_confirmation_required');
      p.used = true; if (!p.stranger) p.proved++; return json(204, null);
    });
    if (o.more) o.more(fx, closed);
  };
  return p;
}
const open = async (p, o = {}) => { const t = await shop({ setup: p.setup, ...o }); t.closed = () => t.fx.log.filter((l) => CLOSED.test(l.path)); return t; };
const confirms = (t) => t.calls('POST', /email-verification\/confirm$/);
const press = async (t, act = 'verifyNow') => { t.ui.click(act); await t.ui.flush(); };
const password = async (t, pw) => { t.ui.input('input:auth:password', pw); t.ui.submit('verifyPassword'); await t.ui.flush(); };

test('member pages: one screen that says what to do, on every account address; after the first refusal no closed route is asked again', async () => {
  const p = proof(), t = await open(p, { signedIn: true });
  await t.go('#/account');
  assert.match(t.ui.text(), /請先驗證 email/); assert.match(t.ui.text(), /amy@example\.com/); assert.match(t.ui.html(), /data-submit="resendVerify"/); assert.match(t.ui.html(), /data-act="doLogout"/);
  assert.doesNotMatch(t.ui.text(), /讀取失敗|伺服器發生錯誤|載入中|尚未升級| 點 /);
  const n = t.closed().length;
  for (const h of ['#/account/orders', '#/account/orders/5', '#/account/points', '#/account/addresses', '#/account/bookings', '#/account']) {
    await t.go(h); assert.match(t.ui.text(), /請先驗證 email/, h); assert.doesNotMatch(t.ui.text(), /讀取失敗|伺服器發生錯誤|載入中|收件地址/, h);
  }
  assert.equal(t.closed().length, n);
  t.ui.submit('resendVerify'); await t.ui.flush();
  assert.deepEqual(plain(t.calls('POST', /resend$/).map((c) => c.body)), [{ email: 'amy@example.com' }]);
  assert.match(t.ui.text(), /請用已經收到的最後一封/);
  t.ui.click('doLogout'); await t.ui.flush(); await t.go('#/account');
  assert.doesNotMatch(t.ui.text(), /請先驗證/); assert.match(t.ui.text(), /訪客/);
});

test('core: status, reasons, and what is sent', async () => {
  const p = proof(), t = await open(p, { signedIn: true, cart: false }), M = t.C.member;
  assert.deepEqual(plain(M.status()), { signedIn: true, email: 'amy@example.com' }, 'not known yet');
  assert.deepEqual(plain(await M.listOrders()), { ok: false, reason: 'email_not_verified', error: '' });
  assert.deepEqual(plain(M.status()), { signedIn: true, email: 'amy@example.com', needsVerification: true });
  const n = t.closed().length;
  for (const r of [await M.loadOrder(5), await M.loadPointHistory(), await M.loadOrderShipments(5), await M.listAddresses(), await M.saveAddress({ name: 'a', phone: '1', line1: 'b' }), await M.deleteAddress(1), await M.loadProfile(), await t.C.booking.listMine()]) assert.equal(r.reason, 'email_not_verified');
  assert.deepEqual(plain(await M.saveAddress({ name: 'a', phone: '1', line1: 'b' })), { ok: false, reason: 'email_not_verified' }, 'never "maybe sent"');
  assert.equal(t.closed().length, n);
  p.proved = 1;   // on another device: the old access token is stale now
  const r = await M.loadProfile();
  assert.equal(r.ok, true); assert.equal(r.profile.points, 34); assert.equal('needsVerification' in M.status(), false);
  const q = proof(), u = await open(q, { signedIn: true, cart: false }); await u.C.member.listOrders(); await u.C.member.logout();
  assert.equal((await u.C.member.listOrders()).reason, 'auth', 'signed out: not "verify first" any more');
});

test('an answer from before the verification, or from before another sign-in, locks nothing again', async () => {
  const p = proof(), t = await open(p, { signedIn: true, cart: false }), M = t.C.member;
  let late; t.fx.handle(/^\/orders\?/, () => new Promise((r) => { late = () => r(errBody(403, 'email_not_verified')); }));
  const list = M.listOrders(); await t.ui.flush();
  await M.logout(); await M.login({ email: 'amy@example.com', password: PW });
  late(); await list;
  assert.equal('needsVerification' in M.status(), false);
});

test('the link in the browser that is signed in: no password; stale tokens are replaced; on to the page the customer was on', async () => {
  const p = proof(), t = await open(p, { signedIn: true });
  await t.go('#/account/orders'); assert.match(t.ui.text(), /請先驗證 email/);
  await t.go(LINK); await press(t);
  assert.match(t.ui.text(), /你的 email 已經驗證完成。/); assert.doesNotMatch(t.ui.html(), /type="password"/);
  assert.equal(confirms(t).length, 1); assert.match(confirms(t)[0].auth, /^Bearer acc_0_/); assert.deepEqual(plain(confirms(t)[0].body), { token: TOK });
  assert.match(t.ui.html(), /href="#\/account\/orders">繼續/);
  assert.equal('needsVerification' in t.C.member.status(), false, 'open at once'); const n = t.closed().length;
  assert.equal((await t.C.member.listOrders()).ok, true); assert.equal(t.closed().length, n + 1, 'with a fresh token, not refused first');
  await t.go('#/account/orders');
  assert.match(t.ui.text(), /#5/); assert.doesNotMatch(t.ui.text(), /請先驗證/); assert.equal(t.C.member.status().signedIn, true); assert.equal(t.C.cart.count(), 1);
});

test('core: confirming with the session opens the member routes at once', async () => {
  const p = proof(), t = await open(p, { signedIn: true, cart: false, early: LINK }), M = t.C.member; await M.listOrders();
  assert.equal(M.status().needsVerification, true);
  assert.deepEqual(plain(await M.confirmEmail()), { ok: true }); assert.equal('needsVerification' in M.status(), false);
  const n = t.closed().length; assert.equal((await M.listOrders()).ok, true); assert.equal(t.closed().length, n + 1, 'asked with a fresh token, not refused first');
});

test('signed in with a token from before the rule (or before the last verification): one fresh token, no password question', async () => {
  const p = proof({ proved: 1 }), t = await open(p, { signedIn: true, cart: false });
  p.proved = 2; await t.go(LINK); await press(t);
  assert.match(t.ui.text(), /驗證完成/); assert.equal(confirms(t).length, 2); assert.doesNotMatch(t.ui.html(), /type="password"/);
});

test('nobody signed in: the password is asked for; wrong, missing and refused look the same, the link stays usable; then sign in', async () => {
  for (const [first, unlock] of [['not-this-one', () => {}], [PW, (p) => { p.locked = false; }]]) {
    const p = proof({ locked: first === PW }), t = await open(p, { early: LINK });
    await t.ui.flush(); await press(t);
    assert.match(t.ui.text(), /請輸入這個 email 的帳號密碼/); assert.doesNotMatch(t.ui.text(), /不正確|已失效/); assert.match(t.ui.html(), /href="#\/forgot-password">忘記密碼/);
    t.ui.submit('verifyPassword'); await t.ui.flush();
    assert.match(t.ui.text(), /請輸入密碼/); assert.equal(confirms(t).length, 1, 'an empty field sends nothing');
    await password(t, first);
    assert.match(t.ui.text(), /還沒有完成驗證。密碼可能不正確，或需要過一段時間再試。這個連結還可以繼續使用。/); assert.doesNotMatch(t.ui.text(), /鎖/);
    assert.doesNotMatch(t.ui.html(), new RegExp(first), 'the typed password is not kept');
    unlock(p); await password(t, PW);
    assert.match(t.ui.text(), /驗證完成/); assert.match(t.ui.html(), /href="#\/login">登入/);
    assert.deepEqual(plain(confirms(t).at(-1).body), { token: TOK, password: PW });
    const seen = JSON.stringify([t.writes, t.logs, t.replaced, t.location.hash, t.fx.log.map((l) => l.path)]);
    for (const x of [TOK, PW, 'not-this-one']) assert.ok(!seen.includes(x), x);
  }
});

test('signed in to another account: the password of the linked one is asked for; 忘記密碼 opens although somebody is signed in', async () => {
  const p = proof({ stranger: true, proved: 1 }), t = await open(p, { signedIn: true, cart: false });
  await t.go(LINK); await press(t);
  assert.match(t.ui.text(), /你目前登入的是 amy@example\.com。請輸入收到這封驗證信的 email 的帳號密碼。/); assert.equal(confirms(t).length, 2);
  assert.match(t.ui.html(), /type="password"[^>]*autocomplete="off"/, 'not filled with, or saved over, the password of the account that is signed in');
  await t.go('#/forgot-password'); assert.equal(t.location.hash, '#/forgot-password'); assert.match(t.ui.text(), /寄送重設連結/);
  await t.go('#/'); await t.go('#/forgot-password'); assert.equal(t.location.hash, '#/account', 'as before from anywhere else');
});

test('no connection or too many tries while sending the password: said so, asked again on the same page', async () => {
  for (const [bad, want] of [[() => Promise.reject(new Error('x')), /網路連線失敗/], [() => errBody(429, 'rate_limited'), /嘗試次數過多/]]) {
    let broken = false; const p = proof({ more: (fx) => { const real = fx.fetch; fx.fetch = (u, i) => (broken && /confirm$/.test(u) ? Promise.resolve().then(bad) : real(u, i)); } });
    const t = await open(p, { early: LINK, cart: false }); await t.ui.flush(); await press(t);
    broken = true; await password(t, PW); assert.match(t.ui.text(), want); assert.match(t.ui.html(), /type="password"/);
    broken = false; await password(t, PW); assert.match(t.ui.text(), /驗證完成/);
  }
});

test('verified on another device: 我已經驗證了 opens the page; before that it says "not yet"; coming back to the tab looks by itself', async () => {
  const p = proof(), t = await open(p, { signedIn: true });
  await t.go('#/account/orders'); await press(t, 'mailboxCheck');
  assert.match(t.ui.text(), /目前還沒有完成驗證/);
  p.proved = 1; await press(t, 'mailboxCheck');
  assert.match(t.ui.text(), /我的訂單.*#5/); assert.equal(t.C.cart.count(), 1);
  const q = proof(), u = await open(q, { signedIn: true, on: true }); await u.go('#/account/points');
  assert.match(u.ui.text(), /請先驗證/); const n = u.closed().length;
  u.visible(); await u.ui.flush(); assert.match(u.ui.text(), /請先驗證/); assert.equal(u.closed().length, n, 'only /me is asked');
  q.proved = 1; u.visible(); await u.ui.flush(); assert.match(u.ui.text(), /點數明細/); assert.match(u.ui.text(), /34 點/);
});

test('checkout as a member who is not verified: a hint, the order goes through, the bag is kept on the way to verify and back', async () => {
  const more = (fx) => { fx.handle(/^\/guest\/checkout$/, () => json(201, { order: order(), order_access_token: 'tok-5' })); fx.handle(/^\/guest\/order\/payments$/, () => json(201, { redirect_url: 'https://pay.example.test/x' })); };
  const p = proof({ more }), t = await open(p, { signedIn: true });
  await t.go('#/checkout'); assert.match(t.ui.text(), /可以先完成結帳/);
  t.type('name', '陳大文');
  t.ui.click('mailboxLeave', '#/checkout'); await t.go('#/account'); assert.match(t.ui.text(), /請先驗證 email/); assert.equal(t.C.cart.count(), 1);
  p.proved = 1; await press(t, 'mailboxCheck');
  assert.equal(t.location.hash, '#/checkout'); assert.match(t.ui.html(), /value="陳大文"/); assert.match(t.ui.html(), /id="f-saved"/); assert.doesNotMatch(t.ui.text(), /還沒有驗證/);
  const q = proof({ more }), u = await open(q, { signedIn: true });
  await u.go('#/checkout'); u.fill(); u.ui.submit('placeOrder'); await u.ui.flush();
  assert.equal(u.location.href, 'https://pay.example.test/x'); assert.equal(u.calls('POST', /^\/guest\/checkout$/)[0].body.email, 'amy@example.com');
});

test('the order link of a guest works while the member is not verified, and for a guest nothing asks to verify', async () => {
  const more = (fx) => fx.handle(/^\/guest\/order$/, ({ auth }) => (auth === 'Bearer tok-5' ? json(200, order()) : errBody(401, 'x')));
  const t = await open(proof({ more }), { signedIn: true }); await t.go('#/account');
  t.session.set('shopcommerce:orderAccessToken', 'tok-5'); await t.go('#/order-status'); assert.match(t.ui.text(), /訂單 #5/); assert.doesNotMatch(t.ui.text(), /請先驗證/);
  const g = await open(proof({ more })); g.session.set('shopcommerce:orderAccessToken', 'tok-5');
  for (const h of ['#/order-status', '#/checkout', '#/account']) { await g.go(h); assert.doesNotMatch(g.ui.text(), /驗證/, h); }
  assert.equal(g.closed().length, 0);
});

test('booking as a member who is not verified: refused in plain words, what was chosen and typed stays, and on to the end after verifying', async () => {
  const day = new Date(Date.now() + 2 * 864e5).toISOString().slice(0, 10), at = day + 'T02:00:00Z', slot = { staff_id: 2, starts_at: at, ends_at: day + 'T03:00:00Z' };
  const p = proof({ more: (fx, closed) => { healthy(fx); fx.handle(/^\/booking\/availability/, () => json(200, { slots: [slot], truncated: false, next_after: null }));
    fx.handle(/^\/booking\/appointments$/, closed(() => json(201, { ...appt({ status: 'confirmed' }), manage_token: 'ManageTokenManageTokenManageToken' }))); } });
  const t = await open(p, { signedIn: true, cart: false }), u = t.ui, posts = () => t.calls('POST', /appointments$/).length;
  await t.go('#/booking'); assert.doesNotMatch(u.text(), /驗證/);
  u.input('input:bk:svc', '1', { type: 'radio' }); u.submit('bkNext'); await u.flush();
  u.input('input:bk:staff', '0', { type: 'radio' }); u.submit('bkNext'); await u.flush();
  u.click('pkDay', 'w|' + day); u.click('pkSlot', 'w|' + at); u.submit('bkNext'); await u.flush();
  u.input('input:bk:name', '王小明'); u.input('input:bk:email', 'amy@example.com'); u.submit('bkNext'); await u.flush();
  const book = async () => { u.input('input:bk:agree', '', { type: 'checkbox', checked: true }); u.submit('bkNext'); await u.flush(); };
  await book();
  assert.equal(posts(), 1); assert.match(u.text(), /用會員身分預約，要先驗證 email。已經選好和填好的內容會留著。/); assert.doesNotMatch(u.text(), /不被允許|不確定|沒有收到/);
  await book(); assert.equal(posts(), 1, 'known by now: not sent');
  u.click('mailboxLeave', '#/booking'); await t.go('#/account'); assert.match(u.text(), /請先驗證 email/);
  p.proved = 1; await press(t, 'mailboxCheck');
  assert.equal(t.location.hash, '#/booking'); assert.match(u.text(), /王小明/); assert.doesNotMatch(u.text(), /要先驗證/);
  await book(); assert.equal(posts(), 2); assert.match(u.text(), /憑證/);
});

test('another member signs in, or the member signs out: the state of the first one is gone', async () => {
  const p = proof(), t = await open(p, { signedIn: true, cart: false });
  await t.go('#/account'); assert.match(t.ui.text(), /請先驗證/);
  p.proved = 1; await t.C.member.login({ email: 'amy@example.com', password: PW }); await t.ui.flush();
  assert.doesNotMatch(t.ui.text(), /請先驗證/); assert.match(t.ui.text(), /34 點/);
});

test('forgot password: says which mail to use when no new one comes, and never claims one was sent', async () => {
  const t = await shop({ cart: false, setup: (fx) => fx.handle(/^\/auth\/password-reset\/request$/, () => json(202, { status: 'received' })) });
  await t.go('#/forgot-password'); t.ui.input('input:reset:email', 'g@example.com'); t.ui.submit('doForgot'); await t.ui.flush();
  assert.match(t.ui.text(), /請用已經收到的最後一封/); assert.doesNotMatch(t.ui.text(), /已寄出/);
});

test('verification without the rule (the setting is off): email_verified false alone locks nothing', async () => {
  const t = await shop({ signedIn: true, cart: false, setup: (fx) => fx.handle(/^\/me$/, () => json(200, { id: 7, email: 'amy@example.com', email_verified: false })) });
  await t.go('#/account');
  assert.match(t.ui.text(), /你的 email 還沒有驗證/); assert.match(t.ui.text(), /0 點/); assert.doesNotMatch(t.ui.text(), /請先驗證/);
  assert.equal('needsVerification' in t.C.member.status(), false);
});

const later = (t, min = 16) => { const now = t.sb.Date.now; t.sb.Date.now = () => now() + min * 60 * 1000; };   // the access token has expired

test('signed in as A, not verified: the link of B with the password of B opens nothing for A, says so, and leaves the session alone', async () => {
  const p = proof({ stranger: true }), t = await open(p, { signedIn: true, cart: false });
  await t.go('#/account/orders'); await t.go(LINK); await press(t);
  const seen = []; t.C.member.onChange((s) => seen.push(!!s.needsVerification)); const n = t.closed().length;
  await password(t, PW);
  assert.match(t.ui.text(), /這個連結的 email 已經驗證完成。 你目前登入的是 amy@example\.com。/); assert.doesNotMatch(t.ui.text(), /你的 email 已經驗證完成/);
  assert.equal(confirms(t).at(-1).auth, undefined, 'the password is the proof, not the session');
  assert.ok(!seen.includes(false), 'never open for a moment'); assert.equal(t.C.member.status().needsVerification, true); assert.equal(t.closed().length, n);
  assert.doesNotMatch(t.ui.html(), /">繼續/); await t.go('#/account'); assert.match(t.ui.text(), /請先驗證 email/);
});

test('the own link confirmed with the password (the session was refused): /me says it is open', async () => {
  const p = proof(), t = await open(p, { signedIn: true, cart: false, early: LINK }), M = t.C.member; await M.listOrders();
  assert.deepEqual(plain(await M.confirmEmail({ password: PW })), { ok: true });
  assert.equal('needsVerification' in M.status(), false); assert.equal((await M.listOrders()).ok, true);
});

test('two tabs with one session: a session renewed by the other tab does not open anything, /me decides', async () => {
  const p = proof(), t = await open(p, { signedIn: true });
  await t.go('#/checkout'); t.ui.click('mailboxLeave', '#/checkout'); await t.go('#/account');
  const other = () => { for (const m of [t.session, t.store]) for (const k of [...m.keys()]) if (/member/.test(k)) m.set(k, 'ref_other'); p.live.clear(); p.live.add('ref_other'); };
  other(); later(t); t.visible(); await t.ui.flush();
  assert.equal(t.C.member.status().needsVerification, true); assert.equal(t.location.hash, '#/account'); assert.match(t.ui.text(), /請先驗證 email/);
  other(); later(t); p.proved = 1; t.visible(); await t.ui.flush();
  assert.equal('needsVerification' in t.C.member.status(), false); assert.equal(t.location.hash, '#/checkout');
});

test('verified elsewhere and the session is renewed for another reason: the /me that belongs to it is enough', async () => {
  const p = proof(), t = await open(p, { signedIn: true, cart: false, early: LINK }), M = t.C.member; await M.listOrders();
  p.proved = 1; p.used = true; later(t);
  assert.equal((await M.confirmEmail()).reason, 'invalid_token'); assert.equal('needsVerification' in M.status(), false);
});

test('the platform does not want it any more while the tab is open: 我已經驗證了 opens the page although /me says "not verified"', async () => {
  const p = proof(), t = await open(p, { signedIn: true, cart: false }); await t.go('#/account');
  let n = t.closed().length; await press(t, 'mailboxCheck'); assert.equal(t.closed().length, n + 1, 'one refused request for one press'); assert.match(t.ui.text(), /目前還沒有完成驗證/);
  n = t.closed().length; t.visible(); await t.ui.flush(); await t.go('#/account/orders'); await t.go('#/account'); assert.equal(t.closed().length, n, 'none unless the customer asks');
  t.fx.handle(/^\/me$/, () => json(200, { id: 7, email: 'amy@example.com', email_verified: false }));
  t.fx.handle(/^\/points$/, () => json(200, { points: 12, level: null })); t.fx.handle(/^\/orders\?/, () => json(200, { orders: [], page: 1, page_size: 10, total: 0 })); t.fx.handle(/^\/me\/addresses/, () => json(200, { addresses: [] }));
  await press(t, 'mailboxCheck'); await t.ui.flush(); await t.go('#/account');
  assert.equal('needsVerification' in t.C.member.status(), false); assert.match(t.ui.text(), /12 點/);
});

test('the session cannot be renewed for the moment: "try again", not the question for a password', async () => {
  for (const [bad, expired] of [[() => errBody(503, 'x'), true], [() => errBody(429, 'x'), true], [() => Promise.reject(new Error('x')), true], [() => errBody(503, 'x'), false]]) {
    const p = proof({ proved: 1 }), t = await open(p, { signedIn: true, cart: false });
    if (expired) later(t); else p.proved = 2;   // expired, or refused as too old
    t.fx.handle(/^\/auth\/refresh$/, bad); await t.go(LINK); await press(t);
    assert.match(t.ui.text(), /網路連線失敗，請稍後再試 再試一次/); assert.doesNotMatch(t.ui.html(), /type="password"/); assert.equal(t.C.member.status().signedIn, true);
    t.fx.handle(/^\/auth\/refresh$/, () => { p.live.add('r'); return json(200, { access_token: `acc_${p.proved}_9`, refresh_token: 'r', token_type: 'Bearer', expires_in: 900 }); });
    await press(t); assert.match(t.ui.text(), /驗證完成/);
  }
});

test('refusals that were on their way before a sign-in or a verification lock nothing afterwards', async () => {
  for (const act of [(M) => M.login({ email: 'amy@example.com', password: PW }), (M) => M.confirmEmail()]) {
    const p = proof(), t = await open(p, { signedIn: true, cart: false, early: LINK }), M = t.C.member;
    let late; t.fx.handle(/^\/orders\?/, () => new Promise((r) => { late = () => r(errBody(403, 'email_not_verified')); }));
    const list = M.listOrders(); await t.ui.flush(); assert.equal((await act(M)).ok, true);
    late(); await list; assert.equal('needsVerification' in M.status(), false);
  }
});

test('a password sent while the first request is still open is a request of its own', async () => {
  const p = proof(), t = await open(p, { early: LINK, cart: false }), M = t.C.member; await t.ui.flush();
  const [a, b, c] = await Promise.all([M.confirmEmail(), M.confirmEmail(), M.confirmEmail({ password: PW })]);
  assert.deepEqual(plain([a.reason, b.reason, c.ok]), ['password_needed', 'password_needed', true]); assert.equal(confirms(t).length, 2);
});

test('忘記密碼 opens for a signed-in member only from the password step, not from the verification page as such', async () => {
  const p = proof(), t = await open(p, { signedIn: true, cart: false });
  await t.go(LINK); assert.match(t.ui.text(), /確認驗證/); await t.go('#/forgot-password'); assert.equal(t.location.hash, '#/account');
});

test('the link opened in the tab of a started booking: back at the same step', async () => {
  const p = proof({ more: (fx) => healthy(fx) }), t = await open(p, { signedIn: true, cart: false }), u = t.ui; await t.C.member.listOrders();
  await t.go('#/booking'); u.input('input:bk:svc', '1', { type: 'radio' }); u.submit('bkNext'); await u.flush(); assert.match(u.text(), /選擇人員 已選：深層保濕護理/);
  u.click('mailboxLeave', '#/booking'); await t.go('#/account'); await t.go(LINK); await press(t);
  assert.match(u.html(), /href="#\/booking">繼續/); await t.go('#/booking'); assert.match(u.text(), /選擇人員 已選：深層保濕護理/);
});

test('the page to go back to is forgotten after going somewhere else, and after signing out', async () => {
  for (const away of [async (t) => { await t.go('#/shop'); }, async (t) => { await t.C.member.logout(); await t.ui.flush(); await t.C.member.login({ email: 'amy@example.com', password: PW }); await t.C.member.listOrders(); await t.ui.flush(); }]) {
    const p = proof(), t = await open(p, { signedIn: true }); await t.go('#/checkout'); t.ui.click('mailboxLeave', '#/checkout'); await t.go('#/account');
    await away(t); await t.go('#/account'); assert.match(t.ui.text(), /請先驗證 email/);
    p.proved = 1; await press(t, 'mailboxCheck'); assert.equal(t.location.hash, '#/account');
  }
});

test('coming back to the tab asks nothing when there is nothing to verify', async () => {
  const p = proof({ proved: 1 }), t = await open(p, { signedIn: true }); await t.go('#/account');
  const n = t.fx.log.length; t.visible(); await t.ui.flush(); assert.equal(t.fx.log.length, n);
});

test('member centre: the mail can be asked for again below the notice; the bag is mentioned only when something is in it', async () => {
  const t = await open(proof(), { signedIn: true, cart: false }); await t.go('#/account');
  assert.doesNotMatch(t.ui.text(), /購物袋裡的商品都還在/);
  t.ui.submit('resendVerify'); await t.ui.flush();
  assert.match(t.ui.text(), /短時間內重複申請不會再寄；沒有收到新的信時，請用已經收到的最後一封。 重寄驗證信/);
  t.ui.submit('resendVerify'); await t.ui.flush(); assert.equal(t.calls('POST', /resend$/).length, 2);
  const u = await open(proof(), { signedIn: true }); await u.go('#/account'); assert.match(u.ui.text(), /購物袋裡的商品都還在，也可以先結帳。/);
});
