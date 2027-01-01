// Second-round review of the booking screens: each test here pins one defect found by an independent review (B1-B6) or one of the
// follow-up rules, and fails against the first version. Same harness as booking-ui.test.mjs (real core scripts + real app.js + fake platform).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { platform, healthy, memberRoutes, bootApp, json, errBody, conflict, appt } from './booking-helpers.mjs';
import { TEMPLATE } from './helpers.mjs';

const TOKEN = 'tok_SECRET-credential_0123456789abcdefghijklmnopq';
const TOKEN_B = 'tok_OTHER-credential_ZYXWVUTSRQPONMLKJIHGFEDCBA9876';
const dayKey = (add, tz = 'Asia/Taipei') => {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date());
  return new Date(Date.parse(f + 'T00:00:00Z') + add * 86400e3).toISOString().slice(0, 10);
};
const slotAt = (add, hour = 2, staff = 2) => ({ staff_id: staff, starts_at: `${dayKey(add)}T0${hour}:00:00Z`, ends_at: `${dayKey(add)}T0${hour + 1}:00:00Z` });
const slots = (...s) => json(200, { slots: s, truncated: false, next_after: null });
const future = (days) => ({ starts_at: `${dayKey(days)}T02:00:00Z`, ends_at: `${dayKey(days)}T03:00:00Z` });

async function app(over = {}, hash = '#/booking', boot = {}) {
  const fx = platform(); healthy(fx, over); memberRoutes(fx, over.memberEmail);
  fx.handle(/^\/booking\/availability/, () => slots(slotAt(2), slotAt(2, 3), slotAt(3)));
  fx.handle(/^\/content/, () => errBody(404, 'content_schema_not_found'));
  if (over.setup) over.setup(fx);
  const s = await bootApp(fx, { hash, ...boot });
  return { fx, ...s };
}
const radio = (u, name, val) => u.input('input:bk:' + name, String(val), { type: 'radio' });
const type = (u, k, v) => u.input('input:bk:' + k, v);
const agree = (u) => u.input('input:bk:agree', '', { type: 'checkbox', checked: true });
async function toTime(t, staff = 0) {
  const u = t.ui;
  await u.flush(); radio(u, 'svc', 1); u.submit('bkNext'); await u.flush(); radio(u, 'staff', staff); u.submit('bkNext'); await u.flush();
}
async function toContact(t, staff = 0, start = slotAt(2).starts_at) {
  const u = t.ui;
  await toTime(t, staff);
  u.click('pkDay', 'w|' + dayKey(2)); u.click('pkSlot', 'w|' + start); u.submit('bkNext'); await u.flush();
}
async function toReview(t, staff = 0, start) {
  await toContact(t, staff, start);
  type(t.ui, 'name', '王小明'); type(t.ui, 'email', 'a@example.com'); t.ui.submit('bkNext'); await t.ui.flush();
}
const posts = (t) => t.fx.log.filter((r) => r.method === 'POST' && /\/booking\/appointments$/.test(r.path));
const manageRoutes = (fx, tokens) => {
  fx.handle(/^\/booking\/appointments\/([^/]+)$/, ({ m }) => (tokens[m[1]] ? json(200, tokens[m[1]]) : errBody(404, 'not_found')));
};

/* ---------- B1: a 404 from availability / services must never leave "loading" on screen ---------- */

test('B1: reschedule while bookings are paused (availability 404, the credential routes still work) ends in an explanation', async () => {
  const t = await app({ rules: { accepting: false }, setup: (fx) => {
    manageRoutes(fx, { [TOKEN]: appt({ ...future(5), id: 5 }) });
    fx.handle(/^\/booking\/availability/, () => errBody(404, 'not_found'));
  } }, '#/booking/manage/' + TOKEN);
  await t.ui.flush();
  t.ui.click('actOpen', 't|resched'); await t.ui.sleep(30); await t.ui.flush();
  assert.doesNotMatch(t.ui.text(), /載入可預約時段中/);
  assert.match(t.ui.text(), /目前無法線上改期，請聯絡網站擁有者/);
  assert.match(t.ui.html(), /data-act="pkRetry"/);
  assert.doesNotMatch(t.ui.html(), /data-act="actToConfirm"/);   // no "next" while there is nothing to choose
  assert.match(t.ui.html(), /data-act="actClose"/);
});

