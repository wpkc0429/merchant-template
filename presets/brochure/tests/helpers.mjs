import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createApp } from '../core/app.js';
import { VIEWS } from '../core/pages.js';

export const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
export const config = JSON.parse(read('site.config.json'));
export const views = Object.fromEntries(VIEWS.map((v) => [v, read(`views/${v}.html`)]));
export const TOKEN = 'preview-token-0123456789';

/** The storefront template's content.js, for "both copies answer the same" tests. */
export function storefrontContent() {
  const root = new URL('../../../public/commerce/', import.meta.url);
  const window = { ShopCommerce: { _internal: {
    allowlist: JSON.parse(readFileSync(new URL('content-allowlist.json', root), 'utf8')),
    config: { imageOrigin: 'https://images.example.com', publishableKey: 'pk_x' }, imageOrigins: {}, apiFetch: async () => ({}),
  } }, location: { href: 'https://www.example.com/' }, sessionStorage: { getItem: () => null, setItem() {} } };
  vm.runInNewContext(readFileSync(new URL('content.js', root), 'utf8'), { window, URL, JSON });
  return window.ShopCommerce.content;
}

export function doc(key, over = {}) {
  const { content, seo, ...rest } = over;
  return {
    key, type_key: 'article', title: `標題 ${key}`, schema_version: 0, published_at: '2026-12-01T02:00:00Z',
    content: { summary: `摘要 ${key}`, body: `<p>內文 ${key}</p>`, cover_image: '', category: '', tags: [], ...content }, meta: {},
    seo: { slug: null, seo_title: null, seo_description: null, og_image_key: null, noindex: false, ...seo }, ...rest,
  };
}

/** A fake platform API. `docs` and `drafts` may be changed between requests; `mode` breaks it in different ways. */
export function fakeApi(docs = [], drafts = {}) {
  const api = { docs, drafts, mode: 'ok', calls: [], failDocs: false, etagPrefix: 'e' };
  let n = 0;
  const tags = new WeakMap();
  api.etag = (d) => { if (!tags.has(d)) tags.set(d, `${api.etagPrefix}${++n}`); return tags.get(d); };
  const json = (body, status = 200, headers = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers });
  api.fetch = async (url, init) => {
    const u = new URL(url), headers = new Headers(init.headers);
    api.calls.push({ path: u.pathname, url, headers, redirect: init.redirect });
    if (api.mode === 'down') throw new TypeError('network');
    if (api.mode === 'slow') return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)));
    if (api.mode === '500') return json({ error: {} }, 500);
    if (api.mode === 'html') return json('<html>login</html>');
    if (api.mode === 'empty-body') return json('');
    if (api.mode === 'shape') return json({ documents: [{ key: 'ok', type_key: 'article', etag: '"x"' }, { key: 7 }] });
    if (api.mode === 'redirect') return new Response(null, { status: 302, headers: { Location: 'https://evil.example/' } });
    const path = u.pathname.replace('/api/v1/site/content', '');
    if (path === '') {
      const etag = `L${api.docs.map(api.etag).join('-')}`;
      if (headers.get('if-none-match') === `"${etag}"`) return new Response(null, { status: 304 });
      return json({ schema_version: 1, documents: api.docs.map((d) => ({ key: d.key, type_key: d.type_key, title: d.title, published_at: d.published_at, etag: `"${api.etag(d)}"`, seo: d.seo })) }, 200, { etag: `"${etag}"` });
    }
    const [, key, preview] = path.split('/');
    if (preview) {
      if (headers.get('x-preview-token') !== TOKEN) return json({}, 401);
      return api.drafts[key] ? json({ ...api.drafts[key], status: 0, draft_rev: 1, preview: true }) : json({}, 404);
    }
    if (api.failDocs === true || api.failDocs === key) return json({}, 500);
    const d = api.docs.find((x) => x.key === key);
    return d ? json(d, 200, { etag: `W/"${api.etag(d)}"` }) : json({}, 404);
  };
  return api;
}

/** A fake KV namespace. `fail` = 'get' | 'put' | a key prefix whose put fails. */
export function fakeKv() {
  const kv = { data: new Map(), puts: [], fail: '' };
  kv.get = async (k, type) => {
    if (kv.fail === 'get') throw new Error('KV GET failed: 429');
    const v = kv.data.get(k);
    return v === undefined ? null : type === 'json' ? JSON.parse(v) : v;
  };
  kv.put = async (k, v) => {
    if (kv.fail === 'put' || (kv.fail && k.startsWith(kv.fail))) throw new Error('KV PUT failed: 429');
    kv.puts.push(k);
    kv.data.set(k, v);
  };
  return kv;
}

/** One site: app + fake API + fake KV + clock. `get()` waits for the background work too, unless told not to. */
export function site({ docs, drafts, kv = fakeKv(), api = fakeApi(docs, drafts), seed, config: cfg = config, sources = views } = {}) {
  const s = { api, kv, time: Date.parse('2026-12-20T00:00:00Z'), logs: [] };
  s.instance = () => { s.app = createApp({ config: cfg, views: sources, seed, fetch: api.fetch, now: () => s.time, log: (m) => s.logs.push(m) }); return s; };
  s.instance();
  s.request = async (path, init = {}, settle = true) => {
    const jobs = [];
    const r = await s.app.fetch(new Request(`https://www.example.com${path}`, init), { CONTENT: kv }, { waitUntil: (p) => jobs.push(p) });
    if (settle) for (let i = 0; i < jobs.length; i++) await jobs[i];
    return { status: r.status, headers: r.headers, html: await r.text() };
  };
  s.later = () => { s.time += 61_000; return s; };
  s.preview = (path, token = TOKEN) => s.request(path, { headers: { cookie: `a=1; __Host-brochure-preview=${token}` } });
  return s;
}
