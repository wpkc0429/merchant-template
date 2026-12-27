#!/usr/bin/env node
// CPU time per page in Node, without network. Not Cloudflare's number: another machine and another build of V8.
//   node tests/cpu.mjs        one line per page, then the first fill of a new site
// "cold" = the first request of a new instance: nothing in memory, the snapshot comes from KV. "start" = compiling the views,
// which a Worker does once while it loads (Cloudflare counts that apart from the request).
import { config, doc, read, site, fakeKv, fakeApi, views } from './helpers.mjs';

const para = `<p>${'這是一段測試用的內文，長度接近一般公司消息的一段。'.repeat(4)}<strong>重點</strong> <a href="https://example.com/a?b=1&amp;c=2">連結</a></p>`;
const body = (kb) => `<h2>小標題</h2>${para.repeat(Math.ceil((kb * 1024) / Buffer.byteLength(para)))}`;
const docs = Array.from({ length: 98 }, (_, i) => doc(`d${i}`, { content: { body: body(8), category: '公告', tags: ['一', '二'] } }));
docs.push(doc('typical', { content: { body: body(8) } }), doc('largest', { content: { body: body(100) } }));
const kv = fakeKv(), api = fakeApi(docs);
// With everything on: a form, Turnstile, page views.
const extra = { api, kv, config: { ...config, turnstileSiteKey: '1x00000000000000000000AA', traffic: true }, sources: { ...views, contact: views.contact.replace('</main>', () => `${read('tests/fixtures/form.html')}</main>`) } };
const warmup = site({ api, kv });
await warmup.fill();
api.mode = 'down';

const cpu = async (fn, n) => { const t = process.cpuUsage(); for (let i = 0; i < n; i++) await fn(i); const u = process.cpuUsage(t); return (u.user + u.system) / 1000 / n; };
const show = (name, ...v) => console.log(name.padEnd(16) + v.map((x) => x.toFixed(2).padStart(10)).join(''));
show('start', await cpu(() => site(extra), 50));
console.log('page               cold ms   warm ms');
for (const path of ['/', '/about', '/news', '/news/typical', '/news/largest', '/contact', '/none', '/robots.txt', '/sitemap.xml']) {
  const fresh = Array.from({ length: 100 }, () => site(extra));
  const cold = await cpu((i) => fresh[i].request(path), 100);
  await fresh[0].request(path);
  show(path, cold, await cpu(() => fresh[0].request(path), 500));
}

// A sitemap of a big site. Its index alone is read from KV and parsed.
for (const count of [500, 1000]) {
  const big = fakeKv(), index = JSON.parse(kv.data.get('v1:index'));
  const [d] = index.docs;
  big.data.set('v1:index', JSON.stringify({ ...index, docs: Array.from({ length: count }, (_, i) => ({ ...d, key: `n${i}`, seo: { ...d.seo, slug: `slug-of-article-${i}` } })) }));
  const fresh = Array.from({ length: 50 }, () => site({ ...extra, kv: big }));
  const cold = await cpu((i) => fresh[i].request('/sitemap.xml'), 50);
  show(`sitemap ${count}`, cold, await cpu(() => fresh[0].request('/sitemap.xml'), 100));
}

// A new site: every run loads a few documents. The highest and the mean cost of one run. The answers
// are prepared strings, so this is the Worker's own work.
console.log('first fill            runs  max ms  mean ms');
for (const [count, kb] of [[100, 2], [40, 8], [40, 50], [100, 50], [8, 150]]) {
  const all = Array.from({ length: count }, (_, i) => doc(`d${i}`, { content: { body: body(kb) } }));
  const bodies = new Map(all.map((d) => [d.key, JSON.stringify(d)]));
  const list = JSON.stringify({ documents: all.map((d) => ({ key: d.key, type_key: d.type_key, title: d.title, published_at: d.published_at, etag: `"${d.key}"`, seo: d.seo })) });
  const answer = async (url) => { const key = url.split('/content/')[1]; return new Response(key ? bodies.get(key) : list, { headers: { etag: `"${key ?? 'list'}"` } }); };
  const runs = [];
  for (const warm of [false, true]) { // the first round only warms up the engine
    // 40 sites side by side: one request is shorter than the clock of cpuUsage() ticks.
    const sites = Array.from({ length: 40 }, () => site({ api: { calls: [], fetch: answer } }));
    for (let run = 0; !JSON.parse(sites[0].kv.data.get('v1:index') ?? '{}').list_etag; run++) {
      const ms = await cpu((i) => sites[i].request('/news'), 40);
      if (warm) runs.push(ms);
      for (const s of sites) s.time += 11_000;
    }
  }
  console.log(`${`${count} of ${kb} KB`.padEnd(20)}${String(runs.length).padStart(6)}${Math.max(...runs).toFixed(1).padStart(8)}${(runs.reduce((a, b) => a + b) / runs.length).toFixed(1).padStart(9)}`);
}
