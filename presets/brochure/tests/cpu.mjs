#!/usr/bin/env node
// CPU time per page in Node, without network. Not Cloudflare's number: another machine and another build of V8.
//   node tests/cpu.mjs        prints one line per page: the first request, then the mean of 500 warm ones
// "cold" = the first request of a new instance: nothing in memory, the snapshot comes from KV. "start" = compiling the views,
// which a Worker does once while it loads (Cloudflare counts that apart from the request).
import { doc, site, fakeKv, fakeApi } from './helpers.mjs';

const para = `<p>${'這是一段測試用的內文，長度接近一般公司消息的一段。'.repeat(4)}<strong>重點</strong> <a href="https://example.com/a?b=1&amp;c=2">連結</a></p>`;
const body = (kb) => `<h2>小標題</h2>${para.repeat(Math.ceil((kb * 1024) / Buffer.byteLength(para)))}`;
const docs = Array.from({ length: 98 }, (_, i) => doc(`d${i}`, { content: { body: body(8), category: '公告', tags: ['一', '二'] } }));
docs.push(doc('typical', { content: { body: body(8) } }), doc('largest', { content: { body: body(100) } }));
const kv = fakeKv(), api = fakeApi(docs);
const warmup = site({ api, kv });
for (let i = 0; i < 3; i++) await warmup.later().request('/news'); // 40 documents per run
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
