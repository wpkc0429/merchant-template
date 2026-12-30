/* ============================================================
   commerce/booking.js — LOCKED COMMERCE LAYER (do not edit from design work).

   Appointment booking (storefront): rules, services, staff, availability, booking, and managing a booking with its
   management credential or as a signed-in member. The design layer owns every screen and word; this file returns plain
   data, never throws, and is the only place that talks to /site/booking/* and /site/me/booking/*.

   The management credential (`manage_token`) is a bearer key: it is only ever a function argument and a URL path segment
   of the request. It is never stored, logged, put in a query string, or copied into any result or error text.
   Results: { ok: true, ... } or { ok: false, reason, status, ... } with reason one of
     unavailable (404 on a public route: the module is off, the site is not accepting, or the key is unknown)
     not_found (404 on a credential / member route), auth (401), offline (no network or timeout), server (5xx),
     rate_limited, limit_reached (429 booking_limit_reached), invalid (400/422, `fields` maps the form fields),
     slot_taken, within_cutoff, reschedule_limit, not_active, expired, offering_gone, conflict (409 variants),
     bad_input (refused here, nothing was sent), api (anything else).
   `maybeSent` is true on a write whose outcome is unknown (no answer, timeout or 5xx): the contract has no idempotency
   key for booking, so this layer never retries a write by itself.
   Times from the platform are UTC; the helpers below show them in the SITE's time zone (IANA name from the rules), never
   in the visitor's. Money is an integer in the smallest unit of the platform-supplied currency.
   Loaded after member.js (it uses the member session) and before checkout.js (which freezes ShopCommerce).
   ============================================================ */
