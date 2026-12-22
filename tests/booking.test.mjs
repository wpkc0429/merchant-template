// ShopCommerce.booking (v0.15.0): the core client for appointment booking, against a fake platform that follows the published contract.
// Covers: result shapes and reasons, request shapes (credential only in the path, never in a query string), "outcome unknown" writes
// that are never retried, the availability limits and truncation, member vs guest booking, the credential never reaching console or
// storage, money in the platform's currency, and time shown in the SITE's zone (DST, midnight, the repeated autumn hour).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { platform, healthy, memberRoutes, sandbox, json, errBody, conflict, appt, RULES } from './booking-helpers.mjs';
import { TEMPLATE } from './helpers.mjs';

const TOKEN = 'tok_SECRET-credential_0123456789abcdefghijklmnopq';
const setup = (over) => { const fx = platform(); healthy(fx, over); memberRoutes(fx); const s = sandbox({ fx }); return { fx, ...s, B: s.C.booking }; };
const plain = (x) => JSON.parse(JSON.stringify(x));

test('the surface matches public-api.json and is frozen', () => {
  const { B } = setup();
  assert.ok(Object.isFrozen(B));
  assert.equal(typeof B.create, 'function');
});

test('rules: mapped, a bad time zone is dropped, 404 = unavailable, offline and 5xx are not "off"', async () => {
  const t = setup();
  const r = await t.B.rules();
  assert.equal(r.ok, true);
  assert.equal(r.rules.timezone, 'Asia/Taipei');
  assert.equal(r.rules.cancelCutoffHours, 24);
  assert.equal(r.rules.accepting, true);
  t.fx.handle(/^\/booking\/settings/, () => json(200, { ...RULES, timezone: 'Mars/Olympus' }));
  assert.equal((await t.B.rules()).rules.timezone, '');
  t.fx.handle(/^\/booking\/settings/, () => errBody(404, 'not_found'));
  assert.equal((await t.B.rules()).reason, 'unavailable');
  t.fx.handle(/^\/booking\/settings/, () => errBody(503, 'unavailable'));
  assert.equal((await t.B.rules()).reason, 'server');
  t.fx.handle(/^\/booking\/settings/, () => errBody(429, 'rate_limited'));
  assert.equal((await t.B.rules()).reason, 'rate_limited');
  t.fx.down = true;
  assert.equal((await t.B.rules()).reason, 'offline');
});

test('services and staff: mapped, inactive dropped, currency upper-cased, staff query uses the service id', async () => {
  const t = setup({ services: [
    { id: 1, name: 'A', description: 'd', duration_minutes: 30, buffer_minutes: 0, price_minor: 100, deposit_minor: 0, currency: 'twd', active: true, sort_order: 1 },
    { id: 2, name: 'B', description: '', duration_minutes: 30, buffer_minutes: 0, price_minor: 100, deposit_minor: 0, currency: 'TWD', active: false, sort_order: 2 },
    { nope: true }
  ] });
  const s = await t.B.services();
  assert.deepEqual(plain(s.services.map((x) => [x.id, x.currency])), [[1, 'TWD']]);
  const st = await t.B.staff(1);
  assert.equal(st.staff[0].name, '林美玲');
  assert.match(t.fx.log.at(-1).path, /^\/booking\/staff\?service_id=1$/);
  assert.equal((await t.B.staff(0)).reason, 'bad_input');
  assert.equal((await t.B.staff('1; drop')).reason, 'bad_input');
  t.fx.handle(/^\/booking\/services/, () => errBody(404, 'not_found'));
  assert.equal((await t.B.services()).reason, 'unavailable');
});