test('B1: wizard slots 404 while the site still accepts (service disabled): an error with a retry, not endless loading', async () => {
  const t = await app({ setup: (fx) => fx.handle(/^\/booking\/availability/, () => errBody(404, 'not_found')) });
  await toTime(t); await t.ui.sleep(30); await t.ui.flush();
  assert.doesNotMatch(t.ui.text(), /載入可預約時段中/);
  assert.match(t.ui.text(), /目前無法載入時段/);
  assert.match(t.ui.html(), /data-act="pkRetry"/);
});

test('B1: services 404 while the site still accepts: an error with a retry, not endless loading', async () => {
  const t = await app({ setup: (fx) => fx.handle(/^\/booking\/services/, () => errBody(404, 'not_found')) });
  await t.ui.sleep(30); await t.ui.flush();
  assert.doesNotMatch(t.ui.text(), /載入服務中/);
  assert.match(t.ui.text(), /目前無法載入服務/);
  assert.match(t.ui.html(), /data-act="bkRetrySvc"/);
});

test('B1: paused (accepting=false) gate links to the manage page', async () => {
  const t = await app({ rules: { accepting: false }, setup: (fx) => fx.handle(/^\/booking\/(services|staff|availability)/, () => errBody(404, 'not_found')) });
  await t.ui.sleep(30); await t.ui.flush();
  assert.match(t.ui.text(), /目前暫停接受預約/);
  assert.match(t.ui.html(), /href="#\/booking\/manage"/);
});

/* ---------- B2: create answers 404 when the service or person was removed meanwhile ---------- */

test('B2: create 404 while the site still accepts: back to the service choice with an explanation, contact data kept', async () => {
  const t = await app({ setup: (fx) => fx.handle(/^\/booking\/appointments$/, () => errBody(404, 'not_found')) });
  await toReview(t);
  agree(t.ui); t.ui.submit('bkNext'); await t.ui.sleep(30); await t.ui.flush();
  assert.equal(posts(t).length, 1);
  assert.match(t.ui.text(), /這項服務或人員目前已不提供/);
  assert.match(t.ui.text(), /選擇服務/);
  assert.doesNotMatch(t.ui.text(), /送出中/);
  radio(t.ui, 'svc', 1); t.ui.submit('bkNext'); await t.ui.flush(); radio(t.ui, 'staff', 0); t.ui.submit('bkNext'); await t.ui.flush();
  t.ui.click('pkDay', 'w|' + dayKey(2)); t.ui.click('pkSlot', 'w|' + slotAt(2).starts_at); t.ui.submit('bkNext'); await t.ui.flush();
  assert.ok(t.ui.html().includes('value="王小明"') && t.ui.html().includes('value="a@example.com"'), 'what was typed survives');
});

/* ---------- B3: signing in in the middle of the flow keeps the flow ---------- */

test('B3: sign in from the contact step (real hashchange chain login -> account -> booking) keeps the choices and what was typed', async () => {
  const t = await app({});
  await toContact(t);
  type(t.ui, 'name', '王小明'); type(t.ui, 'note', '備註X');
  t.fx.macrotask = true;   // a real network answers in a later task, so the hashchange to #/account runs before the sign-in finishes
  t.ui.click('bkLogin');   // the link's own handler; the browser then follows href="#/login"
  t.ui.hash('#/login'); await t.ui.flush();
  t.ui.input('input:auth:email', 'amy@example.com'); t.ui.input('input:auth:password', 'password1');
  t.ui.submit('doLogin'); await t.ui.sleep(120); await t.ui.flush(); await t.ui.sleep(60); await t.ui.flush();
  assert.equal(t.location.hash, '#/booking');
  assert.match(t.ui.text(), /填寫聯絡資料/);
  assert.match(t.ui.text(), /以會員身分預約/);
  assert.ok(t.ui.html().includes('value="王小明"'), 'name kept');
  assert.ok(t.ui.html().includes('備註X'), 'note kept');
  assert.match(t.ui.text(), /深層保濕護理/, 'the chosen service is still shown');
});