(function (root) {
  'use strict';
  var C = root.ShopCommerce;
  var apiFetch = C._internal.apiFetch;
  var memberAuthed = C._internal.memberAuthed;   // set by member.js; absent only if member.js did not load

  var BASE = '/api/v1/site/booking';
  var ME = '/api/v1/site/me/booking/appointments';
  var KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

  function isInt(n) { return typeof n === 'number' && isFinite(n) && Math.floor(n) === n; }
  function str(v) { return typeof v === 'string' ? v : ''; }
  function posInt(v) { return isInt(v) && v > 0 ? v : 0; }
  function nonNeg(v) { return isInt(v) && v >= 0 ? v : 0; }
  function bool(v) { return v === true; }

  /* ---------- dates: local date keys 'YYYY-MM-DD' are plain calendar arithmetic (no time zone involved) ---------- */

  function parseKey(key) {
    if (typeof key !== 'string' || !KEY_RE.test(key)) return null;
    var y = +key.slice(0, 4), m = +key.slice(5, 7), d = +key.slice(8, 10);
    var t = Date.UTC(y, m - 1, d);
    var back = new Date(t);
    if (back.getUTCFullYear() !== y || back.getUTCMonth() !== m - 1 || back.getUTCDate() !== d) return null;
    return { y: y, m: m, d: d, t: t };
  }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function keyOfUtc(t) {
    var d = new Date(t);
    return d.getUTCFullYear() + '-' + pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate());
  }
  function addDays(key, n) {
    var p = parseKey(key);
    if (!p || !isInt(n)) return '';
    return keyOfUtc(p.t + n * 86400000);
  }
  function diffDays(a, b) {   // b - a, in whole days
    var pa = parseKey(a), pb = parseKey(b);
    if (!pa || !pb) return NaN;
    return Math.round((pb.t - pa.t) / 86400000);
  }
  var WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];
  function weekdayOf(key) { var p = parseKey(key); return p ? WEEKDAYS[new Date(p.t).getUTCDay()] : ''; }
  function dayLabel(key) {   // 12/24（四）
    var p = parseKey(key);
    return p ? p.m + '/' + p.d + '（' + weekdayOf(key) + '）' : '';
  }
  function dayLabelLong(key) {   // 2026年12月24日（星期四）
    var p = parseKey(key);
    return p ? p.y + '年' + p.m + '月' + p.d + '日（星期' + weekdayOf(key) + '）' : '';
  }

  /* ---------- time zones ---------- */

  var fmtCache = {};
  function zoneOk(tz) {
    if (typeof tz !== 'string' || !tz || tz.length > 64) return false;
    try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch (e) { return false; }
  }
  // The zone to use: the site's, or 'UTC' when the platform gave none (the caller can tell, see `zone().known`).
  function zone(tz) { return zoneOk(tz) ? { id: tz, known: true } : { id: 'UTC', known: false }; }

  function formatter(tz, kind) {
    var k = tz + '|' + kind;
    if (fmtCache[k]) return fmtCache[k];
    var opts = { timeZone: tz, hourCycle: 'h23' };
    if (kind === 'parts') { opts.year = 'numeric'; opts.month = '2-digit'; opts.day = '2-digit'; opts.hour = '2-digit'; opts.minute = '2-digit'; }
    else if (kind === 'offset') { opts.timeZoneName = 'shortOffset'; opts.hour = '2-digit'; }
    else if (kind === 'name') { opts.timeZoneName = 'long'; opts.hour = '2-digit'; }
    var f;
    try { f = new Intl.DateTimeFormat(kind === 'name' ? 'zh-TW' : 'en-US', opts); } catch (e) { f = null; }
    fmtCache[k] = f;
    return f;
  }
  function partsOf(iso, tz) {
    var t = typeof iso === 'number' ? iso : Date.parse(iso);
    if (!isFinite(t)) return null;
    var f = formatter(zone(tz).id, 'parts');
    if (!f) return null;
    var out = {}, ps = f.formatToParts(new Date(t));
    for (var i = 0; i < ps.length; i++) if (ps[i].type !== 'literal') out[ps[i].type] = ps[i].value;
    if (out.hour === '24') out.hour = '00';
    return out;
  }
  function dayKey(iso, tz) { var p = partsOf(iso, tz); return p ? p.year + '-' + p.month + '-' + p.day : ''; }
  function timeLabel(iso, tz) { var p = partsOf(iso, tz); return p ? p.hour + ':' + p.minute : ''; }
  function todayKey(tz, nowMs) { return dayKey(typeof nowMs === 'number' ? nowMs : Date.now(), tz); }
  function offsetLabel(iso, tz) {   // 'GMT+8', '' when the engine cannot say
    var t = typeof iso === 'number' ? iso : Date.parse(iso);
    var f = formatter(zone(tz).id, 'offset');
    if (!f || !isFinite(t)) return '';
    var ps = f.formatToParts(new Date(t));
    for (var i = 0; i < ps.length; i++) if (ps[i].type === 'timeZoneName') return ps[i].value;
    return '';
  }
  function zoneName(tz, nowMs) {   // 台北標準時間（Asia/Taipei，GMT+8）
    var z = zone(tz), now = typeof nowMs === 'number' ? nowMs : Date.now();
    if (!z.known) return 'UTC（網站沒有提供時區）';
    var f = formatter(z.id, 'name'), long = '';
    if (f) {
      var ps = f.formatToParts(new Date(now));
      for (var i = 0; i < ps.length; i++) if (ps[i].type === 'timeZoneName') long = ps[i].value;
    }
    var off = offsetLabel(now, z.id);
    return (long ? long + '（' : '（') + z.id + (off ? '，' + off : '') + '）';
  }
  // 2026年12月24日（星期四）14:30 ; with the UTC offset appended when asked (an ambiguous or DST-edge time).
  function dateTime(iso, tz, withOffset) {
    var k = dayKey(iso, tz), tm = timeLabel(iso, tz);
    if (!k || !tm) return '';
    return dayLabelLong(k) + ' ' + tm + (withOffset ? ' ' + offsetLabel(iso, tz) : '');
  }
  // 14:30–15:30, or 23:30–隔日 00:30 when the end is on another local day.
  function range(startIso, endIso, tz) {
    var a = timeLabel(startIso, tz), b = timeLabel(endIso, tz);
    if (!a || !b) return '';
    var next = dayKey(startIso, tz) !== dayKey(endIso, tz);
    return a + '–' + (next ? '隔日 ' : '') + b;
  }

  /* ---------- money ---------- */

  // Smallest-unit integer -> text for the platform's currency. TWD, JPY, KRW and VND have no minor unit on this platform
  // (3400 is NT$3,400); every other currency uses the exponent Intl knows (USD: 340000 is US$3,400.00). '' when the amount or the
  // currency is unusable: the caller must then say the amount cannot be shown, never guess a currency.
  var NO_MINOR = { TWD: 1, JPY: 1, KRW: 1, VND: 1 };
  function money(minor, currency) {
    if (!isInt(minor) || minor < 0 || typeof currency !== 'string' || !/^[A-Za-z]{3}$/.test(currency)) return '';
    var cur = currency.toUpperCase(), exp = 0;
    try {
      exp = NO_MINOR[cur] ? 0 : new Intl.NumberFormat('en-US', { style: 'currency', currency: cur }).resolvedOptions().maximumFractionDigits;
      return new Intl.NumberFormat('en-US', { style: 'currency', currency: cur, minimumFractionDigits: exp, maximumFractionDigits: exp }).format(minor / Math.pow(10, exp));
    } catch (e) { return ''; }
  }

  /* ---------- request plumbing ---------- */

  function errOf(r) {
    var e = r && r.data && r.data.error;
    return e && typeof e === 'object' ? e : {};
  }
  function detailCode(err) { var d = err.details; return d && !Array.isArray(d) && typeof d === 'object' && typeof d.code === 'string' ? d.code : ''; }
  var FIELD_OF = { '/name': 'name', '/email': 'email', '/phone': 'phone', '/note': 'note', '/starts_at': 'starts_at', '/service_id': 'service_id', '/staff_id': 'staff_id', '/from': 'from', '/to': 'to' };
  var CONFLICT = { slot_unavailable: 'slot_taken', within_cutoff: 'within_cutoff', reschedule_limit: 'reschedule_limit', not_active: 'not_active', expired: 'expired', unavailable: 'offering_gone' };

  // Retry-After: whole seconds, or an HTTP date. -> seconds (0 when absent or unusable; at most 7 days).
  function retryAfterSeconds(v) {
    if (typeof v !== 'string' || !v.trim()) return 0;
    var t = v.trim(), n = /^\d+$/.test(t) ? parseInt(t, 10) : Math.ceil((Date.parse(t) - Date.now()) / 1000);
    return isFinite(n) && n > 0 ? Math.min(n, 7 * 86400) : 0;
  }

  // r: the apiFetch answer. notFound: the reason a 404 means on this route. write: true when the call changes something.
  function failure(r, notFound, write) {
    var s = r.status, err = errOf(r), out = { ok: false, reason: 'api', status: s };
    if (s === 0) { out.reason = 'offline'; if (write) out.maybeSent = true; }
    else if (s >= 500) { out.reason = 'server'; if (write) out.maybeSent = true; }
    else if (s === 404) out.reason = notFound;
    else if (s === 401) out.reason = 'auth';
    else if (s === 403) out.reason = err.code === 'email_not_verified' ? 'email_not_verified' : 'forbidden';   // a member who has to verify the mailbox first
    else if (s === 429) { out.reason = err.code === 'booking_limit_reached' ? 'limit_reached' : 'rate_limited'; var ra = retryAfterSeconds(r.retryAfter); if (ra > 0) out.retryAfter = ra; }
    else if (s === 409) out.reason = CONFLICT[detailCode(err)] || 'conflict';
    else if (s === 400 || s === 422) {
      out.reason = 'invalid';
      var fields = {}, d = Array.isArray(err.details) ? err.details : [];
      d.forEach(function (x) { var f = FIELD_OF[str(x && x.pointer)]; if (f) fields[f] = true; });
      out.fields = fields;
    }
    return out;
  }

  function appt(a) {
    if (!a || typeof a !== 'object' || !isInt(a.id)) return null;
    var cur = typeof a.currency === 'string' && /^[A-Za-z]{3}$/.test(a.currency) ? a.currency.toUpperCase() : '';
    return {
      id: a.id, serviceId: nonNeg(a.service_id), serviceName: str(a.service_name), staffId: nonNeg(a.staff_id), staffName: str(a.staff_name),
      startsAt: str(a.starts_at), endsAt: str(a.ends_at), status: str(a.status), contactName: str(a.contact_name),
      price: nonNeg(a.price_minor), deposit: nonNeg(a.deposit_minor), depositStatus: str(a.deposit_status), currency: cur,
      pendingExpiresAt: typeof a.pending_expires_at === 'string' ? a.pending_expires_at : '',
      cancelledBy: typeof a.cancelled_by === 'string' ? a.cancelled_by : '', rescheduleCount: nonNeg(a.reschedule_count), createdAt: str(a.created_at)
    };
  }

  function listResult(r, key, map, notFound) {
    if (r.status === 200 && r.data && Array.isArray(r.data[key])) {
      return { ok: true, items: r.data[key].map(map).filter(Boolean) };
    }
    return r.status === 200 ? { ok: false, reason: 'api', status: 200 } : failure(r, notFound || 'unavailable', false);
  }

  function named(x, key) { if (x.ok) { x[key] = x.items; delete x.items; } return x; }

  /* ---------- reads: rules, services, staff, availability ---------- */

  function rules() {
    return apiFetch(BASE + '/settings').then(function (r) {
      var d = r.data;
      if (r.status !== 200 || !d || typeof d !== 'object') return r.status === 200 ? { ok: false, reason: 'api', status: 200 } : failure(r, 'unavailable', false);
      return {
        ok: true,
        rules: {
          accepting: bool(d.accepting), autoConfirm: bool(d.auto_confirm), minNoticeMinutes: nonNeg(d.min_notice_minutes),
          maxAdvanceDays: posInt(d.max_advance_days) || 30, slotStepMinutes: nonNeg(d.slot_step_minutes),
          cancelCutoffHours: nonNeg(d.cancel_cutoff_hours), rescheduleCutoffHours: nonNeg(d.reschedule_cutoff_hours),
          maxReschedules: nonNeg(d.max_reschedules), depositRefundable: bool(d.deposit_refundable), policyText: str(d.policy_text),
          timezone: zoneOk(d.timezone) ? d.timezone : ''
        }
      };
    });
  }

  function services() {
    return apiFetch(BASE + '/services').then(function (r) {
      return named(listResult(r, 'services', function (s) {
        if (!s || typeof s !== 'object' || !posInt(s.id) || s.active === false) return null;
        return {
          id: s.id, name: str(s.name), description: str(s.description), durationMinutes: nonNeg(s.duration_minutes),
          price: nonNeg(s.price_minor), deposit: nonNeg(s.deposit_minor), currency: /^[A-Za-z]{3}$/.test(str(s.currency)) ? s.currency.toUpperCase() : ''
        };
      }, 'unavailable'), 'services');
    });
  }

  function staff(serviceId) {
    if (!posInt(serviceId)) return Promise.resolve({ ok: false, reason: 'bad_input' });
    return apiFetch(BASE + '/staff?service_id=' + serviceId).then(function (r) {
      return named(listResult(r, 'staff', function (s) {
        return s && typeof s === 'object' && posInt(s.id) ? { id: s.id, name: str(s.name), bio: str(s.bio) } : null;
      }, 'unavailable'), 'staff');
    });
  }

  // o: { serviceId, staffId? (omit = anyone), from, to (local dates in the site zone), after? }. The platform allows at most 7 days
  // without a person and 31 with one. -> { ok, slots:[{staffId, startsAt, endsAt}], truncated, nextAfter, canContinue }.
  // truncated=true means LATER slots were cut off: the list is NOT complete and must never be read as "no slots".
  function availability(o) {
    o = o || {};
    var hasStaff = o.staffId !== undefined && o.staffId !== null && o.staffId !== 0;
    var span = diffDays(o.from, o.to);
    if (!posInt(o.serviceId) || (hasStaff && !posInt(o.staffId)) || !(span >= 0) || span > (hasStaff ? 31 : 7)) return Promise.resolve({ ok: false, reason: 'bad_input' });
    if (o.after !== undefined && o.after !== null && !isFinite(Date.parse(o.after))) return Promise.resolve({ ok: false, reason: 'bad_input' });
    var qs = 'service_id=' + o.serviceId + (hasStaff ? '&staff_id=' + o.staffId : '') + '&from=' + o.from + '&to=' + o.to +
      (o.after ? '&after=' + encodeURIComponent(o.after) : '');
    return apiFetch(BASE + '/availability?' + qs).then(function (r) {
      var d = r.data;
      if (r.status !== 200 || !d || !Array.isArray(d.slots)) return r.status === 200 ? { ok: false, reason: 'api', status: 200 } : failure(r, 'unavailable', false);
      var slots = [];
      d.slots.forEach(function (s) {
        if (s && posInt(s.staff_id) && isFinite(Date.parse(s.starts_at)) && isFinite(Date.parse(s.ends_at))) {
          slots.push({ staffId: s.staff_id, startsAt: s.starts_at, endsAt: s.ends_at });
        }
      });
      var truncated = d.truncated === true;
      var next = typeof d.next_after === 'string' && isFinite(Date.parse(d.next_after)) ? d.next_after : '';
      return { ok: true, slots: slots, truncated: truncated, nextAfter: next, canContinue: truncated && !!next };
    });
  }

  /* ---------- booking ---------- */

  // Visitor text for the platform. Control characters and invisible Unicode format characters (bidi overrides, zero-width space, BOM...)
  // are dropped; U+200C and U+200D stay (they are part of real names in several scripts). A single-line field (name, email, phone) also
  // loses tabs and line breaks (they become one space); the note keeps its line breaks.
  var FORMAT_CHARS = /[\u00ad\u0600-\u0605\u061c\u06dd\u070f\u180e\u200b\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff\ufff9-\ufffb]/g;
  var CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g;
  function cleanText(v, max, multiline) {
    var t = str(v).replace(CONTROL_CHARS, '').replace(FORMAT_CHARS, '');
    t = multiline ? t.replace(/\r\n?|[\u2028\u2029]/g, '\n') : t.replace(/[\t\r\n\u2028\u2029]+/g, ' ').replace(/ {2,}/g, ' ');
    return Array.from(t).slice(0, max).join('').trim();
  }

  // o: { serviceId, staffId, startsAt, name, email?, phone?, note? }. A signed-in member books as that member (the platform uses the
  // account email). -> { ok, appointment, token } | failure. `token` is the management credential: it exists only in this answer.
  function create(o) {
    o = o || {};
    if (!posInt(o.serviceId) || !posInt(o.staffId) || !isFinite(Date.parse(o.startsAt))) return Promise.resolve({ ok: false, reason: 'bad_input' });
    var body = { service_id: o.serviceId, staff_id: o.staffId, starts_at: o.startsAt, name: cleanText(o.name, 100) };
    var email = cleanText(o.email, 254), phone = cleanText(o.phone, 30), note = cleanText(o.note, 500, true);
    if (!body.name) return Promise.resolve({ ok: false, reason: 'invalid', status: 0, fields: { name: true } });
    var member = C.member && C.member.status().signedIn && memberAuthed;
    if (!member && !email && !phone) return Promise.resolve({ ok: false, reason: 'invalid', status: 0, fields: { email: true, phone: true } });
    if (email) body.email = email;
    if (phone) body.phone = phone;
    if (note) body.note = note;
    function done(r) {
      var a = r.status === 201 && r.data && appt(r.data);
      var tok = r.status === 201 && r.data && typeof r.data.manage_token === 'string' ? r.data.manage_token : '';
      if (a) return { ok: true, appointment: a, token: tok };
      return failure(r, 'unavailable', true);
    }
    if (member) {
      return memberAuthed(BASE + '/appointments', { method: 'POST', body: body }).then(function (x) {
        if (x.reason) return x.reason === 'offline' ? { ok: false, reason: 'offline', status: 0, maybeSent: true } : { ok: false, reason: 'auth', status: 401 };
        return done(x.r);
      });
    }
    return apiFetch(BASE + '/appointments', { method: 'POST', body: body, cache: 'no-store' }).then(done);
  }

  function tokenPath(token) {
    var t = typeof token === 'string' ? token.replace(/\s+/g, '') : '';
    return t && t.length <= 512 ? encodeURIComponent(t) : '';
  }

  function oneAppt(r, extra) {
    var a = r.data && appt(r.data);
    if (r.status === 200 && a) {
      var out = { ok: true, appointment: a };
      if (extra) extra(out, r);
      return out;
    }
    return null;
  }

  function lookup(token) {
    var t = tokenPath(token);
    if (!t) return Promise.resolve({ ok: false, reason: 'bad_input' });
    return apiFetch(BASE + '/appointments/' + t, { cache: 'no-store' }).then(function (r) { return oneAppt(r) || failure(r, 'not_found', false); });
  }
  function cancelWith(r) {
    return oneAppt(r, function (out) { out.depositRefundable = r.data.deposit_refundable === true; }) || failure(r, 'not_found', true);
  }
  function cancel(token) {
    var t = tokenPath(token);
    if (!t) return Promise.resolve({ ok: false, reason: 'bad_input' });
    return apiFetch(BASE + '/appointments/' + t + '/cancel', { method: 'POST', cache: 'no-store' }).then(cancelWith);
  }
  function reschedule(token, startsAt) {
    var t = tokenPath(token);
    if (!t || !isFinite(Date.parse(startsAt))) return Promise.resolve({ ok: false, reason: 'bad_input' });
    return apiFetch(BASE + '/appointments/' + t + '/reschedule', { method: 'POST', body: { starts_at: startsAt }, cache: 'no-store' }).then(function (r) { return oneAppt(r) || failure(r, 'not_found', true); });
  }

  /* ---------- the signed-in member's own bookings ---------- */

  function viaMember(path, opts, write) {
    if (!memberAuthed) return Promise.resolve({ ok: false, reason: 'auth', status: 401 });
    return memberAuthed(path, opts).then(function (x) {
      if (x.reason) return x.reason === 'offline' ? { ok: false, reason: 'offline', status: 0, maybeSent: !!write } : { ok: false, reason: 'auth', status: 401 };
      return x.r;
    });
  }
  function listMine() {
    return viaMember(ME, {}, false).then(function (r) {
      if (r.ok === false) return r;
      var x = named(listResult(r, 'appointments', appt, 'not_found'), 'appointments');
      if (x.ok) x.total = r.data && isInt(r.data.total) && r.data.total >= x.appointments.length ? r.data.total : x.appointments.length;
      return x;
    });
  }
  function cancelMine(id) {
    if (!posInt(id)) return Promise.resolve({ ok: false, reason: 'bad_input' });
    return viaMember(ME + '/' + id + '/cancel', { method: 'POST' }, true).then(function (r) { return r.ok === false ? r : cancelWith(r); });
  }
  function rescheduleMine(id, startsAt) {
    if (!posInt(id) || !isFinite(Date.parse(startsAt))) return Promise.resolve({ ok: false, reason: 'bad_input' });
    return viaMember(ME + '/' + id + '/reschedule', { method: 'POST', body: { starts_at: startsAt } }, true).then(function (r) {
      return r.ok === false ? r : (oneAppt(r) || failure(r, 'not_found', true));
    });
  }

  C.booking = {
    rules: rules, services: services, staff: staff, availability: availability,
    create: create, lookup: lookup, cancel: cancel, reschedule: reschedule,
    listMine: listMine, cancelMine: cancelMine, rescheduleMine: rescheduleMine,
    // pure helpers (no network)
    money: money, zone: zone, zoneName: zoneName, dayKey: dayKey, timeLabel: timeLabel, offsetLabel: offsetLabel, todayKey: todayKey,
    dateTime: dateTime, range: range, dayLabel: dayLabel, dayLabelLong: dayLabelLong, addDays: addDays, diffDays: diffDays
  };
})(window);
