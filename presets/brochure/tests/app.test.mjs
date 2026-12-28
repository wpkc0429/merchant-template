import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import vm from 'node:vm';
import { createApp } from '../core/app.js';
import { headersFile, securityHeaders } from '../core/headers.js';
import { httpsLink, originOf, readConfig } from '../core/config.js';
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
    '/': 200, '/about': 200, '/services': 200, '/news': 200, '/contact': 200, '/news/old': 200, '/news/my-slug': 200, '/news/new': 301, '/privacy': 200,
    '/news/privacy': 404, '/old': 404, '/robots': 404, '/tax': 404, '/news/none': 404, '/none': 404, '/home': 404, '/article': 404, '/not-found': 404,
    '/news/a/b': 404, '/About': 404, '/__proto__': 404, '/constructor': 404, '/news/__proto__': 404, '/sitemap.xml': 200, '/robots.txt': 200, '/views/home.html': 404, '/%0d%0aX:1': 404,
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
  const a = (await s.request('/news/my-slug')).html;
  assert.match(a, /<title>SEO 標題｜範例公司<\/title>/);
  assert.match(a, /<meta name="description" content="SEO 說明">/);
  assert.match(a, /<link rel="canonical" href="https:\/\/www\.example\.com\/news\/my-slug">/);
  assert.match(a, /og:image" content="https:\/\/images\.example\.com\/shops\/1\/a\.webp"/);
  assert.ok(!a.includes('published_time')); // the platform only knows the last publish
  assert.match(a, /<time datetime="2026-12-02">2026 年 12 月 2 日更新<\/time>/);
  assert.match(a, /<div class="prose"><p>內文 new<\/p><\/div>/);
  assert.match((await s.request('/news/hidden')).html, /name="robots" content="noindex"/);
  assert.match((await s.request('/about')).html, /<title>關於（後台）｜範例公司<\/title>/);
  assert.match((await s.request('/')).html, /<title>範例公司<\/title>/);
});