test('B3: a visitor who goes to sign in from somewhere else does not inherit an old draft', async () => {
  const t = await app({});
  await toContact(t); type(t.ui, 'name', '王小明');
  t.ui.hash('#/'); await t.ui.flush(); t.ui.hash('#/booking'); await t.ui.flush();
  assert.match(t.ui.text(), /選擇服務/);
  assert.ok(!t.ui.html().includes('value="王小明"'));
});

/* ---------- B4: another person at the same screen inherits nothing ---------- */

test('B4: sign-out clears the flow, the credential and the contact data', async () => {
  const t = await app({ setup: (fx) => fx.handle(/^\/booking\/appointments$/, () => json(201, { ...appt({ status: 'confirmed' }), manage_token: TOKEN })) });
  await t.C.member.login({ email: 'amy@example.com', password: 'password1' }); await t.ui.flush();
  await toContact(t); type(t.ui, 'name', '王小明'); type(t.ui, 'phone', '0912345678'); t.ui.submit('bkNext'); await t.ui.flush();
  agree(t.ui); t.ui.submit('bkNext'); await t.ui.flush();
  assert.ok(t.ui.html().includes(TOKEN));
  await t.C.member.logout(); await t.ui.flush();
  assert.ok(!t.ui.html().includes(TOKEN), 'the credential is gone from the screen');
  assert.match(t.ui.text(), /選擇服務/);
  await toContact(t);
  assert.ok(!t.ui.html().includes('value="王小明"') && !t.ui.html().includes('0912345678'), 'the next person starts with an empty form');
});

test('B4: another member signing in on the same device starts clean; a guest signing in keeps the draft', async () => {
  const t = await app({});
  await toContact(t); type(t.ui, 'name', '王小明');
  await t.C.member.login({ email: 'amy@example.com', password: 'password1' }); await t.ui.flush();
  assert.ok(t.ui.html().includes('value="王小明"'), 'guest -> member keeps what was typed');
  t.fx.handle(/^\/me$/, () => json(200, { id: 8, email: 'bob@example.com' }));
  await t.C.member.login({ email: 'bob@example.com', password: 'password1' }); await t.ui.sleep(30); await t.ui.flush();
  assert.ok(!t.ui.html().includes('value="王小明"'), 'a different member does not inherit it');
  assert.match(t.ui.text(), /選擇服務/);
});

test('B4: sign-out with an unsaved credential warns first and only the second press signs out', async () => {
  const t = await app({ setup: (fx) => { fx.handle(/^\/booking\/appointments$/, () => json(201, { ...appt(), manage_token: TOKEN })); fx.handle(/^\/auth\/logout/, () => json(204, null)); } });
  await t.C.member.login({ email: 'amy@example.com', password: 'password1' }); await t.ui.flush();
  await toContact(t); type(t.ui, 'name', '王小明'); type(t.ui, 'phone', '0912345678'); t.ui.submit('bkNext'); await t.ui.flush();
  agree(t.ui); t.ui.submit('bkNext'); await t.ui.flush();
  t.ui.click('doLogout'); await t.ui.flush();
  assert.equal(t.C.member.status().signedIn, true, 'first press does not sign out');
  await t.ui.sleep(2400); assert.match(t.ui.html(), /data-save-first>預約的管理憑證還沒有保存/, 'longer than a toast, on the page of the credential');
  assert.ok(t.ui.html().includes(TOKEN), 'and the credential is on screen to copy');
  t.ui.click('doLogout'); await t.ui.sleep(30); await t.ui.flush();
  assert.equal(t.C.member.status().signedIn, false);
  assert.ok(!t.ui.html().includes(TOKEN));
});

