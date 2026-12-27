import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createApp } from '../core/app.js';
import { headersFile, securityHeaders } from '../core/headers.js';
import { originOf, readConfig } from '../core/config.js';
import { TOKEN, config, doc, read, site, views } from './helpers.mjs';

const docs = [
  doc('old', { published_at: '2026-10-01T00:00:00Z' }),
  doc('new', { published_at: '2026-12-01T17:00:00Z', content: { category: 'tax', tags: ['一'] }, seo: { slug: 'my-slug', seo_title: 'SEO 標題', seo_description: 'SEO 說明', og_image_key: 'shops/1/a.webp' } }),
  doc('hidden', { published_at: '2026-09-01T00:00:00Z', seo: { noindex: true } }),
  doc('tax', { type_key: 'category', title: '稅務' }),
  doc('privacy', { type_key: 'page', title: '隱私權政策' }),
  doc('robots', { type_key: 'robots' }),
  doc('about', { type_key: 'page', title: '關於（後台）' }),
];

test('routes', async () => {
  const s = site({ docs });
  for (const [path, status] of Object.entries({
    '/': 200, '/about': 200, '/services': 200, '/news': 200, '/contact': 200, '/news/old': 200, '/news/my-slug': 200, '/news/new': 200, '/privacy': 200,
    '/news/privacy': 404, '/old': 404, '/robots': 404, '/tax': 404, '/news/none': 404, '/none': 404, '/home': 404, '/article': 404, '/not-found': 404,
    '/news/a/b': 404, '/About': 404, '/__proto__': 404, '/constructor': 404, '/news/__proto__': 404, '/sitemap.xml': 404, '/views/home.html': 404, '/%0d%0aX:1': 404,
  })) assert.equal((await s.request(path)).status, status, path);
  const nf = await s.request('/none');
  assert.match(nf.html, /找不到頁面/);
  assert.match(nf.html, /<meta name="robots" content="noindex">/);
  assert.ok(!nf.html.includes('canonical'));
});

test('a trailing slash redirects inside the site only', async () => {
  const s = site({ docs });
  const r = await s.request('/news/old/');
  assert.deepEqual([r.status, r.headers.get('location')], [301, '/news/old']);
  for (const p of ['//evil.test/', '//evil.test//', '/\\evil.test/', '/a//']) {
    const x = await s.request(p);
    assert.equal(x.status, 404, p);
    assert.equal(x.headers.get('location'), null);
  }
});

