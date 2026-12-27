#!/usr/bin/env node
// CPU time per page in Node, without network. Not Cloudflare's number: another machine and another build of V8.
//   node tests/cpu.mjs        one line per page, then the first fill of a new site
// "cold" = the first request of a new instance: nothing in memory, the snapshot comes from KV. "start" = compiling the views,
// which a Worker does once while it loads (Cloudflare counts that apart from the request).
import { doc, site, fakeKv, fakeApi } from './helpers.mjs';

const para = `<p>${'這是一段測試用的內文，長度接近一般公司消息的一段。'.repeat(4)}<strong>重點</strong> <a href="https://example.com/a?b=1&amp;c=2">連結</a></p>`;
const body = (kb) => `<h2>小標題</h2>${para.repeat(Math.ceil((kb * 1024) / Buffer.byteLength(para)))}`;
const docs = Array.from({ length: 98 }, (_, i) => doc(`d${i}`, { content: { body: body(8), category: '公告', tags: ['一', '二'] } }));
docs.push(doc('typical', { content: { body: body(8) } }), doc('largest', { content: { body: body(100) } }));
const kv = fakeKv(), api = fakeApi(docs);
const warmup = site({ api, kv });
await warmup.fill();
api.mode = 'down';

const cpu = async (fn, n) => { const t = process.cpuUsage(); for (let i = 0; i < n; i++) await fn(i); const u = process.cpuUsage(t); return (u.user + u.system) / 1000 / n; };
const show = (name, ...v) => console.log(name.padEnd(16) + v.map((x) => x.toFixed(2).padStart(10)).join(''));
show('start', await cpu(() => site({ api, kv }), 50));
console.log('page               cold ms   warm ms');
for (const path of ['/', '/about', '/news', '/news/typical', '/news/largest', '/none']) {
  const fresh = Array.from({ length: 100 }, () => site({ api, kv }));
  const cold = await cpu((i) => fresh[i].request(path), 100);
  await fresh[0].request(path);
  show(path, cold, await cpu(() => fresh[0].request(path), 500));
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
