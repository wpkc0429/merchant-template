// Shared by the unit tests that need the real storefront core scripts (public/commerce/*.js) in a vm sandbox with an in-memory localStorage.
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { TEMPLATE } from './helpers.mjs';

export function loadCore({ storage = {}, scripts = ['api.js', 'variants.js', 'cart.js', 'member.js', 'content-allowlist.js', 'content.js', 'checkout.js'] } = {}) {
  const store = new Map(Object.entries(storage));
  const sb = {
    console, setTimeout, clearTimeout, URL, URLSearchParams, JSON, Promise, Date, Math, Object, Array, String, Number, RegExp, encodeURIComponent,
    fetch: () => Promise.reject(new Error('no network')),
    localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)); }, removeItem: (k) => { store.delete(k); } },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    document: { createElement: () => ({ appendChild() {} }), body: { appendChild() {} }, visibilityState: 'visible', addEventListener() {} },
    crypto: {}, location: { href: 'http://localhost/', search: '', hash: '' }, history: { state: null, replaceState() {} },
    DOMParser: class { parseFromString() { return { body: { childNodes: [] } }; } }, addEventListener() {}
  };
  sb.window = sb; sb.SHOP_CONFIG = { apiBase: 'https://api.example.test', publishableKey: 'pk_testkey123456', showPrices: true, featuredCategory: 'x' };
  vm.createContext(sb);
  for (const n of scripts) vm.runInContext(readFileSync(path.join(TEMPLATE, 'public/commerce', n), 'utf8'), sb, { filename: n });
  return { sb, C: sb.ShopCommerce, store };
}
