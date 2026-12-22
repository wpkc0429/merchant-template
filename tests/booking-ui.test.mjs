// The booking screens (public/app.js) run against the real core scripts and a fake platform, with a tiny fake DOM. Covers: no entry point
// when booking is off, the closed / empty / failed screens, the whole flow, stale answers, truncated lists, double submit, 409 and
// unknown outcomes keeping the visitor's input, the one-time credential (screen, copy, fragment, unload guard), two-step change
// confirmation, member bookings, plain-text rendering of every owner / visitor string, currency and time-zone display.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { platform, healthy, memberRoutes, bootApp, json, errBody, conflict, appt, RULES } from './booking-helpers.mjs';

const TOKEN = 'tok_SECRET-credential_0123456789abcdefghijklmnopq';
const dayKey = (add, tz = 'Asia/Taipei') => {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date());
  return new Date(Date.parse(f + 'T00:00:00Z') + add * 86400e3).toISOString().slice(0, 10);
};
const slotAt = (add, hour = 2, staff = 2, dur = 1) => ({ staff_id: staff, starts_at: `${dayKey(add)}T0${hour}:00:00Z`, ends_at: `${dayKey(add)}T0${hour + dur}:00:00Z` });
const slots = (...s) => json(200, { slots: s, truncated: false, next_after: null });

async function app(over = {}, hash = '#/booking') {
  const fx = platform(); healthy(fx, over); memberRoutes(fx);
  fx.handle(/^\/booking\/availability/, () => slots(slotAt(2), slotAt(2, 3), slotAt(3)));
  fx.handle(/^\/content/, () => errBody(404, 'content_schema_not_found'));
  if (over.setup) over.setup(fx);
  const s = await bootApp(fx, { hash });
  return { fx, ...s };
}
const radio = (u, name, val) => u.input('input:bk:' + name, String(val), { type: 'radio' });
const type = (u, k, v) => u.input('input:bk:' + k, v);
async function toTime(t, staff = 0) {
  const u = t.ui;
  await u.flush(); radio(u, 'svc', 1); u.submit('bkNext'); await u.flush(); radio(u, 'staff', staff); u.submit('bkNext'); await u.flush();
}
async function toReview(t, fill = true, staff = 0) {
  const u = t.ui;
  await toTime(t, staff);
  u.click('pkDay', 'w|' + dayKey(2)); u.click('pkSlot', 'w|' + slotAt(2).starts_at); u.submit('bkNext'); await u.flush();
  if (fill) { type(u, 'name', '王小明'); type(u, 'email', 'a@example.com'); }
  u.submit('bkNext'); await u.flush();
}
async function toDone(t) {
  const u = t.ui;
  await toReview(t);
  u.input('input:bk:agree', '', { type: 'checkbox', checked: true }); u.submit('bkNext'); await u.flush();
}
const posts = (t) => t.fx.log.filter((r) => r.method === 'POST' && /\/booking\/appointments$/.test(r.path));
const created = () => (fx) => fx.handle(/^\/booking\/appointments$/, () => json(201, { ...appt({ status: 'confirmed' }), manage_token: TOKEN }));

