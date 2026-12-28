// Runs public/_core/*.js under Node on a page this site really rendered: a small DOM on top of the parser in tests/mini-dom.mjs
// (template root), with what the two scripts use and nothing else.
import vm from 'node:vm';
import { El, MiniDocument, parseHtml } from '../../../tests/mini-dom.mjs';
import { read } from './helpers.mjs';

const one = (e, s) => {
  const m = /^([a-z]*)(?:#([\w-]+))?((?:\.[\w-]+)*)((?:\[[^\]]+\])*)(:not\(\[type\]\))?$/.exec(s);
  if (!m) throw new Error(`selector ${s}`);
  return (!m[1] || e.localName === m[1]) && (!m[2] || e.id === m[2]) && m[3].split('.').filter(Boolean).every((c) => e.className.split(/\s+/).includes(c))
    && [...m[4].matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)].every(([, k, v]) => (v === undefined ? e.hasAttribute(k) : e.getAttribute(k) === v)) && !(m[5] && e.hasAttribute('type'));
};
const elements = (n) => n.childNodes.flatMap((c) => (c.nodeType === 1 ? [c, ...elements(c)] : []));
const reflect = (name) => ({ get() { return this.hasAttribute(name); }, set(v) { if (v) this.setAttribute(name, ''); else this.removeAttribute(name); } });
const put = (after) => function put(...nodes) { const p = this.parentNode; for (const n of nodes) { n.parentNode?.removeChild(n); n.parentNode = p; } p.childNodes.splice(p.childNodes.indexOf(this) + after, 0, ...nodes); };

Object.defineProperties(El.prototype, {
  tagName: { get() { return this.nodeName; } }, name: { get() { return this.getAttribute('name') ?? ''; } },
  type: { get() { return this.getAttribute('type') ?? (this.localName === 'input' ? 'text' : this.localName); } },
  hidden: reflect('hidden'), required: reflect('required'), parentElement: { get() { return this.parentNode; } },
  nextElementSibling: { get() { const s = this.parentNode.childNodes.filter((c) => c.nodeType === 1); return s[s.indexOf(this) + 1] ?? null; } },
  checked: { get() { return this._checked ?? this.hasAttribute('checked'); }, set(v) { this._checked = v; } },
  options: { get() { return elements(this).filter((e) => e.localName === 'option').map((o) => o.getAttribute('value') ?? o.textContent); } },
  value: { get() { return this._value ?? (this.localName === 'select' ? this.options[0] : this.localName === 'textarea' ? this.textContent : this.getAttribute('value') ?? ''); }, set(v) { this._value = v; } },
  labels: { get() { return elements(this.ownerDocument.body).filter((l) => l.localName === 'label' && (l.getAttribute('for') === this.id && this.id || elements(l).includes(this))); } },
  dataset: { get() { return Object.fromEntries([...this.attrs].filter(([k]) => k.startsWith('data-')).map(([k, v]) => [k.slice(5), v])); } },
  elements: { get() { return elements(this).filter((e) => ['input', 'select', 'textarea', 'button', 'fieldset'].includes(e.localName)); } },
});
Object.assign(El.prototype, {
  querySelectorAll(sel) { return elements(this).filter((e) => sel.split(', ').some((s) => { const child = /^:scope > (.*)$/.exec(s); if (child) return e.parentNode === this && one(e, child[1]); const parts = s.split(' '); return one(e, parts.at(-1)) && (parts.length < 2 || e.parentNode.closest(parts[0])); })); },
  querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; },
  closest(sel) { let e = this; while (e && !one(e, sel)) e = e.parentNode; return e; },
  after: put(1), before: put(0),
  append(...n) { for (const x of n) this.appendChild(x); }, remove() { this.parentNode.removeChild(this); },
  focus() { this.ownerDocument.activeElement = this; }, scrollIntoView() {},
  addEventListener(t, fn) { ((this.on ??= {})[t] ??= []).push(fn); },
  fire(t, target = this) { const e = { target, prevented: false, preventDefault() { this.prevented = true; } }; return Promise.all((this.on?.[t] ?? []).map((f) => f(e))).then(() => e); },
});

/** Opens a rendered page and runs its scripts. `platform(url, init)` answers every request; `turnstile` is a fake of its API. */
export async function open(html, { url = 'https://www.example.com/contact', referrer = '', platform = async () => new Response(null, { status: 204 }), navigator = {}, crypto = {}, session = new Map(), turnstile, prerendering = false, timer = setTimeout } = {}) {
  const document = new MiniDocument(), sent = [], events = {};
  document.body = parseHtml(document, html.slice(html.indexOf('<body')).replace(/^<body[^>]*>/, '').replace(/<\/body>[\s\S]*/, '')).body;
  document.head = new El(document, 'head');
  Object.assign(document, { referrer, prerendering, querySelector: (s) => document.body.querySelector(s), querySelectorAll: (s) => document.body.querySelectorAll(s) });
  const listen = (t, fn) => { (events[t] ??= []).push(fn); };
  document.addEventListener = listen;
  const window = { document, navigator, crypto, URL, URLSearchParams, AbortController, setTimeout: timer, clearTimeout, location: new URL(url), addEventListener: listen,
    sessionStorage: { getItem: (k) => session.get(k) ?? null, setItem: (k, v) => session.set(k, v), removeItem: (k) => session.delete(k) },
    fetch: async (u, init) => { sent.push({ url: u, headers: init.headers, init, body: JSON.parse(init.body) }); return platform(u, init, window); } };
  window.window = window;
  vm.createContext(window);
  for (const [, name, attrs] of html.matchAll(/<script src="\/_core\/(\w+)\.js" defer([^>]*)>/g)) {
    const tag = parseHtml(document, `<i${attrs}></i>`).body.firstChild;
    document.currentScript = tag;
    vm.runInContext(read(`public/_core/${name}.js`), window);
  }
  const page = { document, window, sent, session, events, form: document.querySelector('form[data-form]') };
  for (const s of document.head.querySelectorAll('script')) page.turnstileScript = { src: s.src, load: () => { window.turnstile = turnstile; s.onload(); }, fail: () => s.onerror() };
  page.field = (n) => page.form.elements.filter((e) => e.name === n);
  page.fill = (values) => { for (const [k, v] of Object.entries(values)) { const g = page.field(k); if (g[0].type === 'checkbox') for (const b of g) b.checked = v === true || [v].flat().includes(b.value); else g[0].value = v; } };
  page.submit = () => page.form.fire('submit');
  page.status = () => document.querySelector('.core-status').textContent;
  page.errors = () => Object.fromEntries(page.form.elements.filter((e) => e.getAttribute('aria-invalid')).map((e) => {
    const holder = e.type === 'checkbox' && e.name !== 'consent' ? e.closest('fieldset') : e;
    return [e.name, holder.getAttribute('aria-describedby').split(' ').map((id) => document.getElementById(id)).find((n) => n.className.includes('b-error')).textContent];
  }));
  return page;
}
