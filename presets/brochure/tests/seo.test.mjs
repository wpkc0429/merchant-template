import test from 'node:test';
import assert from 'node:assert/strict';
import { config, doc, site } from './helpers.mjs';

const ld = (html) => JSON.parse(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html)?.[1] ?? 'null');
const locs = (xml) => [...xml.matchAll(/<loc>https:\/\/www\.example\.com([^<]*)<\/loc>/g)].map((m) => m[1]);
const FIXED = ['/', '/about', '/services', '/news', '/contact'];
const rules = (text) => doc('robots', { type_key: 'robots', content: { rules: text } });

test('the sitemap has every page once, and none that is noindex or not a page', async () => {
  const s = site({ docs: [
    doc('a', { seo: { slug: 'a-slug' } }), doc('hidden', { seo: { noindex: true } }), doc('privacy', { type_key: 'page' }), doc('about', { type_key: 'page' }), doc('services', { type_key: 'page', seo: { noindex: true } }),
    doc('tax', { type_key: 'category' }), rules('x'), doc('article', { type_key: 'page' }),
  ] });
  await s.fill();
  const r = await s.request('/sitemap.xml');
  assert.deepEqual([r.status, r.headers.get('content-type')], [200, 'application/xml; charset=utf-8']);
  assert.deepEqual(locs(r.html), ['/', '/about', '/news', '/contact', '/news/a-slug', '/privacy']);
  assert.match(r.html, /<loc>https:\/\/www\.example\.com\/about<\/loc><lastmod>2026-12-01T02:00:00Z<\/lastmod>/);
  assert.match(r.html, /^<\?xml version="1\.0" encoding="UTF-8"\?>\n<urlset xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9">/);
  s.api.mode = 'down';
  assert.equal((await s.instance().later().request('/sitemap.xml')).html, r.html, 'the same while the platform is offline');
});

test('a page that is not loaded yet stays out of the sitemap: it may be noindex', async () => {
  const s = site({ docs: [doc('a'), doc('b', { seo: { noindex: true } }), doc('contact', { type_key: 'page', seo: { noindex: true } })] });
  s.api.failDocs = ['b', 'contact'];
  assert.deepEqual(locs((await s.request('/sitemap.xml')).html), ['/', '/about', '/services', '/news', '/news/a']);
});

test('robots.txt: the owner\'s rules or the default, from the snapshot', async () => {
  const MAP = '\n\nSitemap: https://www.example.com/sitemap.xml\n';
  const s = site({ docs: [doc('a', { seo: { noindex: true } })] });
  let r = await s.request('/robots.txt');
  assert.deepEqual([r.status, r.headers.get('content-type'), r.html], [200, 'text/plain; charset=utf-8', `User-agent: *\nAllow: /${MAP}`]);
  s.api.docs = [rules('User-agent: *\nDisallow: /news\n')];
  r = await s.later().request('/robots.txt');
  assert.equal(r.html, `User-agent: *\nDisallow: /news${MAP}`);
  s.api.mode = 'down';
  assert.equal((await s.instance().later().request('/robots.txt')).html, r.html);
  // There are rules, but nobody can read them: not "all is allowed".
  const t = site({ docs: [rules('User-agent: *\nDisallow: /')] });
  t.api.failDocs = true;
  assert.equal((await t.request('/robots.txt')).status, 503);
});

test('content is switched off on the platform (404), or nothing was ever loaded: both files still answer', async () => {
  for (const docs of [[], [doc('a')]]) {
    const s = site({ docs });
    if (docs.length) s.api.mode = 'down'; else s.api.fetch = async () => new Response('{}', { status: 404 });
    s.instance();
    assert.deepEqual(locs((await s.request('/sitemap.xml')).html), FIXED);
    assert.match((await s.request('/robots.txt')).html, /^User-agent: \*\nAllow: \/\n/);
  }
});

/* ---- redirects ---- */
const go = async (s, path) => { const r = await s.request(path); return [r.status, r.headers.get('location')]; };

test('a slug that changed: the old address answers with the owner\'s redirect', async () => {
  const s = site({ docs: [doc('a', { seo: { slug: 'new' } }), doc('privacy', { type_key: 'page' })] });
  s.api.redirects = { '/news/old': ['/news/new'], '/old.php': ['/about', 302], '/消息/舊': ['/news'], '/by-key': ['/news/a'], '/news/new': ['/about'] };
  assert.deepEqual(await go(s, '/news/old'), [301, '/news/new']);
  assert.deepEqual(await go(s, '/news/old?utm_source=line&x=%0d%0a'), [301, '/news/new?utm_source=line&x=%0d%0a']);
  assert.deepEqual(await go(s, '/old.php'), [302, '/about']);
  assert.deepEqual(await go(s, '/消息/舊'), [301, '/news']);
  assert.deepEqual(await go(s, '/by-key'), [301, '/news/new'], 'one step, not two');
  assert.equal((await s.request('/news/new')).status, 200, 'a page that exists is never redirected away');
  assert.deepEqual(await go(s, '/news/a?utm_source=line'), [301, '/news/new?utm_source=line']);
  assert.ok(!s.api.asked.some((c) => c.path === '/news/new' || c.path === '/news/a'));
});

test('a redirect neither leaves the site nor goes in circles, whatever the platform answers', async () => {
  const bad = ['https://evil.test/', '//evil.test', '/\\evil.test', '/%2f/evil.test', 'javascript:alert(1)', '/x\r\nSet-Cookie: a=1', '', '/from', '/two', '/gone', '/news/gone', 7, null];
  for (const to of bad) {
    const s = site({ docs: [doc('a')] });
    s.api.redirects = { '/from': [to], '/two': ['/from'] };
    const r = await s.request('/from');
    assert.deepEqual([r.status, r.headers.get('location'), r.headers.get('set-cookie')], [404, null, null], String(to));
  }
});

test('the platform is asked seldom, and never for a page this site has', async () => {
  const s = site({ docs: [doc('a')] });
  for (let i = 0; i < 3; i++) for (const p of ['/', '/news/a', '/none', '/assets/x.png']) await s.request(p);
  assert.deepEqual(s.api.asked.map((c) => c.path), ['/none', '/assets/x.png']);
  s.api.redirects = { '/none': ['/about'] };
  s.time += 299_000;
  assert.equal((await s.request('/none')).status, 404);
  s.time += 2_000;
  assert.equal((await s.request('/none')).status, 301);
  // A bot that tries addresses: a limit per minute, after which nobody says "not found" for sure.
  s.api.asked.length = 0;
  for (let i = 0; i < 40; i++) await s.request(`/wp-${i}`);
  assert.equal(s.api.asked.length, 30 - 1);
  const r = await s.request('/wp-99');
  assert.deepEqual([r.status, r.headers.get('retry-after')], [503, '60']);
  assert.match(r.html, /找不到頁面/);
  assert.equal((await s.request('//evil.test/')).status, 404);
  assert.equal((await s.request(`/${'x'.repeat(600)}`)).status, 404);
});

test('redirects while the platform is offline: known ones for five minutes, others 503 after one attempt a minute', async () => {
  const s = site({ docs: [doc('a')] });
  s.api.redirects = { '/old': ['/about'] };
  await s.request('/old');
  s.api.mode = 'down';
  s.later();
  assert.equal((await s.request('/old')).status, 301);
  const before = s.api.asked.length;
  for (const p of ['/x', '/y', '/z']) { const r = await s.request(p); assert.equal(r.status, 503); assert.match(r.html, /<meta name="robots" content="noindex">/); }
  assert.equal(s.api.asked.length, before + 1);
  s.api.mode = 'ok';
  assert.equal((await s.later().request('/x')).status, 404);
  assert.ok(!s.kv.puts.some((k) => /redirect/.test(k)));
});

/* ---- dates, structured data, share picture ---- */
test('the first publish is the date of an article; an unknown one is left out, never guessed', async () => {
  const s = site({ docs: [
    doc('first', { first_published_at: '2026-11-03T17:00:00Z', published_at: '2026-12-05T00:00:00Z' }),
    doc('null', { first_published_at: null, published_at: '2026-11-20T00:00:00Z' }), doc('none', { published_at: '2026-11-10T00:00:00Z' }), doc('odd', { first_published_at: 0, published_at: '2026-11-01T00:00:00Z' }),
  ] });
  const known = (await s.request('/news/first')).html;
  assert.match(known, /<time datetime="2026-11-04">2026 年 11 月 4 日<\/time>/);
  assert.match(known, /article:published_time" content="2026-11-03T17:00:00Z"[\s\S]*article:modified_time" content="2026-12-05T00:00:00Z"/);
  assert.deepEqual([ld(known).datePublished, ld(known).dateModified], ['2026-11-03T17:00:00Z', '2026-12-05T00:00:00Z']);
  for (const key of ['null', 'none', 'odd']) {
    const { html } = await s.request(`/news/${key}`);
    assert.ok(!/published_time|datePublished|1970|Invalid/.test(html), key);
    assert.match(html, /日更新<\/time>/);
    assert.ok(ld(html).dateModified);
  }
  assert.deepEqual([...(await s.request('/news')).html.matchAll(/<h2><a href="\/news\/([^"]*)"/g)].map((m) => m[1]), ['null', 'none', 'first', 'odd'], 'a correction does not move an old article up');
});

test('structured data and share tags of an article', async () => {
  const s = site({ docs: [doc('a', { title: '</script><script>alert(1)</script>&', content: { summary: '摘要', cover_image: 'https://images.example.com/a.webp' }, seo: { seo_title: 'S' } }), doc('p', { type_key: 'page' })] });
  const { html } = await s.request('/news/a');
  assert.ok(!html.includes('<script>alert'));
  assert.deepEqual(ld(html), {
    '@context': 'https://schema.org', '@type': 'Article', headline: '</script><script>alert(1)</script>&', description: '摘要', image: 'https://images.example.com/a.webp', mainEntityOfPage: 'https://www.example.com/news/a', inLanguage: config.lang,
    dateModified: '2026-12-01T02:00:00Z', author: { '@type': 'Organization', name: config.name, url: 'https://www.example.com/' }, publisher: { '@type': 'Organization', name: config.name, url: 'https://www.example.com/' },
  });
  assert.match(html, /twitter:card" content="summary_large_image"/);
  for (const p of ['/', '/news', '/p', '/none']) assert.equal(ld((await s.request(p)).html), null, p);
  const own = site({ config: { ...config, shareImage: '/assets/share.png' } });
  assert.match((await own.request('/about')).html, /og:image" content="https:\/\/www\.example\.com\/assets\/share\.png"/);
  assert.match((await s.request('/about')).html, /twitter:card" content="summary"/);
});

test('only the official host may be indexed', async () => {
  const s = site({ docs: [doc('a')] });
  const at = async (host, path) => (await s.app.fetch(new Request(`https://${host}${path}`), { CONTENT: s.kv }, { waitUntil() {} })).headers.get('x-robots-tag');
  for (const p of ['/', '/news/a', '/none', '/sitemap.xml', '/robots.txt', '/news/a/']) {
    assert.equal(await at('www.example.com', p), null, p);
    for (const host of ['brochure-site.example.workers.dev', 'example.com', 'www.example.com:8443', '127.0.0.1:8787']) assert.equal(await at(host, p), 'noindex', host + p);
  }
  assert.equal(await at('www.example.com', '/_preview'), 'noindex, nofollow');
  assert.equal(await at('other.example', '/_preview'), 'noindex, nofollow');
});
