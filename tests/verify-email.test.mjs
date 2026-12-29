// E-mail verification: the token of the link leaves the address bar before any design code runs and never reaches storage, a log or the
// design layer; every answer; resending; the notice on the account page; feature off = as before; and the hint after repeated wrong passwords.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shop, json, errBody, plain } from './shop-helpers.mjs';

const TOK = 'VERIFYTOKEN123', LINK = '#/verify-email/' + TOK;
const confirms = (t) => t.calls('POST', /email-verification\/confirm$/), resends = (t) => t.calls('POST', /email-verification\/resend$/);
const setup = (confirm, o = {}) => (fx) => {
  if (confirm) fx.handle(/^\/auth\/email-verification\/confirm$/, confirm);
  if (o.resend) fx.handle(/^\/auth\/email-verification\/resend$/, o.resend);
  if (o.me) fx.handle(/^\/me$/, () => json(200, { id: 7, email: 'amy@example.com', ...o.me() }));
};
const press = async (t) => { t.ui.click('verifyNow'); await t.ui.flush(); };
// The link opened and, unless o.look, the button pressed.
const open = async (confirm, o = {}) => { const t = await shop({ early: LINK, cart: false, setup: setup(confirm, o), ...o.shop }); await t.ui.flush(); if (!o.look) await press(t); return t; };
const noLeak = (t) => {
  const seen = JSON.stringify([t.writes, t.logs, t.replaced, t.location.hash, t.ui.html(), [...t.store], [...t.session]]);
  assert.ok(!seen.includes(TOK), 'the token shows up somewhere: ' + seen.slice(0, 300));
  assert.ok(!t.fx.log.some((l) => l.path.includes(TOK)), 'never in a request address');
};

test('the link opened: address cleaned while the core loads, nothing sent until the button is pressed, then one confirm with the token in the body', async () => {
  const t = await open(() => json(204, null), { look: true });
  assert.equal(t.replaced[0], '/#/verify-email', 'cleaned before anything else touched the history');
  await t.ui.sleep(50); await t.go('#/verify-email');
  assert.match(t.ui.html(), /data-act="verifyNow">確認驗證/); assert.equal(confirms(t).length, 0, 'a program that only opens links verifies nothing');
  noLeak(t);
  t.ui.click('verifyNow'); t.ui.click('verifyNow'); await t.ui.flush();
  assert.deepEqual(plain(confirms(t).map((c) => c.body)), [{ token: TOK }]);
  assert.match(t.ui.text(), /你的 email 已經驗證完成。/); assert.match(t.ui.html(), /href="#\/login">登入/);
  noLeak(t);
  assert.deepEqual(plain(await t.C.member.confirmEmail()), { ok: false, reason: 'no_token' }, 'spent');
});

test('a link opened while the site is already open (hashchange) works the same, twice in a row too', async () => {
  let n = 0;
  const t = await shop({ cart: false, setup: setup(() => (n++ ? json(204, null) : errBody(401, 'invalid_token'))) });
  await t.go(LINK); await press(t);
  assert.equal(t.location.hash, '#/verify-email'); assert.match(t.ui.text(), /已失效或已使用/);
  await t.go(LINK); assert.match(t.ui.text(), /確認驗證/); await press(t);
  assert.equal(confirms(t).length, 2); assert.match(t.ui.text(), /驗證完成/);
  noLeak(t);
});

test('feature off (404): the home page, no error, as for any unknown address; reloading the page without a token too', async () => {
  const t = await open(null);
  assert.equal(t.location.hash, '#/'); assert.doesNotMatch(t.ui.text(), /驗證/);
  const r = await shop({ cart: false, hash: '#/verify-email' }); await r.ui.flush();
  assert.equal(r.location.hash, '#/'); assert.equal(confirms(r).length, 0);
  const m = await shop({ cart: false, signedIn: true }); await m.go('#/account');
  assert.doesNotMatch(m.ui.text(), /驗證/, 'no email_verified in the profile = nothing on the account page');
  assert.equal('emailVerified' in (await m.C.member.loadProfile()).profile, false);
});

test('expired or used link: a new mail can be asked for by address; the answer never says whether the address has an account', async () => {
  const t = await open(() => errBody(401, 'invalid_token'), { resend: () => json(202, { status: 'received' }) });
  assert.match(t.ui.text(), /這個驗證連結已失效或已使用/);
  t.ui.submit('resendVerify'); await t.ui.flush();
  assert.equal(resends(t).length, 0); assert.match(t.ui.text(), /請輸入正確的 email/);
  t.ui.input('input:verify:email', ' g@example.com ');
  t.ui.submit('resendVerify'); t.ui.submit('resendVerify'); await t.ui.flush();
  assert.deepEqual(plain(resends(t).map((c) => c.body)), [{ email: 'g@example.com' }], 'a double press asks once');
  assert.match(t.ui.text(), /如果這個 email 有還沒驗證的帳號/); assert.doesNotMatch(t.ui.text(), /已寄出|g@example/);
  noLeak(t);
});

test('used link while signed in and already verified: says verified, not "expired"', async () => {
  const t = await shop({ signedIn: true, cart: false, setup: setup(() => errBody(401, 'invalid_token'), { me: () => ({ email_verified: true }) }) });
  await t.go(LINK); await press(t);
  assert.match(t.ui.text(), /驗證完成/); assert.match(t.ui.html(), /href="#\/account">我的帳號/);
});