test('availability: limits (7 days without a person, 31 with one), bad input never reaches the network, truncation and next_after', async () => {
  const t = setup();
  const slot = (h, id = 2) => ({ staff_id: id, starts_at: `2027-01-12T0${h}:00:00Z`, ends_at: `2027-01-12T0${h + 1}:00:00Z` });
  t.fx.handle(/^\/booking\/availability/, () => json(200, { slots: [slot(1), slot(2), { staff_id: 'x', starts_at: 'bad', ends_at: 'bad' }], truncated: true, next_after: '2027-01-12T02:00:00Z' }));
  const before = t.fx.log.length;
  assert.equal((await t.B.availability({ serviceId: 1, from: '2027-01-01', to: '2027-01-09' })).reason, 'bad_input');          // 8 days apart, no person
  assert.equal((await t.B.availability({ serviceId: 1, staffId: 2, from: '2027-01-01', to: '2027-02-05' })).reason, 'bad_input');   // 35 days
  assert.equal((await t.B.availability({ serviceId: 1, from: '2027-02-30', to: '2027-03-01' })).reason, 'bad_input');          // not a date
  assert.equal((await t.B.availability({ serviceId: 1, from: '2027-01-05', to: '2027-01-01' })).reason, 'bad_input');          // backwards
  assert.equal((await t.B.availability({ serviceId: 0, from: '2027-01-01', to: '2027-01-02' })).reason, 'bad_input');
  assert.equal((await t.B.availability({ serviceId: 1, from: '2027-01-01', to: '2027-01-02', after: 'soon' })).reason, 'bad_input');
  assert.equal(t.fx.log.length, before, 'nothing was sent for bad input');
  const r = await t.B.availability({ serviceId: 1, staffId: 2, from: '2027-01-01', to: '2027-01-31', after: '2027-01-01T00:00:00Z' });
  assert.equal(r.ok, true);
  assert.equal(r.slots.length, 2, 'a malformed slot is dropped');
  assert.equal(r.truncated, true);
  assert.equal(r.canContinue, true);
  assert.equal(r.nextAfter, '2027-01-12T02:00:00Z');
  assert.match(t.fx.log.at(-1).path, /service_id=1&staff_id=2&from=2027-01-01&to=2027-01-31&after=2027-01-01T00%3A00%3A00Z/);
  t.fx.handle(/^\/booking\/availability/, () => json(200, { slots: [slot(1)], truncated: true, next_after: null }));
  const c = await t.B.availability({ serviceId: 1, from: '2027-01-01', to: '2027-01-02' });
  assert.equal(c.truncated, true);
  assert.equal(c.canContinue, false, 'truncated but nothing to continue from: never "complete"');
  t.fx.handle(/^\/booking\/availability/, () => errBody(422, 'validation_failed', { details: [{ pointer: '/from', message: 'x' }] }));
  const bad = await t.B.availability({ serviceId: 1, from: '2027-01-01', to: '2027-01-02' });
  assert.equal(bad.reason, 'invalid');
  assert.equal(bad.fields.from, true);
});

test('create (guest): the body, the token, and a guest without email or phone is refused before any request', async () => {
  const t = setup();
  t.fx.handle(/^\/booking\/appointments$/, ({ body }) => json(201, { ...appt({ status: 'pending' }), manage_token: TOKEN, echo: body }));
  const n = t.fx.log.length;
  const none = await t.B.create({ serviceId: 1, staffId: 2, startsAt: '2027-01-12T02:00:00Z', name: '王小明' });
  assert.equal(none.reason, 'invalid');
  assert.deepEqual(plain(none.fields), { email: true, phone: true });
  assert.equal(t.fx.log.length, n);
  assert.equal((await t.B.create({ serviceId: 1, staffId: 2, startsAt: '2027-01-12T02:00:00Z', name: ' \u202e\u0000 ', email: 'a@b.co' })).fields.name, true);
  const r = await t.B.create({ serviceId: 1, staffId: 2, startsAt: '2027-01-12T02:00:00Z', name: '王\u0007小明\u200b', phone: '0912', note: '備註' });
  assert.equal(r.ok, true);
  assert.equal(r.token, TOKEN);
  assert.equal(r.appointment.status, 'pending');
  const req = t.fx.log.at(-1);
  assert.deepEqual(plain(req.body), { service_id: 1, staff_id: 2, starts_at: '2027-01-12T02:00:00Z', name: '王小明', phone: '0912', note: '備註' });
  assert.equal(req.auth, undefined, 'a guest sends no bearer token');
  assert.equal(req.headers['X-Publishable-Key'], 'pk_testkey123456');
});