test('B4: the credential is saved after the warning: the warning is gone', async () => {
  const t = await app({ setup: (fx) => { fx.handle(/^\/booking\/appointments$/, () => json(201, { ...appt(), manage_token: TOKEN })); fx.handle(/^\/auth\/logout/, () => json(204, null)); } });
  await t.C.member.login({ email: 'amy@example.com', password: 'password1' }); await t.ui.flush();
  await toContact(t); type(t.ui, 'name', '王小明'); type(t.ui, 'phone', '0912345678'); t.ui.submit('bkNext'); await t.ui.flush();
  agree(t.ui); t.ui.submit('bkNext'); await t.ui.flush();
  t.ui.click('doLogout'); await t.ui.flush();
  assert.match(t.ui.html(), /data-save-first/);
  t.sb.navigator.clipboard = { writeText: () => Promise.reject(new Error('denied')) }; t.ui.click('bkCopy'); await t.ui.flush(); assert.match(t.ui.html(), /data-save-first/, 'not copied');
  t.sb.navigator.clipboard = { writeText: () => Promise.resolve() }; t.ui.click('bkCopy'); await t.ui.flush(); assert.match(t.ui.text(), /已複製到剪貼簿/); assert.doesNotMatch(t.ui.text(), /還沒有保存/, 'copied');
  t.ui.click('bkFinish'); await t.ui.flush();
  assert.equal(t.C.member.status().signedIn, true); assert.doesNotMatch(t.ui.text(), /還沒有保存/);
});

/* ---------- B5: an answer for credential A never lands on credential B ---------- */

test('B5: a late cancel answer for credential A does not repaint or act on credential B', async () => {
  let release;
  const A = appt({ id: 5, service_name: '甲服務', ...future(5) }), Bk = appt({ id: 6, service_name: '乙服務', ...future(6) });
  const t = await app({ setup: (fx) => {
    manageRoutes(fx, { [TOKEN]: A, [TOKEN_B]: Bk });
    fx.handle(new RegExp('^/booking/appointments/' + TOKEN + '/cancel$'), () => new Promise((res) => { release = () => res(json(200, { ...A, status: 'cancelled', cancelled_by: 'customer', deposit_refundable: false })); }));
    fx.handle(new RegExp('^/booking/appointments/' + TOKEN_B + '/cancel$'), () => json(200, { ...Bk, status: 'cancelled', cancelled_by: 'customer', deposit_refundable: false }));
  } }, '#/booking/manage/' + TOKEN);
  await t.ui.flush();
  t.ui.click('actOpen', 't|cancel'); t.ui.click('actConfirm'); await t.ui.flush();   // A's cancel is in flight
  t.ui.click('manDone'); await t.ui.flush();
  t.ui.hash('#/booking/manage'); await t.ui.flush();
  t.ui.input('input:bk:mtoken', TOKEN_B); t.ui.submit('bkLookup'); await t.ui.flush();
  assert.match(t.ui.text(), /乙服務/);
  release(); await t.ui.flush();
  assert.match(t.ui.text(), /乙服務/, 'B is still on screen');
  assert.doesNotMatch(t.ui.text(), /甲服務/);
  assert.doesNotMatch(t.ui.text(), /已取消/, 'B was not turned into the cancelled A');
  t.ui.click('actOpen', 't|cancel'); t.ui.click('actConfirm'); await t.ui.flush();
  const cancels = t.fx.log.filter((r) => /\/cancel$/.test(r.path));
  assert.equal(cancels.length, 2);
  assert.ok(cancels[1].pathname.includes(TOKEN_B), 'pressing cancel now acts on B, and B was shown');
});

test('B5: a late member-list answer after the member changed paints nothing', async () => {
  let release;
  const mine = appt({ id: 5, ...future(5) });
  const t = await app({ setup: (fx) => {
    fx.handle(/^\/me\/booking\/appointments$/, () => json(200, { appointments: [mine], total: 1 }));
    fx.handle(/^\/me\/booking\/appointments\/5\/cancel$/, () => new Promise((res) => { release = () => res(json(200, { ...mine, status: 'cancelled', deposit_refundable: false })); }));
  } }, '#/');
  await t.C.member.login({ email: 'amy@example.com', password: 'password1' }); await t.ui.flush();
  t.ui.hash('#/account/bookings'); await t.ui.flush();
  t.ui.click('actOpen', 'm:5|cancel'); t.ui.click('actConfirm'); await t.ui.flush();
  t.fx.handle(/^\/me\/booking\/appointments$/, () => json(200, { appointments: [], total: 0 }));
  t.fx.handle(/^\/me$/, () => json(200, { id: 8, email: 'bob@example.com' }));
  await t.C.member.login({ email: 'bob@example.com', password: 'password1' }); await t.ui.sleep(30); await t.ui.flush();
  release(); await t.ui.flush();
  assert.doesNotMatch(t.ui.text(), /這筆預約已取消/);
  assert.match(t.ui.text(), /你還沒有預約/);
});

