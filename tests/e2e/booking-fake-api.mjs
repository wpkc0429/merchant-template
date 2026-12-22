// A small fake platform for the booking screens: serves public/ and the booking + member endpoints on 127.0.0.1, following the
// published API contract. For browser checks only (no database, no Docker). Scenarios are switched with POST /__set {json}.
//   node tests/e2e/booking-fake-api.mjs [port]      (default 8791)
// Sends the CSP from public/_headers (with its placeholder origins) so a script that breaks the policy fails here too.
import http from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../public');
const PORT = Number(process.argv[2] || 8791);

const defaults = () => ({
  tz: 'Asia/Taipei', rulesStatus: 200, accepting: true, autoConfirm: true, noServices: false, noSlots: false, pageSize: 1500,
  failCreate: '', failAction: '', currency: 'TWD', depositService: true, latencyMs: 0, today: '', retryAfter: 0
});
let S = defaults();
let appts = new Map();      // token -> appointment
let mine = [];              // the signed-in member's bookings
let nextId = 100;
const log = [];             // requests (method, path without the credential)

const services = () => S.noServices ? [] : [
  { id: 1, name: '深層保濕護理', description: '約 60 分鐘的臉部護理。\n含基礎清潔與保濕敷膜。', duration_minutes: 60, buffer_minutes: 0, price_minor: 1800, deposit_minor: S.depositService ? 500 : 0, currency: S.currency, active: true, sort_order: 1 },
  { id: 2, name: '肩頸舒壓按摩', description: '30 分鐘的局部按摩。', duration_minutes: 30, buffer_minutes: 0, price_minor: 900, deposit_minor: 0, currency: S.currency, active: true, sort_order: 2 }
];
const staff = [{ id: 1, name: '林美玲', bio: '資深美容師，專長敏感肌護理。' }, { id: 2, name: '陳大文', bio: '' }];