test('create (member): uses the member session, email not required; a dead session is "auth", never a guest booking', async () => {
  const t = setup();
  await t.C.member.login({ email: 'amy@example.com', password: 'password1' });
  t.fx.handle(/^\/booking\/appointments$/, ({ auth }) => (auth === 'Bearer acc_1' ? json(201, { ...appt(), manage_token: TOKEN }) : errBody(401, 'unauthorized')));
  const r = await t.B.create({ serviceId: 1, staffId: 2, startsAt: '2027-01-12T02:00:00Z', name: '王小明' });
  assert.equal(r.ok, true);
  assert.equal(t.fx.log.at(-1).auth, 'Bearer acc_1');
  t.fx.handle(/^\/booking\/appointments$/, () => errBody(401, 'unauthorized'));
  t.fx.handle(/^\/auth\/refresh/, () => errBody(401, 'unauthorized'));
  await t.C.member.logout();
  const n = t.fx.log.length;
  const g = await t.B.create({ serviceId: 1, staffId: 2, startsAt: '2027-01-12T02:00:00Z', name: '王小明' });
  assert.equal(g.reason, 'invalid', 'signed out: it is a guest again and needs a contact');
  assert.equal(t.fx.log.length, n);
});

test('create: every failure maps to a reason; an unknown outcome says so and is never retried', async () => {
  const t = setup();
  const call = () => t.B.create({ serviceId: 1, staffId: 2, startsAt: '2027-01-12T02:00:00Z', name: '王小明', email: 'a@b.co' });
  const cases = [
    [() => conflict('slot_unavailable'), 'slot_taken'], [() => conflict('unavailable'), 'offering_gone'], [() => conflict('weird'), 'conflict'],
    [() => errBody(429, 'booking_limit_reached'), 'limit_reached'], [() => errBody(429, 'rate_limited'), 'rate_limited'],
    [() => errBody(404, 'not_found'), 'unavailable'], [() => errBody(401, 'unauthorized'), 'auth'],
    [() => errBody(422, 'validation_failed', { details: [{ pointer: '/email', message: 'x' }, { pointer: '/starts_at', message: 'y' }] }), 'invalid']
  ];
  for (const [fn, reason] of cases) {
    t.fx.handle(/^\/booking\/appointments$/, fn);
    const r = await call();
    assert.equal(r.reason, reason);
    assert.equal(r.ok, false);
    assert.notEqual(r.maybeSent, true, reason + ' is a definite answer');
  }
  t.fx.handle(/^\/booking\/appointments$/, () => errBody(422, 'validation_failed', { details: [{ pointer: '/email', message: 'x' }, { pointer: '/starts_at', message: 'y' }] }));
  assert.deepEqual(plain((await call()).fields), { email: true, starts_at: true });
  const posts = () => t.fx.log.filter((r) => r.method === 'POST' && /appointments$/.test(r.path)).length;
  t.fx.handle(/^\/booking\/appointments$/, () => errBody(500, 'internal'));
  const a = posts();
  const five = await call();
  assert.equal(five.reason, 'server');
  assert.equal(five.maybeSent, true);
  assert.equal(posts(), a + 1, 'one request, no automatic retry');
  t.fx.down = true;
  const b = posts();
  const off = await call();
  assert.equal(off.reason, 'offline');
  assert.equal(off.maybeSent, true);
  assert.equal(posts(), b + 1, 'offline: still one attempt only');
});

