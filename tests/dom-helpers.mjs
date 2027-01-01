// #app of a booted shop as a small document, for the tests that look at focus, scroll and single elements. No dependencies.
import { MiniDocument, parseHtml } from './mini-dom.mjs';

/** #app as a small document: what render() needs to look things up, focus them and measure them. A detached element loses its focus and its scroll. */
export function domFor(t) {
  const d = new MiniDocument(), P = Object.getPrototypeOf(d.createElement('p')), dom = { scrolled: [], top: 0, next: null, quiet: true };
  const all = (n) => n.childNodes.flatMap((c) => (c.nodeType === 1 ? [c, ...all(c)] : []));
  const one = (e, s) => { const m = /^([a-z]*\d?)((?:\.[\w-]+)*)((?:\[[^\]]+\])*)$/.exec(s); if (!m) throw new Error('selector ' + s);
    return (!m[1] || e.localName === m[1]) && m[2].split('.').filter(Boolean).every((c) => e.className.split(' ').includes(c)) &&
      [...m[3].matchAll(/\[([\w-]+)(?:(\^?)="([^"]*)")?\]/g)].every(([, k, pre, v]) => e.hasAttribute(k) && (v === undefined || (pre ? e.getAttribute(k).startsWith(v) : e.getAttribute(k) === v))); };
  const hit = (e, s) => { const parts = s.split(' '); if (!one(e, parts.pop())) return false; let a = e.parentNode; while (parts.length) { while (a && !(a.nodeType === 1 && one(a, parts.at(-1)))) a = a.parentNode; if (!a) return false; parts.pop(); } return true; };
  const inside = (e) => { while (e) { if (e === root) return true; e = e.parentNode; } return false; };
  const def = (o, k, v) => Object.defineProperty(o, k, { configurable: true, ...v });
  const root = d.createElement('div'); let active = null;
  def(P, 'querySelectorAll', { value(s) { return s.split(', ').flatMap((x) => all(this).filter((e) => hit(e, x))); } });
  def(P, 'querySelector', { value(s) { return this.querySelectorAll(s)[0] || null; } });
  def(P, 'contains', { value(e) { while (e) { if (e === this) return true; e = e.parentNode; } return false; } });
  def(P, 'replaceChild', { value(n, o) { const i = this.childNodes.indexOf(o); if (n.parentNode) n.parentNode.removeChild(n); this.childNodes[i] = n; n.parentNode = this; o.parentNode = null; } });
  def(P, 'insertBefore', { value(n, o) { this.childNodes.splice(this.childNodes.indexOf(o), 0, n); n.parentNode = this; } });
  def(P, 'tagName', { get() { return this.nodeName; } }); def(P, 'attributes', { get() { return [...this.attrs].map(([name, value]) => ({ name, value })); } });
  def(P, 'dataset', { get() { return Object.fromEntries([...this.attrs].filter(([k]) => k.startsWith('data-')).map(([k, v]) => [k.slice(5), v])); } });
  def(P, 'focus', { value(o) { dom.quiet = !!(o && o.preventScroll); active = this; } });
  def(P, 'scrollWidth', { get() { return 500; } }); def(P, 'clientWidth', { get() { return 300; } });
  def(P, 'getBoundingClientRect', { value() { return { top: dom.top }; } });
  const set = (h) => { all(root).forEach((e) => { if (e.className === 'legal__wide') e.scrollLeft = 0; }); active = null; root.textContent = ''; const b = parseHtml(d, h).body; while (b.firstChild) root.appendChild(b.firstChild); if (dom.next !== null) { dom.top = dom.next; dom.next = null; } };
  let html = t.appEl.innerHTML; set(html);
  def(t.appEl, 'innerHTML', { get: () => html, set(v) { html = v; set(v); } });
  t.appEl.querySelector = (s) => root.querySelector(s); t.appEl.querySelectorAll = (s) => root.querySelectorAll(s);
  def(t.sb.document, 'activeElement', { get: () => (active && inside(active) ? active : null) });
  t.sb.document.createElement = (n) => d.createElement(n); t.sb.DOMParser = class { parseFromString(h) { return parseHtml(d, h); } };
  t.sb.scrollBy = (x, y) => dom.scrolled.push(y);
  dom.focus = (e) => { active = e; }; dom.active = () => t.sb.document.activeElement;
  return dom;
}