const head = (html) => [/<title>([^<｜]*)/.exec(html)?.[1], /canonical" href="https:\/\/www\.example\.com([^"]*)/.exec(html)?.[1]];

test('every document has one URL, and routes, lists and canonical agree on it', async () => {
  const page = (key, slug) => doc(key, { type_key: 'page', title: key, seo: { slug } });
  const docs = [
    page('about', 'about-slug'), page('company', 'about'), page('p-home', 'home'), page('x1', 'article'), page('not-found', null), page('x2', 'fine'),
    doc('a', { title: 'a', seo: { slug: 'b' } }), doc('b', { title: 'b', seo: { slug: 'c' } }), doc('d2', { title: 'd2', seo: { slug: 'same' } }), doc('d1', { title: 'd1', seo: { slug: 'same' } }), doc('bad', { title: 'bad', seo: { slug: '../x' } }),
    doc('services', { title: 'services' }), // an article with a fixed page's key is still an article
  ];
  const want = { about: '/about', company: '/company', 'p-home': '/p-home', x1: '/x1', x2: '/fine', a: '/news/a', b: '/news/c', d1: '/news/same', d2: '/news/d2', bad: '/news/bad', services: '/news/services' };
  for (const order of [docs, [...docs].reverse()]) {
    const s = await site({ docs: order }).fill();
    for (const [key, path] of Object.entries(want)) assert.deepEqual(head((await s.request(path)).html), [key, path]);
    const list = [...(await s.request('/news')).html.matchAll(/<h2><a href="([^"]*)">([^<]*)/g)].map((m) => [m[2], m[1]]);
    assert.deepEqual(Object.fromEntries(list), Object.fromEntries(Object.entries(want).filter(([, p]) => p.startsWith('/news/'))));
    for (const p of ['/about-slug', '/home', '/article', '/not-found']) assert.equal((await s.request(p)).status, 404, p);
    for (const [from, to] of [['/x2', '/fine'], ['/news/b', '/news/c'], ['/news/d1', '/news/same']]) {
      const r = await s.request(from);
      assert.deepEqual([r.status, r.headers.get('location')], [301, to]);
    }
  }
});

test('a built-in type is never the content of a fixed page', async () => {
  const s = site({ docs: ['article', 'category', 'image', 'robots'].map((type_key, i) => doc(['about', 'services', 'contact', 'news'][i], { type_key, title: '不該出現' })) });
  for (const p of ['/about', '/services', '/contact', '/news']) assert.ok(!head((await s.request(p)).html)[0].includes('不該出現'), p);
});

test('the shape of the real API: a response recorded by the platform\'s own tests', async () => {
  const lines = read('tests/fixtures/site-content.txt').trim().split('\n');
  const recorded = Object.fromEntries(lines.flatMap((l, i) => (l.startsWith('GET ') ? [[l.slice(4), lines[i + 1]]] : [])));
  const respond = (path) => {
    const m = /^(\d+)\|.*?\|ETag=([^|]*)\|.*?(\{.*)$/.exec(recorded[path] ?? recorded['/api/v1/site/content/nope']);
    return new Response(m[3], { status: Number(m[1]), headers: m[2] ? { etag: m[2] } : {} });
  };
  const s = site({ api: { calls: [], fetch: async (url) => respond(new URL(url).pathname) } });
  await s.request('/');
  const about = await s.request('/about');
  assert.match(about.html, /<title>S about｜/);
  assert.match(about.html, /canonical" href="https:\/\/www\.example\.com\/about"/);
  const index = JSON.parse(s.kv.data.get('v1:index'));
  // Only "about" was recorded alone. Its version is the etag of its own response; the others are listed and wait.
  assert.deepEqual(index.docs.map((d) => [d.key, d.version]), [['about', 'ffb5b5d547c6decc']]);
  assert.deepEqual(index.pending, [{ key: 'global', type: 'global', path: '' }, { key: 'hidden', type: 'page', path: '/hidden' }, { key: 'post-1', type: 'article', path: '/news/post-1-slug' }]);
});

test('hostile content stays text in the page and in <head>', async () => {
  const bad = '</title></head><script>alert(1)</script>" onload="x';
  const s = site({ docs: [doc('x', { title: bad, content: { summary: bad, body: `<p>ok</p>${bad}`, cover_image: 'javascript:alert(1)', category: bad, tags: [bad] }, seo: { seo_title: bad, seo_description: bad, og_image_key: '"><script>1</script>' } })] });
  for (const p of ['/', '/news', '/news/x']) {
    const { html } = await s.request(p);
    assert.ok(!/<script(?! type="application\/ld\+json">)|javascript:|<\/title>[\s\S]*<\/title>| onload="x/.test(html), p);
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

test('static files: noindex for every host, taken off again for the site\'s own', () => {
  const rules = (siteUrl) => headersFile(readConfig({ ...config, siteUrl })).split('\n').filter((l) => /^(?:\/|https:)|Robots/.test(l));
  assert.deepEqual(rules('https://www.example.com'), ['/*', '  X-Robots-Tag: noindex', 'https://www.example.com/*', '  ! X-Robots-Tag']);
  assert.deepEqual(rules('http://localhost:8787'), ['/*', '  X-Robots-Tag: noindex']);
});

test('sample texts are shown on this machine only: what came through Cloudflare gets no page', async () => {
  const outside = { headers: { 'cf-ray': '8f0000000000abcd-TPE' } }, own = Object.fromEntries(Object.entries(views).map(([k, v]) => [k, v.replaceAll('套用主題後，這裡會換成主題的內容', '自己寫的')]));
  for (const sources of [views, { ...own, contact: own.contact.replace('</main>', '<p>本頁為設計示意，內容虛構</p></main>') }]) {
    const s = site({ docs, sources });
    assert.equal((await s.request('/')).status, 200);
    for (const [path, init] of [['/', {}], ['/news/old', {}], ['/_preview', {}], ['/sitemap.xml', {}], ['/', { method: 'POST' }]]) {
      const r = await s.request(path, { ...init, ...outside });
      assert.deepEqual([r.status, r.headers.get('x-robots-tag'), r.headers.get('cache-control')], [403, 'noindex, nofollow', 'no-store'], path);
      assert.match(r.html, /這個網站還沒有上線/);
    }
  }
  const s = site({ docs, sources: own });
  for (const path of ['/', '/news/old']) assert.equal((await s.request(path, outside)).status, 200, path);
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
  assert.deepEqual([undefined, '', '/media', '/a/b-c_d.e'].map((imagePath) => readConfig({ ...config, imagePath }).imagePath), ['', '', '/media', '/a/b-c_d.e']);
  for (const v of ['media', '/media/', '/', '//evil.test', '/a/../b', '/a b', '/a?x', '/"', 1]) assert.throws(() => readConfig({ ...config, imagePath: v }), /imagePath/, String(v));
});

const withContact = (over) => ({ ...config, contact: { ...config.contact, ...over } });
const LINKS = { map_url: 'https://maps.example.com/?q=台北&z=16', line_url: 'https://line.example.com/R/ti/p/@example' };

test('the map and LINE links are full https links or nothing', () => {
  for (const [k, v] of Object.entries(LINKS)) assert.equal(readConfig(withContact({ [k]: v })).site[k], v);
  for (const v of ['http://a.test/x', 'HTTPS://a.test/x', 'https:/a.test', 'https:a.test', 'https:///a.test', '//a.test/x', '/map', '#', 'a.test/x', 'javascript:alert(1)', 'data:text/html,x', 'mailto:a@a.test', 'tel:1', 'line://ti/p/x', 'https://', 'https://a', 'https://u@a.test/', 'https://u:p@a.test/', 'https://a.test/ x', ' https://a.test/', 'https://a.test/\n', 'https://a.test/\u0085', 'https://a.test\\@b.test/', 'https://a.test/"x', 'https://a.test/<x>', 'https://a.test:99999/', `https://a.test/${'a'.repeat(2048)}`, ' ', null, 0, false, {}, ['https://a.test/']]) {
    assert.equal(httpsLink(v), '', String(v));
    for (const k of Object.keys(LINKS)) assert.throws(() => readConfig(withContact({ [k]: v })), { message: `site.config.json: contact.${k} must be a full https link such as https://www.example.com/x, or empty` }, String(v));
  }
  for (const v of ['', undefined]) assert.equal(readConfig(withContact({ map_url: v, line_url: v })).site.map_url, '');
  const { contact, ...none } = config;
  assert.deepEqual([readConfig(none).site.map_url, readConfig(none).site.line_url], ['', '']);
});

test('the map and LINE buttons show when the link is set and are left out when it is not', async () => {
  const page = async (over) => {
    const app = createApp({ config: withContact(over), views, seed: null, fetch: async () => { throw new TypeError('network'); }, log() {} });
    return (await app.fetch(new Request('https://www.example.com/contact'), {}, { waitUntil() {} })).text();
  };
  const both = await page(LINKS);
  assert.ok(both.includes('<a href="https://maps.example.com/?q=台北&amp;z=16" target="_blank" rel="noopener noreferrer">'));
  assert.ok(both.includes('<a href="https://line.example.com/R/ti/p/@example" target="_blank" rel="noopener noreferrer">'));
  const one = await page({ line_url: LINKS.line_url });
  assert.ok(!one.includes('在地圖上查看') && one.includes('加入 LINE 好友'));
  assert.ok(!/在地圖上查看|LINE|target=/.test(await page({ map_url: '', line_url: '' })));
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

/** Runs public/_core/preview.js on the preview page, as far as it needs a browser. */
function previewPage(html, hash) {
  const fields = Object.fromEntries([...html.matchAll(/<input id="(\w+)"/g)].map((m) => [m[1], { value: '' }])), log = [], on = {};
  const listen = (t, fn) => { on[t] = fn; };
  const location = { hash, pathname: '/_preview' };
  const form = { querySelector: (s) => fields[s.slice(1)], submit() { log.push(['submit', location.hash, fields.token.value, fields.path.value]); }, reset() { for (const f of Object.values(fields)) f.value = ''; } };
  const window = { addEventListener: listen, location, URLSearchParams, history: { replaceState(_, __, to) { log.push(['address', to]); location.hash = ''; } }, document: { readyState: 'loading', addEventListener: listen, querySelector: () => form } };
  vm.runInNewContext(read('public/_core/preview.js'), Object.assign(window, { window }));
  return { log, on, location, fields };
}

test('a link from the admin: the code leaves the address before the page is there, then goes the way of a pasted one', async () => {
  const s = site({ docs, drafts }), { html, headers } = await s.request('/_preview');
  assert.match(html.slice(0, html.indexOf('</head>')), /<script src="\/_core\/preview\.js"><\/script>/); // in the head and not deferred
  assert.equal(headers.get('content-security-policy'), (await s.request('/about')).headers.get('content-security-policy'));
  assert.match(headers.get('content-security-policy'), /script-src 'self';/);
  assert.ok(!(await s.request('/about')).html.includes('preview.js'));
  const token = 'eyJhbGciOi.J9+/=_-.0123456789', p = previewPage(html, `#token=${encodeURIComponent(token)}&path=${encodeURIComponent('/news/old')}`);
  assert.deepEqual(p.log, [['address', '/_preview']]);
  p.on.DOMContentLoaded();
  assert.deepEqual(p.log.slice(1), [['submit', '', token, '/news/old']]);
  assert.deepEqual([p.fields.token.value, p.fields.path.value], ['', '']);
  // The same tab gets a second link.
  p.location.hash = '#token=second-token-0123456789';
  p.on.hashchange();
  assert.deepEqual(p.log.slice(2).map((l) => l[0]), ['address']);
  p.on.DOMContentLoaded();
  assert.deepEqual(p.log.at(-1), ['submit', '', 'second-token-0123456789', '']);
  // No link: nothing happens. A link without a code: only the address is cleaned.
  assert.deepEqual([previewPage(html, '').log, previewPage(html, '#x').log, previewPage(html, '#path=/about').log], [[], [['address', '/_preview']], [['address', '/_preview']]]);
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
  for (const length of ['', 'x', '-1', '1e1']) assert.equal((await post(s, { token: TOKEN }, { 'content-length': length })).status, 400, length);
  let read = 0;
  const body = new ReadableStream({ pull(c) { read++; c.enqueue(new Uint8Array(65_536)); if (read > 50) c.close(); } });
  const r = await s.request('/_preview', { method: 'POST', body, duplex: 'half', headers: { origin: 'https://www.example.com' } });
  assert.equal(r.status, 400);
  assert.ok(read <= 2, `${read} chunks read`); // refused before the body is read
});

test('a preview shows the draft and says so; other visitors keep the published text', async () => {
  const s = site({ docs, drafts });
  const p = await s.preview('/news/old');
  assert.match(p.html, /草稿標題[\s\S]*<p>草稿內文<\/p>/);
  assert.match(p.html, /class="core-preview"[\s\S]*這一頁顯示的是草稿/);
  assert.ok(!/<script(?! type="application\/ld\+json">)/.test(p.html));
  assert.equal(p.headers.get('cache-control'), 'no-store');
  assert.match(p.headers.get('x-robots-tag'), /noindex/);
  assert.match(p.html, /<meta name="robots" content="noindex">/);
  const u = await s.preview('/news/unpublished');
  assert.deepEqual([u.status, /未發佈/.test(u.html)], [200, true]);
  assert.equal((await s.request('/news/unpublished')).status, 404);
  assert.match((await s.request('/news/old')).html, /內文 old/);
});

test('a draft is shown only on the page of that document', async () => {
  const s = site({ docs, drafts: {} });
  for (const [path, draft] of [['/news/old', doc('other', { title: '別份草稿' })], ['/news/old', doc('old', { title: '別種草稿', type_key: 'page' })], ['/privacy', doc('privacy', { title: '別種草稿' })]]) {
    s.api.drafts = { [path.split('/').at(-1)]: draft };
    const r = await s.preview(path);
    assert.equal(r.status, 200);
    assert.ok(!/別份草稿|別種草稿/.test(r.html), path);
  }
  const before = s.api.calls.length;
  await s.preview(`/news/${'a'.repeat(100)}`); // a slug may be longer than any key: not worth a request
  assert.equal(s.api.calls.slice(before).filter((c) => c.path.endsWith('/preview')).length, 0);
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
    if (!['html.js', 'urls.js', 'richtext.js', 'template.js', 'pages.js', 'forms.js', 'seo.js', 'headers.js', 'config.js'].includes(f)) continue;
    const src = readFileSync(new URL(`../core/${f}`, import.meta.url), 'utf8').replace(/\/\/.*|\/\*[\s\S]*?\*\//g, '');
    assert.ok(!/\bfetch\b|\bkv\b|\benv\b|Date\.now|\bcaches\b|from '\.\/(?:api|store|app)\.js'/.test(src), f);
  }
});