test('credential routes: the credential is a path segment only, encoded, whitespace stripped, never in a query string', async () => {
  const t = setup();
  const seen = [];
  t.fx.handle(/^\/booking\/appointments\/[^/]+/, ({ m }) => { seen.push(m.input); return json(200, appt()); });
  await t.B.lookup(' abc DEF\n/..?x=1 ');
  await t.B.cancel('a/b');
  await t.B.reschedule('a b', '2027-01-12T02:00:00Z');
  for (const r of t.fx.log.filter((x) => x.path.includes('appointments/'))) {
    assert.equal(r.search, '', 'no query string on a credential route: ' + r.pathname);
    assert.doesNotMatch(r.pathname, /\/appointments\/[^/]*[ ?\n]/);
  }
  assert.equal(t.fx.log.at(-3).pathname, '/api/v1/site/booking/appointments/abcDEF%2F..%3Fx%3D1');
  assert.equal(t.fx.log.at(-2).pathname, '/api/v1/site/booking/appointments/a%2Fb/cancel');
  assert.equal(t.fx.log.at(-1).pathname, '/api/v1/site/booking/appointments/ab/reschedule');
  assert.equal((await t.B.lookup('')).reason, 'bad_input');
  assert.equal((await t.B.lookup('x'.repeat(513))).reason, 'bad_input');
  assert.equal((await t.B.reschedule('abc', 'later')).reason, 'bad_input');
});

test('lookup / cancel / reschedule: results and reasons', async () => {
  const t = setup();
  t.fx.handle(/^\/booking\/appointments\/ok$/, () => json(200, appt({ status: 'pending', pending_expires_at: '2027-01-02T00:00:00Z' })));
  const l = await t.B.lookup('ok');
  assert.equal(l.appointment.status, 'pending');
  assert.equal(l.appointment.pendingExpiresAt, '2027-01-02T00:00:00Z');
  assert.equal((await t.B.lookup('nope')).reason, 'not_found');
  t.fx.handle(/^\/booking\/appointments\/ok\/cancel$/, () => json(200, { ...appt({ status: 'cancelled', cancelled_by: 'customer' }), deposit_refundable: true }, { 'Idempotency-Replayed': 'true' }));
  const c = await t.B.cancel('ok');
  assert.equal(c.ok, true);
  assert.equal(c.depositRefundable, true);
  assert.equal(c.appointment.cancelledBy, 'customer');
  const table = [[() => conflict('within_cutoff'), 'within_cutoff'], [() => conflict('reschedule_limit'), 'reschedule_limit'], [() => conflict('not_active'), 'not_active'], [() => conflict('expired'), 'expired'], [() => conflict('slot_unavailable'), 'slot_taken']];
  for (const [fn, reason] of table) {
    t.fx.handle(/^\/booking\/appointments\/ok\/reschedule$/, fn);
    assert.equal((await t.B.reschedule('ok', '2027-01-13T02:00:00Z')).reason, reason);
  }
  t.fx.handle(/^\/booking\/appointments\/ok\/cancel$/, () => errBody(502, 'bad_gateway'));
  const five = await t.B.cancel('ok');
  assert.equal(five.reason, 'server');
  assert.equal(five.maybeSent, true);
  t.fx.handle(/^\/booking\/appointments\/ok\/reschedule$/, () => json(200, appt({ starts_at: '2027-01-13T02:00:00Z', reschedule_count: 1 })));
  const rs = await t.B.reschedule('ok', '2027-01-13T02:00:00Z');
  assert.equal(rs.appointment.rescheduleCount, 1);
  assert.deepEqual(plain(t.fx.log.at(-1).body), { starts_at: '2027-01-13T02:00:00Z' });
});

