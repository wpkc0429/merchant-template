import test from 'node:test';
import assert from 'node:assert/strict';
import { createApi } from '../core/api.js';
import { createApp } from '../core/app.js';
import { config, doc, fakeApi, site, views } from './helpers.mjs';

const index = (kv) => JSON.parse(kv.data.get('v1:index'));
const titles = (html) => [...html.matchAll(/<h2><a href="[^"]*">([^<]*)/g)].map((m) => m[1]);
const docCalls = (s) => s.api.calls.filter((c) => c.path !== '/api/v1/site/content').length;

test('the first request fills the snapshot: documents first, the index last', async () => {
  const s = site({ docs: [doc('a'), doc('b')] });
  const r = await s.request('/news');
  assert.deepEqual(titles(r.html), ['標題 a', '標題 b']);
  assert.deepEqual(s.kv.puts.slice(0, 2).map((k) => k.replace(/:[^:]+$/, '')).sort(), ['v1:doc:a', 'v1:doc:b']);
  assert.equal(s.kv.puts.at(-1), 'v1:index');
  assert.deepEqual(index(s.kv).docs.map((d) => d.key), ['a', 'b']);
});

test('one check per minute; an unchanged list costs one request and no write', async () => {
  const s = site({ docs: [doc('a')] });
  await s.request('/news');
  const calls = s.api.calls.length, puts = s.kv.puts.length;
  for (let i = 0; i < 5; i++) await s.request('/news');
  assert.equal(s.api.calls.length, calls);
  await s.later().request('/news');
  assert.equal(s.api.calls.length, calls + 1);
  assert.match(s.api.calls.at(-1).headers.get('if-none-match'), /^"L/);
  assert.equal(s.kv.puts.length, puts);
});

test('only the changed document is fetched; a removed one disappears', async () => {
  const s = site({ docs: [doc('a'), doc('b'), doc('c')] });
  await s.request('/news');
  s.api.docs = [s.api.docs[0], doc('b', { title: '新標題' })];
  const before = docCalls(s);
  const r = await s.later().request('/news');
  assert.equal(docCalls(s), before + 1);
  assert.deepEqual(titles(r.html), ['標題 a', '新標題']);
  assert.equal((await s.request('/news/c')).status, 404);
});

test('an empty list from a healthy platform is taken at its word', async () => {
  const s = site({ docs: [doc('a')] });
  await s.request('/news');
  s.api.docs = [];
  assert.match((await s.later().request('/news')).html, /目前還沒有消息/);
  assert.deepEqual(index(s.kv).docs, []);
});

for (const mode of ['down', '500', 'html', 'empty-body', 'shape', 'redirect']) {
  test(`platform answers "${mode}": pages stay up, the snapshot stays as it was, no retry within a minute`, async () => {
    const s = site({ docs: [doc('a')] });
    await s.request('/news');
    const good = new Map(s.kv.data);
    s.api.mode = mode;
    s.instance().later(); // a new Worker instance has nothing in memory
    for (const [path, status] of [['/', 200], ['/about', 200], ['/services', 200], ['/news', 200], ['/news/a', 200], ['/contact', 200], ['/nope', mode === 'shape' ? 404 : 503]]) assert.equal((await s.request(path)).status, status, path);
    assert.match((await s.request('/news/a')).html, /內文 a/);
    assert.deepEqual(s.kv.data, good);
    assert.equal(s.api.calls.filter((c) => c.path === '/api/v1/site/content').length, 2);
    assert.ok(s.logs.some((l) => l.includes('content_check_failed')));
  });
}

test('a slow platform: the visitor waits 1.5 seconds at most and gets the snapshot', async () => {
  const s = site({ docs: [doc('a')] });
  await s.request('/news');
  s.api.mode = 'slow';
  s.instance().later();
  const t = performance.now();
  const r = await s.request('/news/a', {}, false);
  const ms = performance.now() - t;
  assert.match(r.html, /內文 a/);
  assert.ok(ms > 1300 && ms < 2500, `${ms} ms`);
  const again = performance.now();
  await s.request('/news', {}, false);
  assert.ok(performance.now() - again < 300);
});

test('one document keeps failing: the rest is updated, takedowns too, and it is not asked for again and again', async () => {
  const s = site({ docs: [doc('a'), doc('b'), doc('c')] });
  await s.request('/news');
  s.api.docs = [s.api.docs[0], doc('b', { title: '改過' }), doc('bad'), doc('d', { published_at: '2026-12-03T00:00:00Z' })];
  s.api.failDocs = ['b', 'bad'];
  // One run: "c" is gone, "d" is there, "b" keeps its old version, "bad" is left out.
  assert.deepEqual(titles((await s.later().request('/news')).html), ['標題 d', '標題 a', '標題 b']);
  assert.equal((await s.request('/news/c')).status, 404);
  const i = index(s.kv);
  assert.deepEqual([i.docs.map((d) => d.key), i.pending.map((d) => d.key), i.list_etag], [['a', 'b', 'd'], ['bad'], '']);
  const calls = docCalls(s), puts = s.kv.puts.length;
  for (let n = 0; n < 5; n++) await s.later().request('/news');
  assert.equal(docCalls(s), calls);         // ten minutes of rest
  assert.equal(s.kv.puts.length, puts);     // and no writing of the same index
  s.api.failDocs = false;
  s.time += 600_000;
  assert.deepEqual(titles((await s.later().request('/news')).html), ['標題 d', '標題 a', '改過', '標題 bad']);
  assert.notEqual(index(s.kv).list_etag, '');
});

test('a takedown counts even when nothing can be loaded', async () => {
  const s = site({ docs: [doc('a'), doc('b')] });
  await s.request('/news');
  s.api.docs = [s.api.docs[0], ...Array.from({ length: 30 }, (_, n) => doc(`n${n}`))];
  s.api.failDocs = true;
  assert.deepEqual(titles((await s.later().request('/news')).html), ['標題 a']);
  assert.deepEqual(index(s.kv).docs.map((d) => d.key), ['a']);
  s.kv.fail = 'put';
  s.api.docs = [];
  assert.match((await s.later().request('/news')).html, /目前還沒有消息/); // from memory
});

test('a takedown does not wait for documents that are slow to load', async () => {
  const s = site({ docs: [doc('a'), doc('b')] });
  await s.request('/news');
  const real = s.api.fetch;
  s.api.docs = [s.api.docs[0], doc('slow')];
  s.api.fetch = (url, init) => (url.endsWith('/slow') ? new Promise(() => {}) : real(url, init));
  s.instance().later();
  assert.deepEqual(titles((await s.request('/news', {}, false)).html), ['標題 a']);
});

test('while the platform does not answer, visitors cause no further requests', async () => {
  const s = site({ docs: Array.from({ length: 5 }, (_, n) => doc(`d${n}`)) });
  await s.request('/news');
  for (const k of s.kv.puts) if (k.startsWith('v1:doc:')) s.kv.data.delete(k);
  s.api.mode = 'down';
  const calls = s.api.calls.length;
  s.instance().later();
  for (let n = 0; n < 5; n++) assert.match((await s.request(`/news/d${n}`)).html, new RegExp(`摘要 d${n}`));
  assert.equal(s.api.calls.length - calls, 1);
});

test('a new site is filled 8 documents at a time, newest first, 10 seconds apart; a cut off run loses nothing', async () => {
  const s = site({ docs: Array.from({ length: 20 }, (_, n) => doc(`d${n}`, { published_at: new Date(Date.UTC(2026, 10, 1 + n)).toISOString() })) });
  assert.deepEqual(titles((await s.request('/news')).html), [19, 18, 17, 16, 15, 14, 13, 12].map((n) => `標題 d${n}`));
  assert.equal(docCalls(s), 8);
  await s.request('/news');
  assert.equal(docCalls(s), 8);
  s.time += 10_001;
  // This run is cut off while it waits for its fifth document, and the instance is gone.
  const real = s.api.fetch;
  let n = 0;
  s.api.fetch = (url, init) => (url.includes('/content/') && ++n === 5 ? new Promise(() => {}) : real(url, init));
  s.instance();
  await s.request('/news', {}, false);
  s.api.fetch = real;
  s.instance();
  await s.fill();
  assert.equal(docCalls(s), 20); // the four it had are not fetched again
  assert.equal(index(s.kv).docs.length, 20);
  assert.notEqual(index(s.kv).list_etag, '');
});

test('large documents: a run stops at 100,000 characters', async () => {
  const s = site({ docs: Array.from({ length: 8 }, (_, n) => doc(`d${n}`, { content: { body: 'x'.repeat(40_000) } })) });
  await s.request('/news');
  assert.equal(docCalls(s), 3);
});

test('more than 8 paywalled documents, which have no etag, are loaded once', async () => {
  const s = site({ docs: Array.from({ length: 45 }, (_, n) => doc(`d${n}`)) });
  s.api.docs.forEach((d) => s.api.paywalled.add(d.key));
  await s.fill();
  assert.equal(index(s.kv).docs.length, 45);
  assert.equal(docCalls(s), 45);
  const puts = s.kv.puts.length;
  for (let n = 0; n < 5; n++) await s.later().request('/news');
  await s.instance().request('/news');
  assert.deepEqual([docCalls(s), s.kv.puts.length], [45, puts]);
  s.api.docs[0].published_at = '2026-12-05T00:00:00Z';
  await s.later().request('/news');
  assert.equal(docCalls(s), 46);
});

test('a paywalled document with a version_tag: any change of it counts, also without a new publish', async () => {
  const s = site({ docs: [doc('a', { version_tag: '"0123456789abcdef"' })] });
  s.api.paywalled.add('a');
  await s.request('/news');
  assert.equal(index(s.kv).docs[0].version, '~0123456789abcdef');
  await s.later().request('/news');
  assert.equal(docCalls(s), 1);
  s.api.docs[0].version_tag = '"fedcba9876543210"';
  s.api.docs[0].seo = { ...s.api.docs[0].seo, noindex: true };
  assert.match((await s.later().request('/news/a')).html, /name="robots" content="noindex"/);
  assert.deepEqual([docCalls(s), index(s.kv).docs[0].version], [2, '~fedcba9876543210']);
  for (const odd of [null, {}, '', 'a b', 'x'.repeat(65)]) {
    const t = site({ docs: [doc('a', { version_tag: odd })] });
    t.api.paywalled.add('a');
    await t.request('/news');
    assert.equal(index(t.kv).docs[0].version, `~${Date.parse('2026-12-01T02:00:00Z')}`, String(odd));
  }
});

test('a document that goes behind a paywall loses its full text at once, even when it cannot be loaded', async () => {
  const s = site({ docs: [doc('a', { content: { body: '<p>全文</p>' } })] });
  assert.match((await s.request('/news/a')).html, /全文/);
  s.api.paywalled.add('a');
  s.api.failDocs = true;
  assert.equal((await s.later().request('/news/a')).status, 503);
  assert.equal(index(s.kv).docs.length, 0);
});

test('KV refuses a write: this instance shows the new content, asks for each document once, and tries KV again later', async () => {
  const s = site({ docs: Array.from({ length: 40 }, (_, n) => doc(`d${n}`)) });
  s.kv.fail = 'put';
  await s.request('/news');
  assert.equal(docCalls(s), 1); // the run stops at the first refusal
  for (let n = 0; n < 6; n++) await s.later().request('/news');
  assert.equal(titles((await s.request('/news')).html).length, 40);
  assert.ok(s.api.calls.length <= 50, `${s.api.calls.length} requests`);
  assert.ok(!s.kv.data.has('v1:index'));
  assert.ok(s.logs.some((l) => l.includes('kv_write_failed')));
  const calls = s.api.calls.length;
  for (let n = 0; n < 30; n++) await s.later().request('/news'); // half an hour: the pause doubles
  assert.ok(s.api.calls.length - calls <= 30 + 5, `${s.api.calls.length - calls} requests`);
  s.kv.fail = '';
  s.time += 3_600_000;
  await s.fill();
  assert.equal(index(s.kv).docs.length, 40);
});

test('KV refuses the index write: pages work and it is written after the pause', async () => {
  const s = site({ docs: [doc('a')] });
  s.kv.fail = 'v1:index';
  assert.equal((await s.request('/news/a')).status, 200);
  assert.ok(!s.kv.data.has('v1:index'));
  s.kv.fail = '';
  await s.later().request('/news');
  assert.ok(!s.kv.data.has('v1:index'));
  s.time += 300_000;
  await s.request('/news');
  assert.equal(index(s.kv).docs.length, 1);
});

test('KV cannot be read but the platform answers: the content comes from there, within limits', async () => {
  const s = site({ docs: Array.from({ length: 30 }, (_, n) => doc(`d${n}`, { published_at: new Date(Date.UTC(2026, 10, 1 + n)).toISOString() })), seed: { documents: [doc('s', { title: '種子消息' })] } });
  s.kv.fail = 'get';
  assert.equal(titles((await s.request('/news')).html)[0], '標題 d29');
  assert.match((await s.request('/news/d29')).html, /內文 d29/);
  assert.match((await s.request('/news/d3')).html, /內文 d3</); // listed, not loaded yet: asked for by itself
  assert.equal((await s.request('/news/none')).status, 404);     // the list is known, so this is true
  for (let n = 0; n < 20; n++) { const r = await s.request(`/news/d${n}`); assert.equal(r.status, n < 11 ? (n === 3 || n < 10 ? 200 : 503) : 503, `d${n}`); }
  assert.equal(docCalls(s), 8 + 10);
  assert.equal(s.kv.puts.length, 0);
  assert.ok(s.logs.some((l) => l.includes('kv_read_failed') && l.includes('429')));
});

test('nothing is known about what is published: 503 with Retry-After, never 404', async () => {
  for (const [kvFail, mode] of [['get', 'down'], ['', 'down'], ['', '500'], ['get', '429']]) {
    const s = site({ docs: [doc('a')], seed: { documents: [doc('s')] } });
    s.kv.fail = kvFail;
    s.api.mode = mode;
    for (const p of ['/news/a', '/privacy', '/news/never-existed']) {
      const r = await s.request(p);
      assert.deepEqual([r.status, r.headers.get('retry-after')], [503, '60'], `${mode} ${p}`);
    }
    for (const p of ['/', '/news', '/about', '/news/s']) assert.equal((await s.request(p)).status, 200, p);
    assert.equal((await s.request('/a/b/c')).status, 503); // no document can have this address, but it may have moved
    assert.ok(s.api.calls.length <= 1, `${s.api.calls.length}`);
  }
});

test('a published document that is not loaded yet is 503 when it cannot be fetched, 200 when it can', async () => {
  const s = site({ docs: Array.from({ length: 9 }, (_, n) => doc(`d${n}`, { published_at: new Date(Date.UTC(2026, 10, 1 + n)).toISOString(), seo: { slug: `slug-${n}` } })) });
  await s.request('/news');
  s.api.failDocs = 'd0';
  assert.equal((await s.request('/news/slug-0')).status, 503);
  assert.equal((await s.request('/news/d0')).headers.get('location'), '/news/slug-0');
  s.api.failDocs = false;
  s.instance();
  s.time -= 60_000;
  assert.match((await s.request('/news/slug-0')).html, /內文 d0/);
});

test('the check interval differs between instances', async () => {
  const s = site({ docs: [doc('a')] });
  const intervals = [];
  for (const random of [0, 0.99]) {
    s.app = createApp({ config, views, seed: null, fetch: s.api.fetch, now: () => s.time, random: () => random, log() {} });
    await s.request('/news');
    const calls = s.api.calls.length, from = s.time;
    while (s.api.calls.length === calls) { s.time += 1_000; await s.request('/news'); }
    intervals.push((s.time - from) / 1_000);
  }
  assert.deepEqual(intervals, [60, 75]);
});

test('an index that is already in KV is not written again', async () => {
  const s = site({ docs: [doc('a')] });
  await s.request('/news');
  s.api.docs = [doc('a', { title: '改過' })];
  // Three instances see the old index; the first one to finish writes the new one.
  const old = s.kv.data.get('v1:index'), get = s.kv.get;
  s.later();
  const puts = s.kv.puts.length;
  for (let n = 0; n < 3; n++) {
    let first = true;
    s.kv.get = async (k) => { if (k === 'v1:index' && first) { first = false; return old; } return get(k); };
    s.instance();
    assert.deepEqual(titles((await s.request('/news')).html), ['改過']);
  }
  assert.equal(s.kv.puts.length - puts, 2); // one document, one index
});

test('a list or document that is not what was asked for is refused', async () => {
  const s = site({ docs: [doc('a')] });
  await s.request('/news');
  const good = s.kv.data.get('v1:index'), real = s.api.fetch;
  const list = (documents) => { s.api.fetch = async () => new Response(JSON.stringify({ documents })); s.app = site({ kv: s.kv, api: s.api }).app; };
  const row = { key: 'x', type_key: 'article', etag: '"abc"' };
  for (const documents of [[{ ...row, etag: 'a:b/../c' }], [{ ...row, etag: undefined }], [{ ...row, etag: 'x'.repeat(65) }], Array.from({ length: 1001 }, (_, n) => ({ ...row, key: `k${n}` }))]) {
    list(documents);
    await s.later().request('/news');
    assert.equal(s.kv.data.get('v1:index'), good);
  }
  // The API answers with another document than the one asked for.
  s.api.docs = [...s.api.docs, doc('b')];
  s.api.fetch = async (url, init) => real(url.replace(/\/b$/, '/a'), init);
  s.app = site({ kv: s.kv, api: s.api }).app;
  assert.deepEqual(titles((await s.later().request('/news')).html), ['標題 a']);
  assert.ok(!s.kv.puts.some((k) => k.startsWith('v1:doc:b:')));
});

test('memory that is newer than KV wins', async () => {
  const s = site({ docs: [doc('a')] });
  await s.request('/news');
  const old = new Map(s.kv.data);
  s.api.docs = [doc('a', { title: '改過' })];
  await s.later().request('/news');
  s.kv.data = old; // another place still reads the old copy
  s.api.mode = 'down';
  assert.deepEqual(titles((await s.later().request('/news')).html), ['改過']);
});

test('damaged values in KV are ignored', async () => {
  const seed = { documents: [doc('s', { title: '種子消息' })] };
  for (const bad of ['null', '{"v":2,"at":1,"docs":[],"pending":[]}', '{"v":1,"at":1,"docs":[{"key":"__proto__","path":""}],"pending":[]}', '{"v":1,"at":1,"docs":{},"pending":[]}', '{"v":1,"at":1,"docs":[]}', 'not json']) {
    const s = site({ docs: [doc('a')], seed });
    s.kv.data.set('v1:index', bad);
    s.api.mode = 'down';
    assert.deepEqual(titles((await s.request('/news')).html), ['種子消息'], bad);
  }
});

test('a request to the platform gives up after its timeout', async () => {
  const api = fakeApi();
  api.mode = 'slow';
  const list = createApi({ apiOrigin: 'https://api.example.com', publishableKey: 'pk_x' }, api.fetch).list('', 30);
  const r = await Promise.race([list, new Promise((resolve) => setTimeout(resolve, 2_000, { reason: 'still waiting' }))]);
  assert.equal(r.reason, 'TimeoutError');
});

test('an index entry whose document is missing: fetched and stored; offline the page shows title and summary', async () => {
  const s = site({ docs: [doc('a')] });
  await s.request('/news');
  const id = s.kv.puts.find((k) => k.startsWith('v1:doc:a:'));
  s.kv.data.delete(id);
  s.instance();
  assert.match((await s.request('/news/a')).html, /內文 a/);
  assert.ok(s.kv.data.has(id));
  s.kv.data.delete(id);
  s.api.mode = 'down';
  const r = await s.instance().request('/news/a');
  assert.equal(r.status, 200);
  assert.match(r.html, /標題 a[\s\S]*摘要 a/);
});

test('a slower, older run does not overwrite a newer index', async () => {
  const api = fakeApi([doc('a', { title: '舊' })]), real = api.fetch;
  let raced = false;
  api.fetch = async (...a) => {
    // While this run is fetching, another instance finishes with newer content.
    if (a[0].endsWith('/a')) { raced = true; s.kv.data.set('v1:index', JSON.stringify({ v: 1, at: s.time + 10, list_etag: 'x', docs: [], pending: [] })); }
    return real(...a);
  };
  const s = site({ api });
  await s.request('/news');
  assert.ok(raced);
  assert.equal(index(s.kv).list_etag, 'x');
});

test('an old copy of a document (its etag is not the listed one) is shown but fetched again', async () => {
  const s = site({ docs: [doc('a')] });
  const stale = doc('a', { title: '快取舊版' });
  const real = s.api.fetch;
  let old = true;
  const api = { ...s.api, fetch: async (url, init) => (old && url.endsWith('/a') ? new Response(JSON.stringify(stale), { headers: { etag: '"stale"' } }) : real(url, init)) };
  const s2 = site({ api });
  assert.deepEqual(titles((await s2.request('/news')).html), ['快取舊版']);
  assert.equal(index(s2.kv).list_etag, '');
  old = false;
  assert.deepEqual(titles((await s2.later().request('/news')).html), ['標題 a']);
  assert.notEqual(index(s2.kv).list_etag, '');
});

test('when the platform goes back to what KV holds, memory follows', async () => {
  const s = site({ docs: [doc('a')] });
  await s.request('/news');
  const first = s.api.docs;
  s.kv.fail = 'put';
  s.api.docs = [doc('b')];
  assert.deepEqual(titles((await s.later().request('/news')).html), ['標題 b']);
  s.api.docs = first;
  assert.deepEqual(titles((await s.later().request('/news')).html), ['標題 a']);
});
