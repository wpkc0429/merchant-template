import test from 'node:test';
import assert from 'node:assert/strict';
import { createApi } from '../core/api.js';
import { doc, fakeApi, site } from './helpers.mjs';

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
    for (const [path, status] of [['/', 200], ['/about', 200], ['/services', 200], ['/news', 200], ['/news/a', 200], ['/contact', 200], ['/nope', 404]]) assert.equal((await s.request(path)).status, status, path);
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

test('one document fails: the old index stays, and the next run finishes the job', async () => {
  const s = site({ docs: [doc('a')] });
  await s.request('/news');
  const old = s.kv.data.get('v1:index');
  s.api.docs = [doc('a', { title: '改過' }), doc('b')];
  s.api.failDocs = 'b';
  assert.deepEqual(titles((await s.later().request('/news')).html), ['標題 a']);
  assert.equal(s.kv.data.get('v1:index'), old);
  s.api.failDocs = false;
  const before = docCalls(s);
  assert.deepEqual(titles((await s.later().request('/news')).html), ['改過', '標題 b']);
  assert.equal(docCalls(s), before + 1); // "a" was kept from the failed run
});

test('more than 40 changes: 40 per run, the index switches when all are there', async () => {
  const s = site({ docs: Array.from({ length: 95 }, (_, i) => doc(`d${i}`)) });
  assert.equal(titles((await s.request('/news')).html).length, 0);
  assert.equal(docCalls(s), 40);
  assert.ok(!s.kv.data.has('v1:index'));
  await s.later().request('/news');
  assert.equal(docCalls(s), 80);
  assert.equal(titles((await s.later().request('/news')).html).length, 95);
  assert.equal(docCalls(s), 95);
});

test('KV refuses a document write: the index is not written; this instance still shows the new content', async () => {
  const s = site({ docs: [doc('a')] });
  await s.request('/news');
  const old = s.kv.data.get('v1:index');
  s.api.docs = [doc('a', { title: '改過' })];
  s.kv.fail = 'v1:doc:';
  assert.deepEqual(titles((await s.later().request('/news')).html), ['改過']);
  assert.equal(s.kv.data.get('v1:index'), old);
  assert.ok(s.logs.some((l) => l.includes('snapshot_update_failed')));
  s.kv.fail = '';
  s.instance();
  assert.deepEqual(titles((await s.request('/news')).html), ['改過']);
});

test('KV refuses the index write: pages work and the next run writes it', async () => {
  const s = site({ docs: [doc('a')] });
  s.kv.fail = 'v1:index';
  assert.equal((await s.request('/news/a')).status, 200);
  assert.ok(!s.kv.data.has('v1:index'));
  s.kv.fail = '';
  await s.later().request('/news');
  assert.equal(index(s.kv).docs.length, 1);
});

test('KV cannot be read: the seed is shown, the reason is logged, nothing is written', async () => {
  const seed = { documents: [doc('s', { title: '種子消息' })] };
  const s = site({ docs: [doc('a')], seed });
  s.kv.fail = 'get';
  assert.deepEqual(titles((await s.request('/news')).html), ['種子消息']);
  assert.match((await s.request('/news/s')).html, /內文 s/);
  assert.equal(s.kv.puts.length, 0);
  assert.ok(s.logs.some((l) => l.includes('kv_read_failed') && l.includes('429')));
});

test('empty KV and no platform: the seed; without a seed every page still opens', async () => {
  const seed = { documents: [doc('s', { title: '種子消息' }), { key: 'broken' }] };
  const s = site({ seed });
  s.api.mode = 'down';
  assert.deepEqual(titles((await s.request('/news')).html), ['種子消息']);
  const bare = site({ seed: null });
  bare.api.mode = 'down';
  for (const p of ['/', '/about', '/services', '/news', '/contact']) assert.equal((await bare.request(p)).status, 200, p);
});

test('damaged values in KV are ignored', async () => {
  const seed = { documents: [doc('s', { title: '種子消息' })] };
  for (const bad of ['null', '{"v":2,"at":1,"docs":[]}', '{"v":1,"at":1,"docs":[{"key":"__proto__"}]}', '{"v":1,"at":1,"docs":{}}', 'not json']) {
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
    if (a[0].endsWith('/a')) { raced = true; s.kv.data.set('v1:index', JSON.stringify({ v: 1, at: s.time + 10, list_etag: 'x', docs: [] })); }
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