test('booking off (404): no entry point anywhere, the page says so in plain words', async () => {
  const t = await app({ setup: (fx) => fx.handle(/^\/booking\//, () => errBody(404, 'not_found')) }, '#/');
  assert.doesNotMatch(t.ui.html(), /href="#\/booking|預約/, 'home has no booking link');
  t.ui.hash('#/account'); await t.ui.flush();
  assert.doesNotMatch(t.ui.html(), /預約/);
  t.ui.hash('#/booking'); await t.ui.flush();
  assert.match(t.ui.text(), /目前沒有開放線上預約/);
  assert.doesNotMatch(t.ui.text(), /undefined|null|404|error|not_found|[A-Za-z]{6,} [a-z]{4,}/i.source ? /undefined|null|404|not_found/ : /x/);
  t.ui.hash('#/booking/manage'); await t.ui.flush();
  assert.match(t.ui.text(), /目前沒有開放線上預約/);
});

test('booking on: entry in the header and the account page', async () => {
  const t = await app({}, '#/');
  assert.match(t.ui.html(), /href="#\/booking">預約</);
  assert.equal((t.ui.html().match(/<h1/g) || []).length, 1);
});

test('not accepting: a normal closed screen, the entry stays, nothing to book', async () => {
  const t = await app({ rules: { accepting: false }, setup: (fx) => fx.handle(/^\/booking\/(services|staff|availability)/, () => errBody(404, 'not_found')) });
  assert.match(t.ui.text(), /目前暫停接受預約/);
  assert.doesNotMatch(t.ui.html(), /data-submit="bkNext"/);
  assert.equal((t.ui.html().match(/<h1/g) || []).length, 1);
});

test('no services: a normal empty screen; a failed load has a retry that works', async () => {
  const t = await app({ services: [] });
  await t.ui.flush();
  assert.match(t.ui.text(), /目前沒有可預約的服務/);
  const f = await app({ setup: (fx) => fx.handle(/^\/booking\/services/, () => errBody(500, 'internal')) });
  await f.ui.flush();
  assert.match(f.ui.text(), /伺服器暫時無法處理/);
  assert.match(f.ui.html(), /data-act="bkRetrySvc"/);
  f.fx.handle(/^\/booking\/services/, () => json(200, { services: [{ id: 1, name: '深層保濕護理', description: '', duration_minutes: 60, buffer_minutes: 0, price_minor: 1800, deposit_minor: 0, currency: 'TWD', active: true, sort_order: 1 }] }));
  f.ui.click('bkRetrySvc'); await f.ui.flush();
  assert.match(f.ui.text(), /深層保濕護理/);
});

test('service step shows name, description, duration, price and deposit; next without a choice says what to do', async () => {
  const t = await app({ services: [{ id: 1, name: '深層保濕護理', description: '含基礎清潔', duration_minutes: 60, buffer_minutes: 0, price_minor: 1800, deposit_minor: 500, currency: 'TWD', active: true, sort_order: 1 }] });
  await t.ui.flush();
  const x = t.ui.text();
  for (const w of ['深層保濕護理', '含基礎清潔', '60 分鐘', 'NT$1,800', '訂金 NT$500']) assert.ok(x.includes(w), w);
  t.ui.submit('bkNext'); await t.ui.flush();
  assert.match(t.ui.text(), /請先選一項服務/);
});

test('the flow: service, person or anyone, date and time, contact, rules before sending, then the done page', async () => {
  const t = await app({ setup: created() });
  await toReview(t);
  const x = t.ui.text();
  assert.match(x, /取消、改期與訂金規則/);
  assert.match(x, /開始前 24 小時內不能自行取消/);
  assert.match(x, /最多可自行改期 2 次/);
  assert.match(x, /訂金：這項服務需要訂金 NT\$500/);
  assert.match(x, /取消時，訂金依規則不退還/);
  assert.match(x, /管理憑證.*只顯示一次/);
  assert.match(x, /取消與改期說明/);
  t.ui.submit('bkNext'); await t.ui.flush();
  assert.match(t.ui.text(), /請先勾選/);
  assert.equal(posts(t).length, 0, 'not sent without the agreement');
  t.ui.input('input:bk:agree', '', { type: 'checkbox', checked: true }); t.ui.submit('bkNext'); await t.ui.flush();
  assert.equal(posts(t).length, 1);
  assert.deepEqual(posts(t)[0].body.staff_id, 2, 'anyone: the first person of that start');
  assert.match(t.ui.text(), /預約已送出：已確認/);
});

test('guest contact needs email or phone; member uses the account and needs neither', async () => {
  const t = await app({ setup: created() });
  await toReview(t, false);
  assert.match(t.ui.text(), /請至少填寫 email 或電話其中一項/);
  assert.match(t.ui.text(), /請填寫姓名/);
  type(t.ui, 'email', 'not-an-email'); type(t.ui, 'name', '王'); t.ui.submit('bkNext'); await t.ui.flush();
  assert.match(t.ui.text(), /請填寫正確的 email/);
  const m = await app({ setup: created() });
  await m.C.member.login({ email: 'amy@example.com', password: 'password1' }); await m.ui.flush();
  await toTime(m);
  m.ui.click('pkDay', 'w|' + dayKey(2)); m.ui.click('pkSlot', 'w|' + slotAt(2).starts_at); m.ui.submit('bkNext'); await m.ui.flush();
  assert.match(m.ui.text(), /以會員身分預約/);
  assert.doesNotMatch(m.ui.html(), /data-k="bk_email"/);
  type(m.ui, 'name', '王小明'); m.ui.submit('bkNext'); await m.ui.flush();
  m.ui.input('input:bk:agree', '', { type: 'checkbox', checked: true }); m.ui.submit('bkNext'); await m.ui.flush();
  assert.equal(posts(m).length, 1);
  assert.equal(posts(m)[0].auth, 'Bearer acc_1');
  assert.equal(posts(m)[0].body.email, undefined);
});

test('stale answers: the newest request owns the screen, an older one arriving late is dropped', async () => {
  const pending = [];
  const t = await app({ setup: (fx) => fx.handle(/^\/booking\/availability/, ({ u }) => new Promise((res) => { pending.push({ from: u.searchParams.get('from'), res }); })) });
  await t.ui.flush();
  radio(t.ui, 'svc', 1); t.ui.submit('bkNext'); await t.ui.flush(); radio(t.ui, 'staff', 0); t.ui.submit('bkNext'); await t.ui.flush();
  assert.equal(pending.length, 1);
  t.ui.click('pkRetry', 'w'); await t.ui.flush();   // a second request for the window while the first is still out
  assert.equal(pending.length, 2);
  const later = { staff_id: 2, starts_at: `${dayKey(5)}T02:00:00Z`, ends_at: `${dayKey(5)}T03:00:00Z` };
  pending[1].res(slots(later)); await t.ui.flush();
  pending[0].res(slots(slotAt(2), slotAt(3))); await t.ui.flush();
  const x = t.ui.html();
  assert.ok(x.includes(`data-a="w|${later.starts_at}"`), 'the newer window shows');
  assert.ok(!x.includes(`data-a="w|${slotAt(2).starts_at}"`), 'the older answer did not overwrite it');
});

test('changing the service or person while slots load drops the old answer too', async () => {
  const pending = [];
  const t = await app({ setup: (fx) => fx.handle(/^\/booking\/availability/, ({ u }) => new Promise((res) => { pending.push({ staff: u.searchParams.get('staff_id'), res }); })) });
  await t.ui.flush();
  radio(t.ui, 'svc', 1); t.ui.submit('bkNext'); await t.ui.flush(); radio(t.ui, 'staff', 0); t.ui.submit('bkNext'); await t.ui.flush();
  t.ui.click('bkBack'); await t.ui.flush(); radio(t.ui, 'staff', 2); t.ui.submit('bkNext'); await t.ui.flush();
  assert.equal(pending.length, 2);
  pending[1].res(slots(slotAt(4))); await t.ui.flush();
  pending[0].res(slots(slotAt(2))); await t.ui.flush();
  assert.ok(t.ui.html().includes(slotAt(4).starts_at));
  assert.ok(!t.ui.html().includes(slotAt(2).starts_at));
});

test('truncated: "load more" continues with next_after and a half-loaded list is never shown as "no slots"', async () => {
  const t = await app({ setup: (fx) => fx.handle(/^\/booking\/availability/, ({ u }) => (u.searchParams.get('after')
    ? json(200, { slots: [slotAt(3, 2, 2)], truncated: false, next_after: null })
    : json(200, { slots: [slotAt(2, 2, 2)], truncated: true, next_after: slotAt(2, 2, 2).starts_at })) ) });
  await toTime(t);
  const x = t.ui.text();
  assert.match(x, /載入更多時段/);
  assert.doesNotMatch(x, /這段期間沒有可預約的時段/);
  t.ui.click('pkMore', 'w'); await t.ui.flush();
  const call = t.fx.log.filter((r) => /availability/.test(r.path)).at(-1);
  assert.match(call.path, /after=/);
  assert.doesNotMatch(t.ui.text(), /載入更多時段/);
  assert.ok(t.ui.html().includes(dayKey(3)), 'the second page added its day');
  const e = await app({ setup: (fx) => fx.handle(/^\/booking\/availability/, () => json(200, { slots: [], truncated: true, next_after: `${dayKey(1)}T00:00:00Z` })) });
  await toTime(e);
  assert.doesNotMatch(e.ui.text(), /這段期間沒有可預約的時段/);
  assert.match(e.ui.text(), /還沒有載完/);
  const n = await app({ setup: (fx) => fx.handle(/^\/booking\/availability/, () => slots()) });
  await toTime(n);
  assert.match(n.ui.text(), /這段期間沒有可預約的時段/);
});

test('window: 7 days without a person, 14 with one; never past the furthest bookable day', async () => {
  const t = await app({ rules: { max_advance_days: 3 } });
  await toTime(t, 0);
  const q = (r) => new URL('http://x' + r.path.replace(/^/, '/api')).searchParams;
  const last = () => t.fx.log.filter((r) => /availability/.test(r.path)).at(-1);
  const a = q(last());
  assert.equal(a.get('staff_id'), null);
  assert.equal(a.get('to'), dayKey(3), 'clipped to today + max_advance_days');
  const w = await app({});
  await toTime(w, 2);
  const b = new URL('http://x/api' + w.fx.log.filter((r) => /availability/.test(r.path)).at(-1).path).searchParams;
  assert.equal(b.get('staff_id'), '2');
  assert.equal((Date.parse(b.get('to')) - Date.parse(b.get('from'))) / 86400e3, 13);
});

test('double submit: a second press while sending sends nothing', async () => {
  let release;
  const t = await app({ setup: (fx) => fx.handle(/^\/booking\/appointments$/, () => new Promise((res) => { release = () => res(json(201, { ...appt(), manage_token: TOKEN })); })) });
  await toReview(t);
  t.ui.input('input:bk:agree', '', { type: 'checkbox', checked: true });
  t.ui.submit('bkNext'); t.ui.submit('bkNext'); t.ui.submit('bkNext'); await t.ui.flush();
  assert.equal(posts(t).length, 1);
  assert.match(t.ui.html(), /送出中/);
  assert.match(t.ui.html(), /<button class="btn-primary auth-btn" type="submit" disabled/);
  release(); await t.ui.flush();
  assert.equal(posts(t).length, 1);
  assert.match(t.ui.text(), /預約已送出/);
});

test('409 slot taken (a chosen person): back to the time step with an explanation, what was typed is kept', async () => {
  const t = await app({ setup: (fx) => fx.handle(/^\/booking\/appointments$/, () => conflict('slot_unavailable')) });
  await toReview(t, true, 2);
  t.ui.input('input:bk:agree', '', { type: 'checkbox', checked: true }); t.ui.submit('bkNext'); await t.ui.flush();
  assert.match(t.ui.text(), /這個時段剛被預約走了/);
  assert.match(t.ui.text(), /選擇日期與時段/);
  t.ui.click('pkDay', 'w|' + dayKey(2)); t.ui.click('pkSlot', 'w|' + slotAt(2, 3).starts_at); t.ui.submit('bkNext'); await t.ui.flush();
  assert.ok(t.ui.html().includes('value="王小明"') && t.ui.html().includes('value="a@example.com"'), 'name and email survive');
});

test('422 on a field: back to the contact step with that field marked; 429 / 401 keep everything', async () => {
  const t = await app({ setup: (fx) => fx.handle(/^\/booking\/appointments$/, () => errBody(422, 'validation_failed', { details: [{ pointer: '/name', message: 'bad' }] })) });
  await toReview(t);
  t.ui.input('input:bk:agree', '', { type: 'checkbox', checked: true }); t.ui.submit('bkNext'); await t.ui.flush();
  assert.match(t.ui.text(), /填寫聯絡資料/);
  assert.match(t.ui.text(), /姓名格式不正確/);
  const r = await app({ setup: (fx) => fx.handle(/^\/booking\/appointments$/, () => errBody(429, 'rate_limited')) });
  await toReview(r);
  r.ui.input('input:bk:agree', '', { type: 'checkbox', checked: true }); r.ui.submit('bkNext'); await r.ui.flush();
  assert.match(r.ui.text(), /操作太頻繁/);
  assert.match(r.ui.text(), /確認並送出預約/, 'can try again');
  assert.ok(r.ui.html().includes('value="王小明"') === false, 'review step has no inputs');
  r.ui.click('bkBack'); await r.ui.flush();
  assert.ok(r.ui.html().includes('value="王小明"'));
});

test('unknown outcome (offline / 5xx): says "may have been sent", does not resend by itself, resending is the visitor\'s choice', async () => {
  for (const mode of ['500', 'offline']) {
    const t = await app({ setup: (fx) => fx.handle(/^\/booking\/appointments$/, () => { if (mode === 'offline') { fx.down = true; } return errBody(500, 'internal'); }) });
    await toReview(t);
    t.ui.input('input:bk:agree', '', { type: 'checkbox', checked: true }); t.ui.submit('bkNext'); await t.ui.flush(); await t.ui.sleep(30); await t.ui.flush();
    assert.match(t.ui.text(), /可能已經送出/, mode);
    assert.match(t.ui.text(), /不會自動重送/);
    assert.match(t.ui.text(), /仍要送出預約/);
    await t.ui.sleep(50);
    assert.equal(posts(t).length, 1, mode + ': no automatic retry');
  }
});

test('done page: the credential is on screen with a warning, copy works and reports, a failed copy selects it for manual copy', async () => {
  const t = await app({ setup: created() });
  await toDone(t);
  const h = t.ui.html();
  assert.equal((h.match(new RegExp(TOKEN, 'g')) || []).length, 1, 'shown exactly once');
  assert.match(h, /id="bk-token"[^>]*readonly/);
  assert.match(t.ui.text(), /只會出現這一次，信件也不會附上/);
  assert.match(t.ui.text(), /弄丟了就無法自己查詢、改期或取消/);
  assert.ok(!t.location.hash.includes(TOKEN) && !t.location.href.includes(TOKEN));
  let copied = '';
  t.sb.navigator.clipboard = { writeText: (v) => { copied = v; return Promise.resolve(); } };
  t.ui.click('bkCopy'); await t.ui.flush();
  assert.equal(copied, TOKEN);
  assert.match(t.ui.text(), /已複製到剪貼簿/);
  t.sb.navigator.clipboard = { writeText: () => Promise.reject(new Error('denied')) };
  t.ui.click('bkCopy'); await t.ui.flush();
  assert.match(t.ui.text(), /無法自動複製.*手動複製/);
  delete t.sb.navigator.clipboard;
  t.ui.click('bkCopy'); await t.ui.flush();
  assert.match(t.ui.text(), /無法自動複製/, 'no clipboard API at all');
  assert.ok(!t.logs.join('\n').includes(TOKEN));
  assert.ok(!JSON.stringify(t.writes).includes(TOKEN));
});

test('done page: status wording for confirmed, pending and waiting for the deposit', async () => {
  for (const [status, want] of [['confirmed', /預約已送出：已確認/], ['pending', /預約已送出：待確認/], ['awaiting_payment', /預約已送出：等訂金[\s\S]*不線上收款/]]) {
    const t = await app({ setup: (fx) => fx.handle(/^\/booking\/appointments$/, () => json(201, { ...appt({ status, deposit_minor: 500, deposit_status: 'pending', pending_expires_at: status === 'confirmed' ? null : '2027-01-13T02:00:00Z' }), manage_token: TOKEN })) });
    await toDone(t);
    assert.match(t.ui.text(), want, status);
    if (status !== 'confirmed') assert.match(t.ui.text(), /未確認，預約會被自動取消/);
  }
});

test('the credential leaves memory only on purpose; a reload is warned about while it is the only copy', async () => {
  const t = await app({ setup: created() });
  assert.equal(t.ui.beforeUnload().prevented, false, 'nothing to protect yet');
  await toDone(t);
  assert.equal(t.ui.beforeUnload().prevented, true);
  t.ui.hash('#/'); await t.ui.flush(); t.ui.hash('#/booking'); await t.ui.flush();
  assert.ok(t.ui.html().includes(TOKEN), 'leaving the page does not lose it');
  t.ui.click('bkFinish'); await t.ui.flush();
  assert.ok(!t.ui.html().includes(TOKEN));
  assert.equal(t.ui.beforeUnload().prevented, false);
  assert.ok(!JSON.stringify(t.writes).includes(TOKEN));
});

test('credential in the address: only as a fragment, removed at once, looked up through the path', async () => {
  const t = await app({ setup: (fx) => fx.handle(/^\/booking\/appointments\/[^/]+$/, () => json(200, appt())) }, '#/');
  t.ui.hash('#/booking/manage/' + TOKEN); await t.ui.flush();
  assert.deepEqual(t.replaced, ['/#/booking/manage'], 'the address bar was cleaned');
  assert.ok(!t.location.hash.includes(TOKEN));
  const req = t.fx.log.find((r) => /appointments\//.test(r.path));
  assert.equal(req.pathname, '/api/v1/site/booking/appointments/' + TOKEN);
  assert.equal(req.search, '');
  assert.ok(!t.ui.html().includes(TOKEN), 'the page never prints it back');
  assert.match(t.ui.text(), /深層保濕護理/);
  t.ui.click('manDone'); await t.ui.flush();
  assert.ok(!JSON.stringify(t.writes).includes(TOKEN));
});

test('manage by credential: lookup form, not found keeps the page usable and does not echo the input', async () => {
  const t = await app({ setup: (fx) => fx.handle(/^\/booking\/appointments\/[^/]+$/, () => errBody(404, 'not_found')) }, '#/booking/manage');
  await t.ui.flush();
  t.ui.submit('bkLookup'); await t.ui.flush();
  assert.match(t.ui.text(), /請貼上管理憑證/);
  t.ui.input('input:bk:mtoken', 'tok SECRET\n'); t.ui.submit('bkLookup'); await t.ui.flush();
  assert.match(t.ui.text(), /找不到這筆預約/);
  assert.equal(t.fx.log.filter((r) => /appointments\//.test(r.path)).length, 1);
  assert.equal(t.fx.log.at(-1).pathname, '/api/v1/site/booking/appointments/tokSECRET');
});

test('cancel needs two steps: the first click only explains, nothing is sent until the confirmation', async () => {
  const t = await app({ setup: (fx) => { fx.handle(/^\/booking\/appointments\/[^/]+$/, () => json(200, appt({ deposit_minor: 500, deposit_status: 'paid' }))); fx.handle(/\/cancel$/, () => json(200, { ...appt({ status: 'cancelled', deposit_minor: 500, deposit_status: 'paid' }), deposit_refundable: false })); } }, '#/booking/manage/' + TOKEN);
  await t.ui.flush();
  t.ui.click('actOpen', 't|cancel'); await t.ui.flush();
  assert.equal(t.fx.log.filter((r) => /cancel$/.test(r.path)).length, 0);
  const x = t.ui.text();
  assert.match(x, /確認取消這筆預約/);
  assert.match(x, /取消後無法復原/);
  assert.match(x, /訂金 NT\$500，依規則取消後不退還/);
  assert.match(x, /開始前 24 小時內不能自行取消/);
  t.ui.click('actClose'); await t.ui.flush();
  assert.equal(t.fx.log.filter((r) => /cancel$/.test(r.path)).length, 0);
  t.ui.click('actOpen', 't|cancel'); t.ui.click('actConfirm'); t.ui.click('actConfirm'); await t.ui.flush();
  assert.equal(t.fx.log.filter((r) => /cancel$/.test(r.path)).length, 1, 'a double click sends once');
  assert.match(t.ui.text(), /這筆預約已取消/);
  assert.match(t.ui.text(), /訂金不退還/);
  assert.doesNotMatch(t.ui.html(), /data-act="actOpen"/, 'a cancelled booking offers no more changes');
});

test('cancel inside the cutoff: the platform\'s refusal is explained, the booking is untouched', async () => {
  const t = await app({ setup: (fx) => { fx.handle(/^\/booking\/appointments\/[^/]+$/, () => json(200, appt())); fx.handle(/\/cancel$/, () => conflict('within_cutoff')); } }, '#/booking/manage/' + TOKEN);
  await t.ui.flush();
  t.ui.click('actOpen', 't|cancel'); t.ui.click('actConfirm'); await t.ui.flush();
  assert.match(t.ui.text(), /已超過可自行處理的截止時間/);
  assert.match(t.ui.text(), /確認取消預約/, 'still on the confirmation, can close');
});

test('cancel with an unknown outcome: asks to check the current state instead of retrying blindly', async () => {
  let n = 0;
  const t = await app({ setup: (fx) => { fx.handle(/^\/booking\/appointments\/[^/]+$/, () => json(200, appt())); fx.handle(/\/cancel$/, () => { n++; return errBody(502, 'bad_gateway'); }); } }, '#/booking/manage/' + TOKEN);
  await t.ui.flush();
  t.ui.click('actOpen', 't|cancel'); t.ui.click('actConfirm'); await t.ui.flush();
  assert.match(t.ui.text(), /可能已經完成，但我們無法確認/);
  assert.match(t.ui.html(), /data-act="actRefresh"/);
  assert.equal(n, 1);
  t.ui.click('actRefresh'); await t.ui.flush();
  assert.match(t.ui.text(), /已更新為最新狀態/);
  assert.equal(n, 1);
});

test('reschedule: pick, then a second confirmation that states the consequences; a taken slot returns to the picker', async () => {
  let taken = true;
  const t = await app({ setup: (fx) => {
    fx.handle(/^\/booking\/appointments\/[^/]+$/, () => json(200, appt({ staff_id: 2, deposit_minor: 500, deposit_status: 'pending', status: 'awaiting_payment' })));
    fx.handle(/\/reschedule$/, ({ body }) => (taken ? conflict('slot_unavailable') : json(200, appt({ starts_at: body.starts_at, reschedule_count: 1 }))));
  } }, '#/booking/manage/' + TOKEN);
  await t.ui.flush();
  t.ui.click('actOpen', 't|resched'); await t.ui.flush();
  const av = t.fx.log.filter((r) => /availability/.test(r.path)).at(-1);
  assert.match(av.path, /staff_id=2/, 'the same person');
  t.ui.click('actToConfirm'); await t.ui.flush();
  assert.match(t.ui.text(), /請先選一個新的時段/);
  t.ui.click('pkDay', 'a|' + dayKey(2)); t.ui.click('pkSlot', 'a|' + slotAt(2).starts_at); t.ui.click('actToConfirm'); await t.ui.flush();
  const x = t.ui.text();
  assert.match(x, /確認改期？/);
  assert.match(x, /用掉一次改期機會，改完之後還能再自行改期 1 次/);
  assert.match(x, /原時段/);
  assert.match(x, /新時段/);
  assert.match(x, /訂金（NT\$500）目前狀態：訂金尚未收到。改期不會自動退款/);
  assert.equal(t.fx.log.filter((r) => /reschedule$/.test(r.path)).length, 0, 'nothing sent before the second step');
  t.ui.click('actConfirm'); await t.ui.flush();
  assert.match(t.ui.text(), /新的時段剛被預約走了/);
  assert.match(t.ui.text(), /改期：選新的時段/);
  taken = false;
  t.ui.click('pkDay', 'a|' + dayKey(2)); t.ui.click('pkSlot', 'a|' + slotAt(2, 3).starts_at); t.ui.click('actToConfirm'); t.ui.click('actConfirm'); await t.ui.flush();
  assert.match(t.ui.text(), /已改期到/);
  assert.match(t.ui.text(), /1 \/ 2 次/);
});

test('member list: upcoming and past, cancel with confirmation; signed-out visitors are sent to sign in', async () => {
  const future = appt({ id: 5, starts_at: `${dayKey(5)}T02:00:00Z`, ends_at: `${dayKey(5)}T03:00:00Z` });
  const past = appt({ id: 6, starts_at: '2020-01-01T02:00:00Z', ends_at: '2020-01-01T03:00:00Z', status: 'completed' });
  const t = await app({ setup: (fx) => {
    fx.handle(/^\/me\/booking\/appointments$/, ({ auth }) => (auth ? json(200, { appointments: [past, future] }) : errBody(401, 'unauthorized')));
    fx.handle(/^\/me\/booking\/appointments\/5\/cancel$/, () => json(200, { ...future, status: 'cancelled', cancelled_by: 'customer', deposit_refundable: false }));
  } }, '#/');
  t.ui.hash('#/account/bookings'); await t.ui.flush();
  assert.equal(t.location.hash, '#/login', 'signed out: to the sign-in page');
  await t.C.member.login({ email: 'amy@example.com', password: 'password1' }); await t.ui.flush();
  t.ui.hash('#/account/bookings'); await t.ui.flush();
  const x = t.ui.text();
  assert.match(x, /我的預約/);
  assert.ok(x.indexOf('即將到來') < x.indexOf('已結束或已取消'));
  assert.equal((t.ui.html().match(/data-act="actOpen" data-a="m:5\|resched"/g) || []).length, 1);
  assert.doesNotMatch(t.ui.html(), /data-a="m:6\|/, 'a finished booking has no change buttons');
  t.ui.click('actOpen', 'm:5|cancel'); await t.ui.flush();
  assert.equal(t.fx.log.filter((r) => /cancel$/.test(r.path)).length, 0);
  t.ui.click('actConfirm'); await t.ui.flush();
  assert.equal(t.fx.log.filter((r) => /me\/booking\/appointments\/5\/cancel$/.test(r.path)).length, 1);
  assert.match(t.ui.text(), /這筆預約已取消/);
});

test('member list: empty, failed (with retry) and signed-in entry link', async () => {
  const t = await app({ setup: (fx) => fx.handle(/^\/me\/booking\/appointments$/, () => json(200, { appointments: [] })) }, '#/');
  await t.C.member.login({ email: 'amy@example.com', password: 'password1' }); await t.ui.flush();
  t.ui.hash('#/account'); await t.ui.flush();
  assert.match(t.ui.html(), /href="#\/account\/bookings"/);
  t.ui.hash('#/account/bookings'); await t.ui.flush();
  assert.match(t.ui.text(), /你還沒有預約/);
  t.fx.handle(/^\/me\/booking\/appointments$/, () => errBody(500, 'x'));
  t.ui.click('bkRetryMine'); await t.ui.flush();
  assert.match(t.ui.text(), /伺服器暫時無法處理/);
  assert.match(t.ui.html(), /data-act="bkRetryMine"/);
});

test('every owner and visitor string is shown as plain text', async () => {
  const evil = '<img src=x onerror=alert(1)><script>alert(2)</script>"\'&';
  const t = await app({
    rules: { policy_text: evil },
    services: [{ id: 1, name: evil, description: evil, duration_minutes: 60, buffer_minutes: 0, price_minor: 100, deposit_minor: 0, currency: 'TWD', active: true, sort_order: 1 }],
    staff: [{ id: 2, name: evil, bio: evil }],
    setup: (fx) => fx.handle(/^\/booking\/appointments$/, () => json(201, { ...appt({ service_name: evil, staff_name: evil, contact_name: evil }), manage_token: TOKEN }))
  });
  await t.ui.flush();
  const seen = [];
  const check = () => { const h = t.ui.html(); seen.push(h); assert.doesNotMatch(h, /<img|<script/i); };
  check();
  radio(t.ui, 'svc', 1); t.ui.submit('bkNext'); await t.ui.flush(); check();
  radio(t.ui, 'staff', 0); t.ui.submit('bkNext'); await t.ui.flush(); check();
  t.ui.click('pkDay', 'w|' + dayKey(2)); t.ui.click('pkSlot', 'w|' + slotAt(2).starts_at); t.ui.submit('bkNext'); await t.ui.flush();
  type(t.ui, 'name', evil); type(t.ui, 'email', 'a@example.com'); type(t.ui, 'note', evil); t.ui.submit('bkNext'); await t.ui.flush(); check();
  t.ui.input('input:bk:agree', '', { type: 'checkbox', checked: true }); t.ui.submit('bkNext'); await t.ui.flush(); check();
  assert.match(t.ui.html(), /&lt;img src=x onerror=alert\(1\)&gt;/);
});

test('currency: the platform\'s, whatever it is; a missing one is said, never replaced by NT$', async () => {
  const mk = (currency, price) => ({ services: [{ id: 1, name: '課程', description: '', duration_minutes: 60, buffer_minutes: 0, price_minor: price, deposit_minor: 0, currency, active: true, sort_order: 1 }] });
  const usd = await app(mk('USD', 340000)); await usd.ui.flush();
  assert.match(usd.ui.text(), /\$3,400\.00/);
  assert.doesNotMatch(usd.ui.text(), /NT\$/);
  const none = await app(mk('', 3400)); await none.ui.flush();
  assert.match(none.ui.text(), /金額暫時無法顯示/);
  assert.doesNotMatch(none.ui.text(), /NT\$/);
  const free = await app(mk('TWD', 0)); await free.ui.flush();
  assert.match(free.ui.text(), /價格 免費/);
});

test('times are the site\'s zone and labelled: repeated autumn hour is told apart, the zone is named, a missing zone is said', async () => {
  const fx = platform(); healthy(fx, { rules: { timezone: 'America/New_York' } }); memberRoutes(fx);
  fx.handle(/^\/content/, () => errBody(404, 'x'));
  fx.handle(/^\/booking\/availability/, () => slots({ staff_id: 2, starts_at: '2027-11-07T05:30:00Z', ends_at: '2027-11-07T06:30:00Z' }, { staff_id: 2, starts_at: '2027-11-07T06:30:00Z', ends_at: '2027-11-07T07:30:00Z' }));
  const ny = await bootApp(fx, { hash: '#/booking', now: '2027-11-05T12:00:00Z' });
  await toTime(ny);
  ny.ui.click('pkDay', 'w|2027-11-07'); await ny.ui.flush();
  const x = ny.ui.text();
  assert.match(x, /America\/New_York/);
  assert.match(x, /01:30 GMT-4/);
  assert.match(x, /01:30 GMT-5/, 'the repeated hour is told apart by its offset');
  const none = await app({ rules: { timezone: undefined } });
  await toTime(none);
  assert.match(none.ui.text(), /網站沒有提供時區/);
});

test('nothing technical leaks into any state: offline, 5xx, 429 on the flow\'s loads', async () => {
  for (const mk of [() => errBody(500, 'internal'), () => errBody(429, 'rate_limited'), () => errBody(503, 'unavailable')]) {
    const t = await app({ setup: (fx) => fx.handle(/^\/booking\/availability/, mk) });
    await toTime(t);
    const x = t.ui.text();
    assert.match(x, /重新載入/);
    assert.doesNotMatch(x, /undefined|null|\[object|rate_limited|internal|unavailable|status|[Ee]rror/);
  }
  const t = await app({ setup: (fx) => { fx.handle(/^\/booking\/availability/, () => slots(slotAt(2))); } });
  await toTime(t);
  t.fx.down = true;
  t.ui.click('pkWin', 'w|next'); await t.ui.flush();
  assert.match(t.ui.text(), /網路連線失敗/);
});

test('one h1 per booking screen and every control has a text name', async () => {
  const t = await app({ setup: created() });
  const check = () => { const h = t.ui.html(); assert.equal((h.match(/<h1/g) || []).length, 1); assert.doesNotMatch(h, /<button[^>]*>\s*<\/button>/); };
  check(); await toTime(t); check();
  t.ui.hash('#/booking/manage'); await t.ui.flush(); check();
});