/* ---------- B6: no page-wide no-referrer ---------- */

test('B6: index.html sets no page-wide referrer policy (the header policy decides; payment redirects stay as before)', () => {
  const html = readFileSync(path.join(TEMPLATE, 'public/index.html'), 'utf8');
  assert.doesNotMatch(html, /name=["']referrer["']/i);
});

/* ---------- follow-ups ---------- */

test('entry points: the main navigation appears only while the site accepts; the member list link stays while the module answers', async () => {
  const paused = await app({ rules: { accepting: false } }, '#/');
  assert.doesNotMatch(paused.ui.html(), /href="#\/booking">預約</, 'no header link while paused');
  assert.doesNotMatch(paused.ui.html(), /href="#\/booking"/, 'no tab either');
  await paused.C.member.login({ email: 'amy@example.com', password: 'password1' }); await paused.ui.flush();
  paused.ui.hash('#/account'); await paused.ui.flush();
  assert.match(paused.ui.html(), /href="#\/account\/bookings"/, 'an existing booking stays reachable');
  const open = await app({}, '#/');
  assert.match(open.ui.html(), /href="#\/booking">預約</);
});

test('keyboard: day, slot, window, more and heading buttons carry stable keys, and the window buttons survive loading', async () => {
  const pending = [];
  const t = await app({ setup: (fx) => fx.handle(/^\/booking\/availability/, ({ u }) => (u.searchParams.get('after')
    ? json(200, { slots: [slotAt(3)], truncated: false, next_after: null })
    : (pending.length ? new Promise((res) => pending.push(res)) : (pending.push(0), json(200, { slots: [slotAt(2)], truncated: true, next_after: slotAt(2).starts_at }))))) });
  await toTime(t);
  const h = t.ui.html();
  for (const k of ['bk_h2', 'bk_day_w_' + dayKey(2), 'bk_slot_w_' + slotAt(2).starts_at, 'bk_win_w_next', 'bk_win_w_prev', 'bk_more_w']) assert.ok(h.includes('data-k="' + k + '"'), k);
  t.ui.click('pkWin', 'w|next'); await t.ui.flush();   // the next window is out: its buttons must still exist for the focus to stay
  assert.ok(t.ui.html().includes('data-k="bk_win_w_next"'), 'the pressed button is not removed while loading');
  assert.match(t.ui.text(), /載入可預約時段中/);
  const done = pending.pop(); done(slots(slotAt(9)));
});

test('reschedule / cancel offers follow the rules: none for max_reschedules=0 or a used-up count, none once started', async () => {
  const mk = (over, rules) => app({ rules, setup: (fx) => manageRoutes(fx, { [TOKEN]: appt({ id: 5, ...future(5), ...over }) }) }, '#/booking/manage/' + TOKEN);
  const none = await mk({}, { max_reschedules: 0 }); await none.ui.flush();
  assert.doesNotMatch(none.ui.html(), /data-a="t\|resched"/);
  assert.match(none.ui.html(), /data-a="t\|cancel"/);
  const used = await mk({ reschedule_count: 2 }, { max_reschedules: 2 }); await used.ui.flush();
  assert.doesNotMatch(used.ui.html(), /data-a="t\|resched"/);
  assert.match(used.ui.text(), /改期次數已用完/);
  const ok = await mk({ reschedule_count: 1 }, { max_reschedules: 2 }); await ok.ui.flush();
  assert.match(ok.ui.html(), /data-a="t\|resched"/);
  const iso = (h) => new Date(Date.now() + h * 3600e3).toISOString();
  const begun = await mk({ starts_at: iso(-1), ends_at: iso(1) }, {}); await begun.ui.flush();
  assert.doesNotMatch(begun.ui.html(), /data-a="t\|(resched|cancel)"/, 'a booking that has started cannot be changed by the visitor');
});

test('member list: at most 50 shown, the total is said when there are more', async () => {
  const list = Array.from({ length: 50 }, (_, i) => appt({ id: 100 + i, ...future(3 + (i % 5)) }));
  const t = await app({ setup: (fx) => fx.handle(/^\/me\/booking\/appointments$/, () => json(200, { appointments: list, total: 60 })) }, '#/');
  await t.C.member.login({ email: 'amy@example.com', password: 'password1' }); await t.ui.flush();
  t.ui.hash('#/account/bookings'); await t.ui.flush();
  assert.match(t.ui.text(), /只顯示最近的 50 筆預約（共 60 筆）/);
});

test('"anyone": when the first person is taken, the times are reloaded, the choice is kept if the start is still free, nobody is picked silently', async () => {
  let taken = false;
  const t = await app({ setup: (fx) => {
    fx.handle(/^\/booking\/availability/, () => (taken ? slots(slotAt(2, 2, 3)) : slots(slotAt(2, 2, 2), slotAt(2, 2, 3))));
    fx.handle(/^\/booking\/appointments$/, () => { taken = true; return conflict('slot_unavailable'); });
  } });
  await toReview(t, 0, slotAt(2).starts_at);
  agree(t.ui); t.ui.submit('bkNext'); await t.ui.sleep(30); await t.ui.flush();
  assert.equal(posts(t).length, 1, 'nothing was re-sent by itself');
  assert.equal(posts(t)[0].body.staff_id, 2);
  assert.match(t.ui.text(), /選擇日期與時段/);
  assert.match(t.ui.text(), /已為你保留/);
  assert.match(t.ui.html(), new RegExp('data-a="w\\|' + slotAt(2).starts_at + '"[^>]*aria-pressed="true"'), 'the same start is still selected');
  assert.ok(t.ui.html().includes('data-k="bk_h2"'));
  t.ui.submit('bkNext'); await t.ui.flush(); t.ui.submit('bkNext'); await t.ui.flush();   // contact is kept; the visitor confirms again
  agree(t.ui); t.ui.submit('bkNext'); await t.ui.sleep(30); await t.ui.flush();
  assert.equal(posts(t).length, 2);
  assert.equal(posts(t)[1].body.staff_id, 3, 'only now, after the visitor confirmed again, the other person');
});

test('"anyone": when nobody is free at that start any more, the visitor is told and chooses again', async () => {
  let taken = false;
  const t = await app({ setup: (fx) => {
    fx.handle(/^\/booking\/availability/, () => (taken ? slots(slotAt(3, 2, 2)) : slots(slotAt(2, 2, 2))));
    fx.handle(/^\/booking\/appointments$/, () => { taken = true; return conflict('slot_unavailable'); });
  } });
  await toReview(t, 0, slotAt(2).starts_at);
  agree(t.ui); t.ui.submit('bkNext'); await t.ui.sleep(30); await t.ui.flush();
  assert.match(t.ui.text(), /已經沒有空位/);
  assert.doesNotMatch(t.ui.html(), /aria-pressed="true"[^>]*>\s*\d\d:\d\d/);
  assert.equal(posts(t).length, 1);
});

test('rules are read again every time the booking page is entered; a pause turns the page into the paused screen', async () => {
  const t = await app({});
  await t.ui.sleep(30);
  const n1 = t.fx.count(/^\/booking\/settings/);
  t.ui.hash('#/'); await t.ui.flush(); t.ui.hash('#/booking'); await t.ui.flush();
  assert.ok(t.fx.count(/^\/booking\/settings/) > n1, 'settings were requested again');
  t.fx.handle(/^\/booking\/settings/, () => json(200, { accepting: false, auto_confirm: true, max_advance_days: 30, slot_step_minutes: 60, timezone: 'Asia/Taipei' }));
  t.ui.hash('#/'); await t.ui.flush(); t.ui.hash('#/booking'); await t.ui.sleep(30); await t.ui.flush();
  assert.match(t.ui.text(), /目前暫停接受預約/);
});

test('"load more" still works after the site\'s midnight passed while the page was open', async () => {
  const day = '2027-03-10';
  let second = null;
  const mk = (iso) => ({ staff_id: 2, starts_at: iso, ends_at: new Date(Date.parse(iso) + 3600e3).toISOString().replace('.000Z', 'Z') });
  const fx = platform(); healthy(fx); memberRoutes(fx);
  fx.handle(/^\/content/, () => errBody(404, 'x'));
  fx.handle(/^\/booking\/availability/, ({ u }) => (u.searchParams.get('after')
    ? json(200, { slots: [mk(`${day}T06:00:00Z`)], truncated: false, next_after: null })
    : json(200, { slots: [mk(`${day}T02:00:00Z`)], truncated: true, next_after: `${day}T02:00:00Z` })));
  const t = await bootApp(fx, { hash: '#/booking', now: '2027-03-10T15:30:00Z' });   // 23:30 in Taipei
  await toTime(t);
  assert.match(t.ui.text(), /載入更多時段/);
  t.sb.__setNow('2027-03-10T16:30:00Z');   // 00:30 the next day in Taipei
  t.ui.click('pkMore', 'w'); await t.ui.flush();
  assert.doesNotMatch(t.ui.text(), /載入中…/, 'the busy state is released');
  assert.doesNotMatch(t.ui.html(), /bk_more_w[^>]*aria-disabled/);
  assert.ok(t.fx.log.some((r) => /availability/.test(r.path) && /after=/.test(r.path)), 'the continuation was requested');
  assert.doesNotMatch(t.ui.text(), /載入更多時段/, 'and its answer was applied');
});

test('contact: a 422 on /email for a signed-in member asks for a phone instead of an email they cannot change', async () => {
  const t = await app({ setup: (fx) => fx.handle(/^\/booking\/appointments$/, () => errBody(422, 'validation_failed', { details: [{ pointer: '/email', message: 'bad' }] })) });
  await t.C.member.login({ email: 'amy@example.com', password: 'password1' }); await t.ui.flush();
  await toContact(t); type(t.ui, 'name', '王小明'); t.ui.submit('bkNext'); await t.ui.flush();
  agree(t.ui); t.ui.submit('bkNext'); await t.ui.sleep(30); await t.ui.flush();
  assert.match(t.ui.text(), /填寫聯絡資料/);
  assert.match(t.ui.text(), /請填寫電話/);
});

test('phone: "#" is not accepted', async () => {
  const t = await app({});
  await toContact(t); type(t.ui, 'name', '王小明'); type(t.ui, 'phone', '0912#345678'); t.ui.submit('bkNext'); await t.ui.flush();
  assert.match(t.ui.text(), /請填寫正確的電話號碼/);
});

test('429 shows the wait the platform asked for (up to a day), never a hard-coded minute', async () => {
  const mk = (seconds) => app({ setup: (fx) => fx.handle(/^\/booking\/appointments$/, () => json(429, { error: { code: 'rate_limited', message: 'x' } }, seconds === null ? {} : { 'Retry-After': String(seconds) })) });
  for (const [sec, want] of [[86400, /約 24 小時/], [45, /45 秒/], [600, /10 分鐘/], [null, /稍後再試/]]) {
    const t = await mk(sec);
    await toReview(t); agree(t.ui); t.ui.submit('bkNext'); await t.ui.sleep(30); await t.ui.flush();
    assert.match(t.ui.text(), want, String(sec));
    assert.doesNotMatch(t.ui.text(), /一分鐘/);
  }
});

test('403 is not reported as a network problem', async () => {
  const t = await app({ setup: (fx) => fx.handle(/^\/booking\/settings/, () => errBody(403, 'forbidden')) }, '#/booking');
  await t.ui.sleep(30); await t.ui.flush();
  assert.doesNotMatch(t.ui.text(), /檢查網路/);
  assert.match(t.ui.text(), /暫時無法確認預約是否開放/);
  assert.match(t.ui.text(), /聯絡網站擁有者/);
  const off = await app({ setup: (fx) => { fx.down = true; } }, '#/booking');
  await off.ui.sleep(30); await off.ui.flush();
  assert.match(off.ui.text(), /檢查網路/, 'a dead connection still says so');
});
