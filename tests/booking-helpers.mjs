// Shared by tests/booking.test.mjs (core) and tests/booking-ui.test.mjs (screens): a fake platform and a sandbox that runs the real
// storefront scripts (public/commerce/*.js, content.js and optionally app.js) with a tiny fake DOM. No dependencies.
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { TEMPLATE } from './helpers.mjs';

export const PK = 'pk_testkey123456';
export const json = (status, data, headers = {}) => ({ status, json: () => (data === null ? Promise.reject(new Error('no body')) : Promise.resolve(data)), headers: { get: (k) => headers[k] ?? headers[k.toLowerCase()] ?? null } });
export const errBody = (status, code, extra = {}) => json(status, { error: { code, message: code, ...extra } });
export const conflict = (code) => errBody(409, 'conflict', { details: { code } });

export function appt(over = {}) {
  return {
    id: 5, service_id: 1, service_name: '深層保濕護理', staff_id: 2, staff_name: '林美玲', starts_at: '2099-01-13T02:00:00Z', ends_at: '2099-01-13T03:00:00Z',   // always ahead: a past one has no buttons
    status: 'confirmed', contact_name: '王小明', price_minor: 1800, deposit_minor: 0, deposit_status: 'none', currency: 'TWD', pending_expires_at: null,
    cancelled_by: null, reschedule_count: 0, created_at: '2027-01-01T00:00:00Z', ...over
  };
}
export const RULES = {
  accepting: true, auto_confirm: true, min_notice_minutes: 60, max_advance_days: 60, slot_step_minutes: 60, cancel_cutoff_hours: 24,
  reschedule_cutoff_hours: 24, max_reschedules: 2, deposit_refundable: false, policy_text: '取消與改期說明', timezone: 'Asia/Taipei'
};

/** A programmable fake platform. fx.log has every request; fx.handle(re, fn) adds a route (later routes win). */
export function platform() {
  const fx = { log: [], routes: [], down: false };
  fx.handle = (re, fn) => { fx.routes.unshift([re, fn]); return fx; };
  fx.fetch = (url, init = {}) => {
    const u = new URL(url), p = u.pathname.replace('/api/v1/site', '') + u.search;
    const body = init.body ? JSON.parse(init.body) : undefined;
    const headers = init.headers || {};
    fx.log.push({ method: init.method || 'GET', path: p, pathname: u.pathname, search: u.search, url, body, auth: headers.Authorization, headers, cache: init.cache });
    if (fx.down) return Promise.reject(new Error('offline'));
    // fx.macrotask: answers arrive in a later task, like a real network (a browser event queued meanwhile, e.g. hashchange, runs first)
    const later = (v) => (fx.macrotask ? new Promise((r) => setTimeout(() => r(v), 0)) : Promise.resolve(v));
    for (const [re, fn] of fx.routes) { const m = re.exec(p); if (m) return later(fn({ m, body, init, auth: headers.Authorization, u })); }
    return later(json(404, { error: { code: 'not_found' } }));
  };
  fx.count = (re) => fx.log.filter((r) => re.test(r.path)).length;
  return fx;
}

/** Default routes for a healthy booking platform (rules, services, staff, no slots). */
export function healthy(fx, over = {}) {
  fx.handle(/^\/booking\/settings/, () => json(200, { ...RULES, ...(over.rules || {}) }));
  fx.handle(/^\/booking\/services/, () => json(200, { services: over.services || [
    { id: 1, name: '深層保濕護理', description: '約 60 分鐘', duration_minutes: 60, buffer_minutes: 0, price_minor: 1800, deposit_minor: 500, currency: 'TWD', active: true, sort_order: 1 }
  ] }));
  fx.handle(/^\/booking\/staff/, () => json(200, { staff: over.staff || [{ id: 2, name: '林美玲', bio: '資深' }] }));
  fx.handle(/^\/products/, () => json(200, { products: [], total: 0 }));
  fx.handle(/^\/shipping-methods/, () => json(200, { shipping_methods: [] }));
  fx.handle(/^\/categories/, () => json(200, { categories: [] }));
  return fx;
}