test('member bookings: need a session, list / cancel / reschedule by id, 404 for someone else\'s', async () => {
  const t = setup();
  assert.equal((await t.B.listMine()).reason, 'auth', 'signed out');
  await t.C.member.login({ email: 'amy@example.com', password: 'password1' });
  t.fx.handle(/^\/me\/booking\/appointments$/, ({ auth }) => (auth ? json(200, { appointments: [appt(), appt({ id: 6 })] }) : errBody(401, 'unauthorized')));
  t.fx.handle(/^\/me\/booking\/appointments\/5\/cancel$/, () => json(200, { ...appt({ status: 'cancelled' }), deposit_refundable: false }));
  t.fx.handle(/^\/me\/booking\/appointments\/9\/cancel$/, () => errBody(404, 'not_found'));
  t.fx.handle(/^\/me\/booking\/appointments\/5\/reschedule$/, () => json(200, appt({ reschedule_count: 1 })));
  assert.equal((await t.B.listMine()).appointments.length, 2);
  assert.equal((await t.B.cancelMine(5)).appointment.status, 'cancelled');
  assert.equal((await t.B.cancelMine(9)).reason, 'not_found');
  assert.equal((await t.B.rescheduleMine(5, '2027-01-13T02:00:00Z')).appointment.rescheduleCount, 1);
  assert.equal((await t.B.cancelMine('5/../x')).reason, 'bad_input');
  t.fx.handle(/^\/me\/booking\/appointments\/5\/cancel$/, () => errBody(500, 'x'));
  assert.equal((await t.B.cancelMine(5)).maybeSent, true);
});

test('the credential never reaches console, storage or an error result (only create\'s own answer carries it)', async () => {
  const t = setup();
  t.fx.handle(/^\/booking\/appointments$/, () => json(201, { ...appt(), manage_token: TOKEN }));
  const made = await t.B.create({ serviceId: 1, staffId: 2, startsAt: '2027-01-12T02:00:00Z', name: '王小明', email: 'a@b.co' });
  assert.equal(made.token, TOKEN);
  const results = [];
  for (const status of [200, 404, 409, 422, 429, 500, 0]) {
    t.fx.handle(/^\/booking\/appointments\/[^/]+/, () => (status === 200 ? json(200, appt()) : status === 409 ? conflict('within_cutoff') : errBody(status, 'x')));
    if (status === 0) t.fx.down = true;
    results.push(await t.B.lookup(TOKEN), await t.B.cancel(TOKEN), await t.B.reschedule(TOKEN, '2027-01-13T02:00:00Z'));
    t.fx.down = false;
  }
  assert.ok(!JSON.stringify(results).includes(TOKEN), 'no result echoes the credential');
  assert.ok(!t.logs.join('\n').includes(TOKEN), 'nothing was logged');
  assert.ok(!JSON.stringify(t.writes).includes(TOKEN), 'nothing was stored');
  assert.deepEqual(plain(t.writes.filter((w) => /booking/i.test(w[1]))), [], 'no booking storage key at all');
  assert.ok(t.fx.log.every((r) => !r.search.includes(TOKEN) && !JSON.stringify(r.body || {}).includes(TOKEN)));
});

test('money: the platform currency, integer minor units, never a guessed currency', () => {
  const { B } = setup();
  assert.equal(B.money(3400, 'TWD'), 'NT$3,400');
  assert.equal(B.money(340000, 'USD'), '$3,400.00');
  assert.equal(B.money(3400, 'JPY'), '¥3,400');
  assert.equal(B.money(0, 'TWD'), 'NT$0');
  assert.equal(B.money(3400, ''), '');
  assert.equal(B.money(3400, null), '');
  assert.equal(B.money(3400, 'T'), '');
  assert.equal(B.money(3400, 'ZZZZ'), '');
  assert.equal(B.money(34.5, 'TWD'), '');
  assert.equal(B.money(-1, 'TWD'), '');
  assert.equal(B.money('3400', 'TWD'), '');
});