test('lists, article and <head>', async () => {
  const s = site({ docs });
  const news = (await s.request('/news')).html;
  assert.deepEqual([...news.matchAll(/<h2><a href="([^"]*)"/g)].map((m) => m[1]), ['/news/my-slug', '/news/old', '/news/hidden']);
  assert.match(news, /<span>稅務<\/span>/);
  assert.match(news, /2026 年 12 月 2 日/); // 17:00 UTC is the next day in the site's time zone
  const a = (await s.request('/news/new')).html;
  assert.match(a, /<title>SEO 標題｜範例公司<\/title>/);
  assert.match(a, /<meta name="description" content="SEO 說明">/);
  assert.match(a, /<link rel="canonical" href="https:\/\/www\.example\.com\/news\/my-slug">/);
  assert.match(a, /og:image" content="https:\/\/images\.example\.com\/shops\/1\/a\.webp"/);
  assert.match(a, /<div class="prose"><p>內文 new<\/p><\/div>/);
  assert.match((await s.request('/news/hidden')).html, /name="robots" content="noindex"/);
  assert.match((await s.request('/about')).html, /<title>關於（後台）｜範例公司<\/title>/);
  assert.match((await s.request('/')).html, /<title>範例公司<\/title>/);
});

test('hostile content stays text in the page and in <head>', async () => {
  const bad = '</title></head><script>alert(1)</script>" onload="x';
  const s = site({ docs: [doc('x', { title: bad, content: { summary: bad, body: `<p>ok</p>${bad}`, cover_image: 'javascript:alert(1)', category: bad, tags: [bad] }, seo: { seo_title: bad, seo_description: bad, og_image_key: '"><script>1</script>' } })] });
  for (const p of ['/', '/news', '/news/x']) {
    const { html } = await s.request(p);
    assert.ok(!/<script|javascript:|<\/title>[\s\S]*<\/title>| onload="x/.test(html), p);
  }
});

test('every response carries the security headers; the static files get the same ones', async () => {
  const s = site({ docs });
  const want = securityHeaders(readConfig(config));
  assert.match(want['Content-Security-Policy'], /script-src 'self'; style-src 'self';/);
  assert.ok(!/unsafe|\*|https:(?!\/\/)/.test(want['Content-Security-Policy']));
  const broken = site({ docs });
  broken.kv.get = undefined; broken.app = createApp({ config, views, seed: null, fetch: async () => { throw 1; }, now: () => { throw new Error('boom'); }, log() {} });
  for (const r of [await s.request('/'), await s.request('/none'), await s.request('/news/'), await s.request('/_preview'), await s.request('/', { method: 'POST' }), await broken.request('/')]) {
    for (const [k, v] of Object.entries(want)) assert.equal(r.headers.get(k), v, `${r.status} ${k}`);
  }
  assert.equal((await broken.request('/')).status, 500);
  assert.equal(read('public/_headers'), headersFile(readConfig(config)));
});

test('methods', async () => {
  const s = site({ docs });
  for (const method of ['POST', 'PUT', 'DELETE', 'OPTIONS']) {
    const r = await s.request('/about', { method });
    assert.deepEqual([r.status, r.headers.get('allow')], [405, 'GET, HEAD']);
  }
  const h = await s.request('/about', { method: 'HEAD' });
  assert.deepEqual([h.status, h.html], [200, '']);
});

test('site.config.json values that would weaken the CSP are refused', () => {
  for (const v of ['*', 'https://*.example.com', 'https://a.test/x', 'https://a.test;script-src *', 'http://a.test', 'data:', 'https://u@a.test', 'https://a.test ', '', undefined]) {
    assert.equal(originOf(v), '', String(v));
    for (const k of ['apiOrigin', 'imageOrigin', 'siteUrl']) assert.throws(() => readConfig({ ...config, [k]: v }), new RegExp(k));
  }
  assert.equal(originOf('http://127.0.0.1:8787'), 'http://127.0.0.1:8787');
  assert.throws(() => readConfig({ ...config, publishableKey: 'secret' }), /publishableKey/);
});

/* ---- draft preview ---- */
const drafts = { old: doc('old', { title: '草稿標題', content: { body: '<p>草稿內文</p><script>x</script>' } }), unpublished: doc('unpublished', { title: '未發佈', published_at: null }) };
const post = (s, form, headers = {}) => { const body = new URLSearchParams(form).toString(); return s.request('/_preview', { method: 'POST', body, headers: { 'content-type': 'application/x-www-form-urlencoded', 'content-length': String(body.length), origin: 'https://www.example.com', ...headers } }); };

test('the preview form stores the token in a locked-down cookie and never in a URL', async () => {
  const s = site({ docs, drafts });
  const form = await s.request('/_preview');
  assert.equal(form.headers.get('cache-control'), 'no-store');
  const r = await post(s, { token: ` ${TOKEN} `, path: '/news/old' });
  assert.deepEqual([r.status, r.headers.get('location')], [303, '/news/old']);
  assert.equal(r.headers.get('set-cookie'), `__Host-brochure-preview=${TOKEN}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=600`);
  const end = await post(s, { end: '1' });
  assert.match(end.headers.get('set-cookie'), /^__Host-brochure-preview=; .*Max-Age=0$/);
});

test('the preview form refuses other sites, header injection and open redirects', async () => {
  const s = site({ docs, drafts });
  for (const origin of ['https://evil.test', 'null', '']) assert.equal((await post(s, { token: TOKEN }, { origin })).status, 400, origin);
  for (const token of ['', 'short', `${TOKEN}\r\nSet-Cookie: a=1`, `${TOKEN}; Domain=evil.test`, 'x'.repeat(3001)]) {
    const r = await post(s, { token });
    assert.deepEqual([r.status, r.headers.get('set-cookie')], [400, null], token.slice(0, 40));
  }
  for (const path of ['//evil.test', 'https://evil.test', '/\\evil.test', '/a\r\nX-Evil: 1', '/_preview?x']) {
    const r = await post(s, { token: TOKEN, path });
    assert.equal(r.headers.get('location'), '/', path);
    assert.equal(r.headers.get('x-evil'), null);
  }
  assert.equal((await post(s, { token: TOKEN, pad: 'x'.repeat(9000) })).status, 400);
});

test('a preview shows the draft and says so; other visitors keep the published text', async () => {
  const s = site({ docs, drafts });
  const p = await s.preview('/news/old');
  assert.match(p.html, /草稿標題[\s\S]*<p>草稿內文<\/p>/);
  assert.match(p.html, /class="core-preview"[\s\S]*這一頁顯示的是草稿/);
  assert.ok(!p.html.includes('<script'));
  assert.equal(p.headers.get('cache-control'), 'no-store');
  assert.match(p.headers.get('x-robots-tag'), /noindex/);
  const u = await s.preview('/news/unpublished');
  assert.deepEqual([u.status, /未發佈/.test(u.html)], [200, true]);
  assert.equal((await s.request('/news/unpublished')).status, 404);
  assert.match((await s.request('/news/old')).html, /內文 old/);
});

test('drafts never reach KV or the memory of the instance', async () => {
  const s = site({ docs, drafts });
  for (const path of ['/', '/news', '/news/old', '/news/unpublished', '/about', '/none']) await s.preview(path);
  await s.later().preview('/news/old');
  assert.ok(s.kv.puts.length > 0);
  for (const [k, v] of s.kv.data) assert.ok(!/草稿|未發佈|unpublished/.test(k + v), k);
  assert.ok(!s.kv.puts.some((k) => k.includes('draft')));
  assert.ok(!/草稿標題|未發佈/.test((await s.request('/news')).html + (await s.request('/news/old')).html));
});

test('the token goes to the platform in one header and nowhere else', async () => {
  const s = site({ docs, drafts });
  let pages = '';
  for (const path of ['/', '/news/old', '/news/unpublished', '/none']) { const r = await s.preview(path); pages += r.html + JSON.stringify([...r.headers]); }
  s.api.mode = 'down';
  pages += (await s.later().preview('/news/old')).html;
  assert.ok(!pages.includes(TOKEN));
  assert.ok(!s.logs.join().includes(TOKEN));
  assert.ok(![...s.kv.data].flat().join().includes(TOKEN));
  for (const c of s.api.calls) {
    assert.ok(c.url.startsWith('https://api.example.com/api/v1/site/content'), c.url);
    assert.ok(!c.url.includes(TOKEN));
    assert.equal(c.redirect, 'manual'); // a redirect would carry the header to another host
    assert.equal(c.headers.get('cookie'), null);
    assert.equal(c.headers.has('x-preview-token'), c.path.endsWith('/preview'));
  }
});

test('an expired or malformed token: published content with a note', async () => {
  const s = site({ docs, drafts });
  const r = await s.preview('/news/old', 'expired-token-0000');
  assert.match(r.html, /內文 old/);
  assert.match(r.html, /預覽已過期/);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.ok(!(await s.preview('/news/old', 'bad"token<x>')).html.includes('core-preview'));
});

test('the page builder touches neither network nor KV', () => {
  for (const f of readdirSync(new URL('../core/', import.meta.url))) {
    if (!['html.js', 'urls.js', 'richtext.js', 'template.js', 'pages.js', 'headers.js', 'config.js'].includes(f)) continue;
    const src = readFileSync(new URL(`../core/${f}`, import.meta.url), 'utf8').replace(/\/\/.*|\/\*[\s\S]*?\*\//g, '');
    assert.ok(!/\bfetch\b|\bkv\b|\benv\b|Date\.now|\bcaches\b|from '\.\/(?:api|store|app)\.js'/.test(src), f);
  }
});