test('no connection, 5xx and 429: the token is kept and 再試一次 sends it again; leaving the page drops it', async () => {
  for (const [bad, want] of [[() => Promise.reject(new Error('x')), /網路連線失敗/], [() => errBody(503, 'x'), /網路連線失敗/], [() => errBody(429, 'rate_limited'), /嘗試次數過多/]]) {
    let n = 0;
    const t = await open(() => (n++ ? json(204, null) : bad()));
    assert.match(t.ui.text(), want);
    t.ui.click('verifyNow'); t.ui.click('verifyNow'); await t.ui.flush();
    assert.equal(confirms(t).length, 2); assert.equal(confirms(t)[1].body.token, TOK); assert.match(t.ui.text(), /驗證完成/);
    noLeak(t);
  }
  const t = await open(() => errBody(503, 'x'));
  await t.go('#/'); await t.go('#/verify-email');
  assert.equal(confirms(t).length, 1, 'gone with the page'); assert.equal(t.location.hash, '#/');
});

test('two calls at once are one request', async () => {
  let release;
  const t = await open(() => new Promise((r) => { release = () => r(json(204, null)); }));
  const p = t.C.member.confirmEmail(); t.C.member.confirmEmail(); await t.ui.flush();
  assert.equal(confirms(t).length, 1); release(); assert.equal((await p).ok, true);
});

test('account page: the notice only while the platform says "not verified"; resending uses the account address; 503 and 429', async () => {
  let verified = false, answer = () => json(202, { status: 'received' });
  const t = await shop({ signedIn: true, cart: false, setup: setup(null, { me: () => ({ email_verified: verified }), resend: () => answer() }) });
  await t.go('#/account');
  assert.match(t.ui.text(), /你的 email 還沒有驗證/); assert.doesNotMatch(t.ui.html(), /id="verify-email"/);
  for (const [r, want] of [[() => errBody(503, 'email_verification_unavailable'), /目前無法寄送驗證信/], [() => errBody(429, 'rate_limited'), /操作太頻繁/], [() => Promise.reject(new Error('x')), /網路連線失敗/], [() => json(202, {}), /短時間內申請太多次不會再寄；沒有收到新的信時，請用已經收到的最後一封/]]) {
    answer = r; t.ui.submit('resendVerify'); await t.ui.flush(); assert.match(t.ui.text(), want);
  }
  assert.ok(resends(t).every((c) => c.body.email === 'amy@example.com'));
  verified = true; await t.go('#/'); await t.go('#/account');
  assert.doesNotMatch(t.ui.text(), /還沒有驗證|重寄/);
});

test('three wrong passwords in a row: a hint that never says an account is locked; a success starts again', async () => {
  let ok = false;
  const t = await shop({ cart: false, setup: (fx) => { const real = fx.fetch; fx.fetch = (u, i) => (/auth\/login$/.test(u) && !ok ? Promise.resolve(errBody(401, 'unauthorized')) : real(u, i)); } });
  const again = async () => { t.ui.input('input:auth:email', 'amy@example.com'); t.ui.input('input:auth:password', 'wrong-one'); t.ui.submit('doLogin'); await t.ui.flush(); };
  await t.go('#/login');
  await again(); await again(); assert.doesNotMatch(t.ui.text(), /連續幾次/);
  await again(); assert.match(t.ui.text(), /帳號或密碼不正確。.*已經連續幾次不正確，請過一段時間再試，或用「忘記密碼」重新設定。/);
  assert.doesNotMatch(t.ui.text(), /鎖/);
  ok = true; await again(); assert.equal(t.C.member.status().signedIn, true);
  await t.C.member.logout(); ok = false; await t.ui.flush(); await t.go('#/login'); await again();
  assert.doesNotMatch(t.ui.text(), /連續幾次/);
});

test('a second link opened while the first is being sent: the newest counts, the first answer is not shown for it', async () => {
  for (const first of [() => json(204, null), () => errBody(401, 'invalid_token'), () => errBody(503, 'x')]) {
    const wait = {};
    const t = await open(({ body }) => new Promise((r) => { wait[body.token] = r; }));
    await t.go('#/verify-email/SECONDTOKEN');
    assert.match(t.ui.text(), /確認驗證/);
    wait[TOK](first()); await t.ui.flush();
    assert.match(t.ui.text(), /確認驗證/, 'the late answer of the older link changes nothing'); assert.doesNotMatch(t.ui.text(), /已經驗證|已失效|失敗/);
    await press(t);
    assert.deepEqual(confirms(t).map((c) => c.body.token), [TOK, 'SECONDTOKEN']);
    wait.SECONDTOKEN(json(204, null)); await t.ui.flush();
    assert.match(t.ui.text(), /驗證完成/);
  }
  const wait = {};   // the button pressed for the second one before the first is answered
  const t = await open(({ body }) => new Promise((r) => { wait[body.token] = r; }));
  await t.go('#/verify-email/SECONDTOKEN'); await press(t);
  assert.deepEqual(confirms(t).map((c) => c.body.token), [TOK, 'SECONDTOKEN']);
  wait.SECONDTOKEN(errBody(401, 'invalid_token')); await t.ui.flush(); wait[TOK](json(204, null)); await t.ui.flush();
  assert.match(t.ui.text(), /已失效或已使用/);
});