// local wall time in a zone -> UTC ms (the first one when the time repeats; null when it does not exist)
function offsetAt(ms, tz) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const p = Object.fromEntries(f.formatToParts(new Date(ms)).filter((x) => x.type !== 'literal').map((x) => [x.type, +x.value]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - ms;
}
function localToUtc(y, m, d, hh, mm, tz) {
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  for (const off of [offsetAt(guess - 12 * 3600e3, tz), offsetAt(guess + 12 * 3600e3, tz)]) {
    const t = guess - off;
    if (offsetAt(t, tz) === off) {
      const p = new Date(t + off);
      if (p.getUTCHours() === hh && p.getUTCMinutes() === mm) return t;
    }
  }
  return null;
}
const todayKey = () => S.today || new Intl.DateTimeFormat('en-CA', { timeZone: S.tz }).format(new Date());
const addDays = (k, n) => new Date(Date.parse(k + 'T00:00:00Z') + n * 86400e3).toISOString().slice(0, 10);

function allSlots(serviceId, staffId, from, to) {
  const dur = (services().find((s) => s.id === serviceId) || { duration_minutes: 60 }).duration_minutes;
  const out = [];
  const people = staffId ? [staffId] : staff.map((s) => s.id);
  for (let k = from; k <= to; k = addDays(k, 1)) {
    const [y, m, d] = k.split('-').map(Number);
    const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    if (dow === 0) continue;   // closed on Sundays
    for (const pid of people) {
      for (let mins = 10 * 60; mins + dur <= 18 * 60; mins += 60) {
        if (pid === 2 && mins >= 14 * 60) continue;   // the second person works mornings only
        const t = localToUtc(y, m, d, Math.floor(mins / 60), mins % 60, S.tz);
        if (t === null || t < Date.now() + 3600e3) continue;
        const iso = new Date(t).toISOString().replace('.000Z', 'Z');
        const taken = [...appts.values(), ...mine].some((a) => a.staff_id === pid && a.status !== 'cancelled' && a.starts_at === iso);
        if (!taken) out.push({ staff_id: pid, starts_at: iso, ends_at: new Date(t + dur * 60e3).toISOString().replace('.000Z', 'Z') });
      }
    }
  }
  return out.sort((a, b) => a.starts_at.localeCompare(b.starts_at) || a.staff_id - b.staff_id);
}

const publicAppt = (a) => { const { manage_token, ...r } = a; return r; };
function makeAppt(body) {
  const svc = services().find((s) => s.id === body.service_id);
  const stf = staff.find((s) => s.id === body.staff_id);
  const dur = svc ? svc.duration_minutes : 60;
  const status = svc && svc.deposit_minor > 0 ? 'awaiting_payment' : (S.autoConfirm ? 'confirmed' : 'pending');
  return {
    id: nextId++, service_id: body.service_id, service_name: svc ? svc.name : '', staff_id: body.staff_id, staff_name: stf ? stf.name : '',
    starts_at: body.starts_at, ends_at: new Date(Date.parse(body.starts_at) + dur * 60e3).toISOString().replace('.000Z', 'Z'),
    status, contact_name: body.name, price_minor: svc ? svc.price_minor : 0, deposit_minor: svc ? svc.deposit_minor : 0,
    deposit_status: svc && svc.deposit_minor > 0 ? 'pending' : 'none', currency: S.currency,
    pending_expires_at: status === 'confirmed' ? null : new Date(Date.now() + 24 * 3600e3).toISOString().replace(/\.\d+Z$/, 'Z'),
    cancelled_by: null, reschedule_count: 0, created_at: new Date().toISOString().replace(/\.\d+Z$/, 'Z')
  };
}
const err = (res, status, code, extra = {}, headers = {}) => send(res, status, { error: { code, message: code, ...extra } }, headers);
function send(res, status, data, headers = {}) {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(data === null ? '' : JSON.stringify(data));
}
const body = (req) => new Promise((ok) => { let s = ''; req.on('data', (c) => { s += c; }); req.on('end', () => { try { ok(s ? JSON.parse(s) : {}); } catch { ok({}); } }); });
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png' };
// frame-ancestors is dropped here only so /__frame can show the page at a chosen viewport width; every other directive is kept.
const csp = ((readFileSync(path.join(ROOT, '_headers'), 'utf8').match(/Content-Security-Policy: (.*)/) || [])[1] || '').replace("frame-ancestors 'none'; ", '');
// Screenshots only: the storefront's dark values are reserved (not enabled), so "dark" swaps the :root tokens from outside to show the booking
// screens follow the tokens. It is not a shipped dark mode.
const DARK = ':root{--paper:#121214;--ink:#f2f2f4;--ink-soft:#d0d0d4;--muted:#a8a8ae;--muted-2:#a8a8ae;--muted-3:#a8a8ae;--muted-4:#a8a8ae;--muted-5:#a8a8ae;--accent:#8fb4dd;--placeholder:#2a2a2e;--band:rgba(60,60,66,.8);--error:#ff8a80;--line:rgba(242,242,244,.12);--line-5:rgba(242,242,244,.25);--line-6:rgba(242,242,244,.3);--line-7:rgba(242,242,244,.4);--line-8:rgba(242,242,244,.5)}body{background:var(--paper)}';

async function api(req, res, u) {
  const p = u.pathname.replace('/api/v1/site', '');
  log.push(`${req.method} ${p.replace(/^(\/booking\/appointments\/)[^/]+/, '$1<credential>')}${u.search}`);
  if (S.latencyMs) await new Promise((r) => setTimeout(r, S.latencyMs));
  const b = req.method === 'POST' ? await body(req) : {};
  const auth = (req.headers.authorization || '').replace('Bearer ', '');
  const member = auth === 'acc_member';
  if (p === '/auth/login') return b.password === 'password1' ? send(res, 200, { access_token: 'acc_member', refresh_token: 'ref_member', token_type: 'Bearer', expires_in: 900 }) : err(res, 401, 'unauthorized');
  if (p === '/auth/refresh') return send(res, 200, { access_token: 'acc_member', refresh_token: 'ref_member', token_type: 'Bearer', expires_in: 900 });
  if (p === '/auth/logout') return send(res, 204, null);
  if (p === '/me') return member ? send(res, 200, { id: 7, email: 'amy@example.com' }) : err(res, 401, 'unauthorized');
  if (p === '/products') return send(res, 200, { products: [], total: 0 }, { 'x-search-applied': '1' });
  if (p === '/shipping-methods') return send(res, 200, { shipping_methods: [] });
  if (p === '/categories') return send(res, 200, { categories: [] });
  if (p.startsWith('/content')) return err(res, 404, 'content_schema_not_found');
  const isBooking = p.startsWith('/booking') || p.startsWith('/me/booking');
  if (!isBooking) return err(res, 404, 'not_found');
  if (S.rulesStatus !== 200 || S.failAction === 'all5xx') return S.failAction === 'all5xx' ? err(res, 503, 'unavailable') : err(res, 404, 'not_found');
  if (p === '/booking/settings') {
    return send(res, 200, { accepting: S.accepting, auto_confirm: S.autoConfirm, min_notice_minutes: 60, max_advance_days: 60, slot_step_minutes: 60, cancel_cutoff_hours: 24, reschedule_cutoff_hours: 24, max_reschedules: 2, deposit_refundable: false, policy_text: '預約開始前 24 小時內不能自行取消或改期。\n如需變更請來電聯絡。', ...(S.tz ? { timezone: S.tz } : {}) });
  }
  // Like the real platform: while bookings are paused, only what a new booking needs answers 404; looking up, cancelling and
  // rescheduling an existing booking (credential or member) keep working.
  if (!S.accepting && (p === '/booking/services' || p === '/booking/staff' || p === '/booking/availability' || (p === '/booking/appointments' && req.method === 'POST'))) return err(res, 404, 'not_found');
  if (p === '/booking/services') return send(res, 200, { services: services() });
  if (p === '/booking/staff') return send(res, 200, { staff });
  if (p === '/booking/availability') {
    const q = u.searchParams, sid = Number(q.get('service_id')), stf = q.get('staff_id') ? Number(q.get('staff_id')) : 0;
    const from = q.get('from'), to = q.get('to');
    const span = (Date.parse(to) - Date.parse(from)) / 86400e3;
    if (!/^\d{4}-\d\d-\d\d$/.test(from || '') || !/^\d{4}-\d\d-\d\d$/.test(to || '') || span < 0 || span > (stf ? 31 : 7)) return err(res, 422, 'validation_failed', { details: [{ pointer: '/from', message: 'range' }] });
    if (S.noSlots) return send(res, 200, { slots: [], truncated: false, next_after: null });
    let slots = allSlots(sid, stf, from, to);
    const after = q.get('after');
    if (after) slots = slots.filter((s) => Date.parse(s.starts_at) > Date.parse(after));
    const truncated = slots.length > S.pageSize;
    if (truncated) slots = slots.slice(0, S.pageSize);
    return send(res, 200, { slots, truncated, next_after: truncated ? slots[slots.length - 1].starts_at : null });
  }
  if (p === '/booking/appointments' && req.method === 'POST') {
    if (S.failCreate === 'drop') { req.socket.destroy(); return; }
    if (S.failCreate === '500') return err(res, 500, 'internal');
    if (S.failCreate === '429') return err(res, 429, 'rate_limited', {}, S.retryAfter ? { 'retry-after': String(S.retryAfter) } : {});
    if (S.failCreate === '404') return err(res, 404, 'not_found');   // the service or person was removed meanwhile
    if (S.failCreate === 'slot') { S.failCreate = ''; return err(res, 409, 'conflict', { details: { code: 'slot_unavailable' } }); }
    if (S.failCreate === 'invalid') { S.failCreate = ''; return err(res, 422, 'validation_failed', { details: [{ pointer: '/name', message: 'bad' }] }); }
    if (!b.name) return err(res, 422, 'validation_failed', { details: [{ pointer: '/name', message: 'required' }] });
    if (!member && !b.email && !b.phone) return err(res, 422, 'validation_failed', { details: [{ pointer: '/email', message: 'required' }] });
    if (auth && !member) return err(res, 401, 'unauthorized');
    const taken = [...appts.values(), ...mine].some((a) => a.staff_id === b.staff_id && a.status !== 'cancelled' && a.starts_at === b.starts_at);
    if (taken) return err(res, 409, 'conflict', { details: { code: 'slot_unavailable' } });
    const a = makeAppt(b);
    if (member) { mine.push(a); return send(res, 201, { ...a, manage_token: randomBytes(32).toString('base64url') }); }
    const token = randomBytes(32).toString('base64url');
    appts.set(token, a);
    return send(res, 201, { ...a, manage_token: token });
  }
  const m = p.match(/^\/booking\/appointments\/([^/]+)(?:\/(cancel|reschedule))?$/);
  const mm = p.match(/^\/me\/booking\/appointments(?:\/(\d+)\/(cancel|reschedule))?$/);
  let a = null, which = '';
  if (m) { a = appts.get(decodeURIComponent(m[1])) || null; which = m[2] || ''; if (!a) return err(res, 404, 'not_found'); }
  else if (mm) {
    if (!member) return err(res, 401, 'unauthorized');
    if (!mm[1]) return send(res, 200, { appointments: mine.slice(0, 50), total: mine.length });
    a = mine.find((x) => String(x.id) === mm[1]) || null; which = mm[2];
    if (!a) return err(res, 404, 'not_found');
  } else return err(res, 404, 'not_found');
  if (!which) return send(res, 200, publicAppt(a));
  if (S.failAction === 'drop') { req.socket.destroy(); return; }
  if (S.failAction === '429') return err(res, 429, 'rate_limited');
  if (S.failAction === 'cutoff') return err(res, 409, 'conflict', { details: { code: 'within_cutoff' } });
  if (which === 'cancel') {
    const replay = a.status === 'cancelled';
    a.status = 'cancelled'; a.cancelled_by = 'customer';
    return send(res, 200, { ...publicAppt(a), deposit_refundable: false }, replay ? { 'Idempotency-Replayed': 'true' } : {});
  }
  if (!b.starts_at) return err(res, 422, 'validation_failed', { details: [{ pointer: '/starts_at', message: 'required' }] });
  const taken = [...appts.values(), ...mine].some((x) => x !== a && x.staff_id === a.staff_id && x.status !== 'cancelled' && x.starts_at === b.starts_at);
  if (taken) return err(res, 409, 'conflict', { details: { code: 'slot_unavailable' } });
  const dur = Date.parse(a.ends_at) - Date.parse(a.starts_at);
  a.starts_at = b.starts_at; a.ends_at = new Date(Date.parse(b.starts_at) + dur).toISOString().replace('.000Z', 'Z'); a.reschedule_count += 1;
  return send(res, 200, publicAppt(a));
}

http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  if (u.pathname === '/__set' && req.method === 'POST') { const b = await body(req); if (b.reset) { S = defaults(); appts = new Map(); mine = []; log.length = 0; } Object.assign(S, b.reset ? {} : b); if (b.set) Object.assign(S, b.set); return send(res, 200, S); }
  if (u.pathname === '/__seed' && req.method === 'POST') {
    const b = await body(req); const a = makeAppt(b); if (b.status) a.status = b.status;
    if (b.member) mine.push(a); else appts.set(b.token || 'seedtoken', a);
    return send(res, 200, a);
  }
  if (u.pathname === '/__frame') {   // screenshots: the storefront in an iframe of the given width (media queries follow the frame)
    const w = Number(u.searchParams.get('w') || 1440), h = Number(u.searchParams.get('h') || 900), k = Number(u.searchParams.get('k') || 1);
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return res.end(`<!doctype html><meta charset=utf-8><style>html,body{margin:0;overflow:hidden;background:#888}</style><body><iframe id=f src="/#${u.searchParams.get('r') || '/booking'}" style="width:${w}px;height:${h}px;border:0;transform:scale(${k});transform-origin:0 0;background:#fff"></iframe><script src="/__steps.js"></script><script src="/__frame.js?dark=${u.searchParams.get('dark') === '1' ? 1 : 0}"></script>`);
  }
  if (u.pathname === '/__steps.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); return res.end(readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'booking-frame-steps.js'))); }
  if (u.pathname === '/__frame.js') {
    res.writeHead(200, { 'content-type': 'text/javascript' });
    return res.end(u.searchParams.get('dark') === '1' ? `var f=document.getElementById('f');function d(){var r=f.contentDocument.documentElement.style,t=${JSON.stringify(DARK)}.split('}')[0].replace(':root{','').split(';');t.forEach(function(x){var i=x.indexOf(':');if(i>0)r.setProperty(x.slice(0,i).trim(),x.slice(i+1).trim());});}var done=false;function once(){if(done||!f.contentDocument||!f.contentDocument.head||!f.contentDocument.getElementById('app'))return;done=true;d();}f.addEventListener('load',once);setInterval(once,100);` : '');
  }
  if (u.pathname === '/__log') return send(res, 200, log);
  if (u.pathname.startsWith('/api/v1/site/')) return api(req, res, u).catch((e) => { console.error(e); send(res, 500, { error: { code: 'internal' } }); });
  if (u.pathname === '/config.local.js' || u.pathname === '/commerce/local-config.js' && false) { /* fallthrough to the real file */ }
  let f = path.join(ROOT, decodeURIComponent(u.pathname === '/' ? '/index.html' : u.pathname));
  if (u.pathname === '/config.local.js') { res.writeHead(200, { 'content-type': MIME['.js'] }); return res.end(`Object.assign(window.SHOP_CONFIG, { apiBase: 'http://127.0.0.1:${PORT}', publishableKey: 'pk_local_example' });`); }
  if (!f.startsWith(ROOT) || !existsSync(f)) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream', 'content-security-policy': csp, 'referrer-policy': 'strict-origin-when-cross-origin' });
  res.end(readFileSync(f));
}).listen(PORT, '127.0.0.1', () => console.log(`fake booking API + storefront on http://127.0.0.1:${PORT}/`));