export function memberRoutes(fx, email = 'amy@example.com') {
  fx.handle(/^\/auth\/login/, () => json(200, { access_token: 'acc_1', refresh_token: 'ref_1', token_type: 'Bearer', expires_in: 900 }));
  fx.handle(/^\/me$/, () => json(200, { id: 7, email }));
  return fx;
}

const CORE = ['api.js', 'cart.js', 'variants.js', 'member.js', 'booking.js', 'content-allowlist.js', 'content.js', 'checkout.js'];

export function sandbox({ fx, scripts = CORE, app = false, storage = {}, root = TEMPLATE, now = null, config = {}, early = '', kept = {}, entry = null } = {}) {
  // `storage` may be a Map that several sandboxes share, like the tabs of one browser: the others get a `storage` event. store.fail = 'write'
  // (full) or 'all' (blocked) makes localStorage throw.
  const store = storage instanceof Map ? storage : new Map(Object.entries(storage));
  const session = new Map(Object.entries(kept));   // kept / entry: the sessionStorage and history.state this page load finds
  const tabs = (store.tabs ||= new Set()), self = { on: (e) => (listeners.storage || []).forEach((f) => f(e)) };
  tabs.add(self);
  const others = (key, newValue) => { for (const t of tabs) if (t !== self) setTimeout(() => tabs.has(t) && t.on({ key, newValue }), 0); };
  const may = (write) => { if (store.fail === 'all' || (write && store.fail)) throw new Error('storage'); };
  const writes = [];
  const logs = [];
  const cap = (k) => (...a) => { logs.push(k + ' ' + a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')); };
  const listeners = {}, docListeners = {};
  const appEl = { innerHTML: '', listeners: {}, addEventListener(t, f) { (this.listeners[t] ||= []).push(f); }, querySelector: () => null, querySelectorAll: () => [] };
  const live = { textContent: '' };
  // Like a browser: changing the hash fires `hashchange` (asynchronously); history.replaceState changes it silently.
  let hashV = '';
  const fireHash = () => setTimeout(() => (listeners.hashchange || []).forEach((f) => f({})), 0);
  const location = {
    href: 'http://127.0.0.1:8791/', hostname: '127.0.0.1', search: '', pathname: '/',
    get hash() { return hashV; },
    set hash(v) { v = String(v); v = v.startsWith('#') ? v : '#' + v; if (v !== hashV) { hashV = v; fireHash(); } },
    replace(h) { this.hash = h; },
    __set(v) { hashV = v; }
  };
  const replaced = [];
  // Enough of an element for the dialog the core builds (it lives in body, outside #app). A disabled button gets no click, like in a browser.
  const element = (tag) => ({
    tag, children: [], attrs: {}, on: {}, value: '', open: false, disabled: false,
    appendChild(c) { c.parent = this; this.children.push(c); return c; },
    remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); },
    setAttribute(k, v) { this.attrs[k] = v; },
    addEventListener(t, f) { (this.on[t] ||= []).push(f); },
    fire(t) { const e = { prevented: false, preventDefault() { this.prevented = true; } }; if (!(t === 'click' && this.disabled)) (this.on[t] || []).forEach((f) => f(e)); return e; },
    showModal() { this.open = true; }, close() { this.open = false; this.fire('close'); }, focus() { sb.document.activeElement = this; }, submit() {},
    all(cls) { return this.children.flatMap((c) => [...(String(c.className || '').split(' ').includes(cls) ? [c] : []), ...c.all(cls)]); }
  });
  const body = element('body');
  const sb = {
    console: { log: cap('log'), warn: cap('warn'), error: cap('error'), info: cap('info'), debug: cap('debug') },
    setTimeout, clearTimeout, URL, URLSearchParams, JSON, Promise, Date, Math, Object, Array, String, Number, RegExp, encodeURIComponent, decodeURIComponent, encodeURI, Error, parseInt, isFinite,
    fetch: (u, i) => fx.fetch(u, i),
    localStorage: { getItem: (k) => { may(); return store.has(k) ? store.get(k) : null; }, setItem: (k, v) => { may(true); writes.push(['local', k, String(v)]); store.set(k, String(v)); others(k, String(v)); }, removeItem: (k) => { may(); if (store.delete(k)) others(k, null); } },
    sessionStorage: { getItem: (k) => (session.has(k) ? session.get(k) : null), setItem: (k, v) => { writes.push(['session', k, String(v)]); session.set(k, String(v)); }, removeItem: (k) => { session.delete(k); } },
    document: {
      createElement: element, body, visibilityState: 'visible', activeElement: null,
      addEventListener(t, f) { (docListeners[t] ||= []).push(f); },
      getElementById: (id) => (id === 'app' ? appEl : id === 'live' ? live : null),
      documentElement: { style: { setProperty() {} } }
    },
    crypto: {}, location, history: { state: entry, replaceState(s, t, url) { this.state = s; if (url === undefined) return; replaced.push(String(url)); const i = String(url).indexOf('#'); location.__set(i >= 0 ? String(url).slice(i) : ''); } },
    DOMParser: class { parseFromString() { return { body: { childNodes: [] } }; } },
    addEventListener(t, f) { (listeners[t] ||= []).push(f); },
    removeEventListener(t, f) { listeners[t] = (listeners[t] || []).filter((g) => g !== f); },
    innerWidth: 1280, scrollTo() {}, SHOP_CONFIG: { apiBase: 'https://api.example.test', publishableKey: PK, showPrices: true, featuredCategory: 'x', ...config },
    navigator: {}
  };
  let T = now ? Date.parse(now) : 0;   // `now` freezes the clock; sb.__setNow(iso) moves it
  if (now) { const RD = Date; sb.Date = class extends RD { constructor(...a) { if (a.length) super(...a); else super(T); } static now() { return T; } }; sb.__setNow = (v) => { T = Date.parse(v); }; }
  if (early) location.__set(early);   // the address the page was opened with, already there when the core scripts load
  sb.window = sb;
  vm.createContext(sb);
  for (const n of scripts) vm.runInContext(readFileSync(path.join(root, 'public/commerce', n), 'utf8'), sb, { filename: n });
  if (app) {
    vm.runInContext(readFileSync(path.join(root, 'public/content.js'), 'utf8'), sb, { filename: 'content.js' });
    vm.runInContext(readFileSync(path.join(root, 'public/app.js'), 'utf8'), sb, { filename: 'app.js' });
  }
  const html = () => appEl.innerHTML;
  const L = (t) => appEl.listeners[t] || [];
  // fake targets for the delegated listeners in app.js
  const target = (attrs, extra = {}) => { const el = { dataset: attrs, getAttribute: (n) => (n === 'href' ? attrs.href || null : null), ...extra }; return { closest: () => el }; };
  const ui = {
    html, text: () => html().replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' '),
    click(act, a) { const e = { target: target({ act, ...(a !== undefined ? { a: String(a) } : {}) }), preventDefault() {} }; L('click').forEach((f) => f(e)); },
    submit(name) { const e = { target: target({ submit: name }), preventDefault() {} }; L('submit').forEach((f) => f(e)); },
    input(act, value, extra = {}) { const e = { target: target({ act }, { type: extra.type || 'text', value, checked: !!extra.checked }) }; L('input').forEach((f) => f(e)); },
    hash(h) { location.hash = h; },
    flush: async (n = 8) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); },
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    beforeUnload() { const e = { prevented: false, preventDefault() { this.prevented = true; }, returnValue: undefined }; (listeners.beforeunload || []).forEach((f) => f(e)); return e; }
  };
  const docFire = (t) => (docListeners[t] || []).forEach((f) => f({}));
  return { sb, docFire, fire: (t, e = {}) => (listeners[t] || []).forEach((f) => f(e)), close: () => tabs.delete(self), thaw: () => tabs.add(self), C: sb.ShopCommerce, store, session, writes, logs, ui, location, replaced, live, appEl, fx, body };
}

/** Boot app.js against the fake platform and wait for the first paint. */
export async function bootApp(fx, opts = {}) {
  const s = sandbox({ fx, app: true, ...opts });
  if (opts.hash !== undefined) s.location.__set(opts.hash);
  for (let i = 0; i < 80 && !s.ui.html(); i++) await s.ui.sleep(20);   // first paint waits at most 600 ms for the content request
  await s.ui.flush();
  return s;
}