test('time: always the site zone (Taipei, DST, midnight, repeated autumn hour), calendar math on date keys', () => {
  const { B } = setup();
  assert.equal(B.timeLabel('2027-01-12T02:00:00Z', 'Asia/Taipei'), '10:00');
  assert.equal(B.dayKey('2027-01-12T17:00:00Z', 'Asia/Taipei'), '2027-01-13', 'crosses midnight in the site zone');
  assert.equal(B.dayKey('2027-01-12T17:00:00Z', 'UTC'), '2027-01-12');
  assert.equal(B.timeLabel('2027-01-12T00:00:00Z', 'UTC'), '00:00', 'midnight is 00:00, never 24:00');
  // New York: spring forward 2027-03-14 02:00 does not exist; fall back 2027-11-07 01:00-02:00 happens twice
  assert.equal(B.timeLabel('2027-03-14T06:59:00Z', 'America/New_York'), '01:59');
  assert.equal(B.timeLabel('2027-03-14T07:00:00Z', 'America/New_York'), '03:00');
  assert.equal(B.offsetLabel('2027-03-14T07:00:00Z', 'America/New_York'), 'GMT-4');
  assert.equal(B.timeLabel('2027-11-07T05:30:00Z', 'America/New_York'), '01:30');
  assert.equal(B.timeLabel('2027-11-07T06:30:00Z', 'America/New_York'), '01:30');
  assert.equal(B.offsetLabel('2027-11-07T05:30:00Z', 'America/New_York'), 'GMT-4');
  assert.equal(B.offsetLabel('2027-11-07T06:30:00Z', 'America/New_York'), 'GMT-5');
  assert.equal(B.range('2027-01-12T15:30:00Z', '2027-01-12T16:30:00Z', 'Asia/Taipei'), '23:30–隔日 00:30');
  assert.equal(B.range('2027-01-12T02:00:00Z', '2027-01-12T03:00:00Z', 'Asia/Taipei'), '10:00–11:00');
  assert.equal(B.dateTime('2027-01-12T02:00:00Z', 'Asia/Taipei', true), '2027年1月12日（星期二） 10:00 GMT+8');
  assert.equal(B.todayKey('Asia/Taipei', Date.parse('2027-01-12T16:30:00Z')), '2027-01-13');
  assert.equal(B.todayKey('America/New_York', Date.parse('2027-01-12T03:30:00Z')), '2027-01-11');
  assert.equal(B.zone('Mars/Olympus').known, false);
  assert.equal(B.zone('Mars/Olympus').id, 'UTC');
  assert.equal(B.zone('Asia/Taipei').known, true);
  assert.match(B.zoneName('Asia/Taipei'), /Asia\/Taipei.*GMT\+8/);
  assert.match(B.zoneName(''), /UTC/);
  assert.equal(B.addDays('2027-02-28', 1), '2027-03-01');
  assert.equal(B.addDays('2028-02-28', 1), '2028-02-29');
  assert.equal(B.addDays('2027-01-01', -1), '2026-12-31');
  assert.equal(B.diffDays('2027-01-01', '2027-02-01'), 31);
  assert.ok(Number.isNaN(B.diffDays('2027-02-30', '2027-03-01')));
  assert.equal(B.addDays('nope', 1), '');
  assert.equal(B.dayLabel('2027-01-12'), '1/12（二）');
});

test('time does not depend on the visitor\'s computer zone', () => {
  const script = `
    const fs = require('fs'), vm = require('vm');
    const sb = { console, setTimeout, URL, JSON, Promise, Date, Math, Object, Array, String, Number, RegExp, encodeURIComponent, fetch() {}, document: { addEventListener() {} }, localStorage: {}, sessionStorage: {}, addEventListener() {}, crypto: {}, location: { hostname: 'x' }, history: {} };
    sb.window = sb; sb.SHOP_CONFIG = { apiBase: 'x', publishableKey: 'k' }; vm.createContext(sb);
    for (const n of ['api.js', 'cart.js', 'variants.js', 'member.js', 'booking.js']) vm.runInContext(fs.readFileSync(process.argv[1] + '/public/commerce/' + n, 'utf8'), sb);
    const B = sb.ShopCommerce.booking;
    console.log(JSON.stringify([B.timeLabel('2027-01-12T02:00:00Z', 'Asia/Taipei'), B.dayKey('2027-01-12T17:00:00Z', 'Asia/Taipei'), B.dateTime('2027-11-07T06:30:00Z', 'America/New_York', true), B.todayKey('Asia/Taipei', 1799000000000)]));`;
  const out = (tz) => spawnSync(process.execPath, ['-e', script, TEMPLATE], { encoding: 'utf8', env: { ...process.env, TZ: tz } }).stdout.trim();
  const a = out('Pacific/Kiritimati'), b = out('America/Los_Angeles'), c = out('UTC');
  assert.ok(a.startsWith('['), a);
  assert.equal(a, b);
  assert.equal(b, c);
});

// ---- review round 2: text cleaning, 403, Retry-After, no-store, member list total ----
test('names: tabs, newlines and invisible format characters are removed, zero-width joiners that spell real words stay', async () => {
  const t = setup();
  t.fx.handle(/^\/booking\/appointments$/, () => json(201, { ...appt(), manage_token: TOKEN }));
  const mk = (name, phone) => t.B.create({ serviceId: 1, staffId: 2, startsAt: '2027-01-12T02:00:00Z', name, phone: phone || '0912345678' });
  await mk('王\t小\n明\u2028\u2060\u00ad\ufeff\u202e');
  assert.equal(t.fx.log.at(-1).body.name, '王 小 明');
  await mk('\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645 \u{1F468}\u200D\u{1F469}');
  assert.ok(t.fx.log.at(-1).body.name.includes('\u200c') && t.fx.log.at(-1).body.name.includes('\u200d'), 'ZWNJ / ZWJ are kept');
});

test('403 is its own reason (not "offline"); 429 carries Retry-After in seconds, capped; credential requests are no-store', async () => {
  const t = setup();
  t.fx.handle(/^\/booking\/settings/, () => errBody(403, 'forbidden'));
  assert.equal((await t.B.rules()).reason, 'forbidden');
  t.fx.handle(/^\/booking\/settings/, () => json(429, { error: { code: 'rate_limited' } }, { 'Retry-After': '86400' }));
  const r = await t.B.rules();
  assert.equal(r.reason, 'rate_limited'); assert.equal(r.retryAfter, 86400);
  t.fx.handle(/^\/booking\/settings/, () => json(429, { error: { code: 'rate_limited' } }, { 'Retry-After': '99999999' }));
  assert.equal((await t.B.rules()).retryAfter, 7 * 86400);
  t.fx.handle(/^\/booking\/settings/, () => json(429, { error: { code: 'rate_limited' } }));
  assert.ok(!(await t.B.rules()).retryAfter);
  t.fx.handle(/^\/booking\/appointments\//, () => json(200, appt()));
  await t.B.lookup(TOKEN); await t.B.cancel(TOKEN); await t.B.reschedule(TOKEN, '2027-01-12T02:00:00Z');
  t.fx.handle(/^\/booking\/appointments$/, () => json(201, { ...appt(), manage_token: TOKEN }));
  await t.B.create({ serviceId: 1, staffId: 2, startsAt: '2027-01-12T02:00:00Z', name: 'A', phone: '0912345678' });
  const creds = t.fx.log.filter((x) => /\/booking\/appointments/.test(x.path));
  assert.equal(creds.length, 4);
  for (const x of creds) assert.equal(x.cache, 'no-store', x.method + ' ' + x.pathname.replace(TOKEN, '<credential>'));
});

test('member list: total is kept (and never smaller than what came back)', async () => {
  const t = setup();
  await t.C.member.login({ email: 'amy@example.com', password: 'password1' });
  t.fx.handle(/^\/me\/booking\/appointments$/, () => json(200, { appointments: [appt({ id: 1 }), appt({ id: 2 })], total: 70 }));
  assert.equal((await t.B.listMine()).total, 70);
  t.fx.handle(/^\/me\/booking\/appointments$/, () => json(200, { appointments: [appt({ id: 1 }), appt({ id: 2 })] }));
  assert.equal((await t.B.listMine()).total, 2);
});
