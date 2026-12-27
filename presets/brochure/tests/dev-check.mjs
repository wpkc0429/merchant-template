#!/usr/bin/env node
// Runs the preset in `wrangler dev` (local simulation, no account) against a fake platform API and checks it over HTTP, and
// lets the real wrangler refuse a deploy (always --dry-run, without an account) while the site holds sample content.
//   cd presets/brochure && npm ci --ignore-scripts && node tests/dev-check.mjs
// It works in a temporary copy, stops only what it started, and is not part of tests/run.mjs because it needs wrangler.
import http from 'node:http';
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { TOKEN, doc, fakeApi } from './helpers.mjs';

const PRESET = fileURLToPath(new URL('../', import.meta.url));
const dir = mkdtempSync(path.join(os.tmpdir(), 'brochure-dev-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const api = fakeApi([doc('hello'), doc('second')], { hello: doc('hello', { title: '草稿標題', content: { body: '<p>草稿內文</p>' } }) });
const server = http.createServer(async (req, res) => {
  try {
    const r = await api.fetch(`http://fake${req.url}`, { headers: req.headers, signal: AbortSignal.timeout(10_000) });
    res.writeHead(r.status, Object.fromEntries(r.headers)).end(await r.text());
  } catch { req.socket.destroy(); }
});
let child, failed = 0;
const stop = () => { if (child?.pid) { if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F']); else process.kill(-child.pid); } };
const check = async (name, fn) => { try { await fn(); console.log(`ok    ${name}`); } catch (e) { failed++; console.log(`FAIL  ${name}\n      ${e.message}`); } };

try {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  cpSync(PRESET, dir, { recursive: true, filter: (f) => !/node_modules|\.wrangler/.test(f.slice(PRESET.length)) });
  symlinkSync(path.join(PRESET, 'node_modules'), path.join(dir, 'node_modules'), 'junction');
  const cfgFile = path.join(dir, 'site.config.json');
  writeFileSync(cfgFile, JSON.stringify({ ...JSON.parse(readFileSync(cfgFile, 'utf8')), apiOrigin: `http://127.0.0.1:${server.address().port}` }));

  const port = 20_000 + (process.pid % 20_000);
  const base = `http://127.0.0.1:${port}`;
  let output = '';
  const start = async () => {
    child = spawn(process.execPath, [path.join(PRESET, 'node_modules/wrangler/bin/wrangler.js'), 'dev', '--ip', '127.0.0.1', '--port', String(port), ...JSON.parse(readFileSync(path.join(PRESET, 'package.json'), 'utf8')).scripts.dev.split(' ').slice(2)],
      { cwd: dir, detached: process.platform !== 'win32', env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CLOUDFLARE_API_TOKEN: '', CLOUDFLARE_ACCOUNT_ID: '', CI: '1' } });
    child.stdout.on('data', (d) => { output += d; }); child.stderr.on('data', (d) => { output += d; });
    for (let i = 0; i < 120; i++) { try { await fetch(`${base}/styles.css`); return; } catch { if (/\[ERROR\]|ERROR/.test(output)) break; await sleep(500); } }
    throw new Error(`wrangler dev did not start:\n${output}`);
  };
  const get = async (p, headers = {}) => { const r = await fetch(base + p, { headers, redirect: 'manual' }); return { status: r.status, headers: r.headers, html: await r.text() }; };
  const all = (d) => readdirSync(d, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name));

  await start();
  await check('list, article and 404', async () => {
    assert.match((await get('/news')).html, /標題 hello[\s\S]*標題 second/);
    const a = await get('/news/hello');
    assert.deepEqual([a.status, /<p>內文 hello<\/p>/.test(a.html)], [200, true]);
    assert.equal((await get('/news/none')).status, 404);
  });
  await check('sitemap.xml and robots.txt come from the Worker', async () => {
    const [map, robots] = [await get('/sitemap.xml'), await get('/robots.txt')];
    assert.deepEqual([map.status, /<loc>[^<]*\/news\/hello<\/loc>/.test(map.html), robots.status, /^Sitemap: /m.test(robots.html)], [200, true, 200, true]);
    assert.equal(map.headers.get('x-robots-tag'), 'noindex'); // 127.0.0.1 is not the site's own address
  });
  await check('security headers on pages and on static files', async () => {
    const page = await get('/'), css = await get('/styles.css');
    for (const h of ['content-security-policy', 'x-content-type-options', 'strict-transport-security', 'x-frame-options']) assert.ok(page.headers.get(h) && page.headers.get(h) === css.headers.get(h), h);
  });
  await check('views, core and config are not downloadable', async () => {
    for (const p of ['/views/home.html', '/core/app.js', '/site.config.json', '/setup/seed.json', '/_headers', '/wrangler.jsonc']) assert.equal((await get(p)).status, 404, p);
  });
  await check('draft preview through the real form and cookie', async () => {
    const r = await fetch(`${base}/_preview`, { method: 'POST', redirect: 'manual', headers: { origin: base }, body: new URLSearchParams({ token: TOKEN, path: '/news/hello' }) });
    assert.deepEqual([r.status, r.headers.get('location')], [303, '/news/hello']);
    const p = await get('/news/hello', { cookie: r.headers.get('set-cookie').split(';')[0] });
    assert.match(p.html, /草稿內文/);
    assert.equal(p.headers.get('cache-control'), 'no-store');
    assert.match((await get('/news/hello')).html, /內文 hello/);
  });
  api.mode = 'down';
  stop(); await sleep(2_000); await start(); // a new Worker instance with only KV to rely on
  await check('platform offline: every page still answers from KV', async () => {
    for (const p of ['/', '/about', '/services', '/news', '/news/hello', '/news/second', '/contact']) assert.equal((await get(p)).status, 200, p);
    assert.match((await get('/news/second')).html, /內文 second/);
    assert.equal((await get('/none')).status, 503); // it may have moved, and nobody can say
  });
  stop(); await sleep(2_000);
  await check('KV on disk holds the published text, and no draft or token', () => {
    const files = all(path.join(dir, '.wrangler/state')).map((f) => readFileSync(f).toString('utf8'));
    assert.ok(files.some((t) => t.includes('內文 hello')));
    assert.ok(!files.some((t) => t.includes('草稿內文') || t.includes(TOKEN)));
  });
  await check('a deploy with sample content is refused by wrangler itself; the finished site passes', () => {
    const edit = (f, fn) => writeFileSync(path.join(dir, f), fn(readFileSync(path.join(dir, f), 'utf8')));
    const run = (...a) => { const r = spawnSync(process.execPath, a, { cwd: dir, encoding: 'utf8', env: { ...process.env, WRANGLER_COMMAND: 'dev', WRANGLER_SEND_METRICS: 'false', CLOUDFLARE_API_TOKEN: '', CLOUDFLARE_ACCOUNT_ID: '', CI: '1' } }); return { code: r.status, out: r.stdout + r.stderr }; };
    const out = path.join(dir, 'out'), deploy = () => { rmSync(out, { recursive: true, force: true }); return run(path.join(PRESET, 'node_modules/wrangler/bin/wrangler.js'), 'deploy', '--dry-run', '--outdir', out); };
    edit('template.json', (t) => t.replace('"isTemplate": true', '"isTemplate": false'));
    edit('site.config.json', (t) => JSON.stringify({ ...JSON.parse(t), siteUrl: 'https://www.brochure-site.dev', apiOrigin: 'https://api.brochure-site.dev', imageOrigin: 'https://img.brochure-site.dev', publishableKey: 'pk_testkey123456' }));
    edit('wrangler.jsonc', (t) => t.replace('REPLACE_WITH_KV_NAMESPACE_ID', '0'.repeat(32)));
    for (const f of ['views/about.html', 'views/services.html']) edit(f, (t) => t.replace('套用主題後，這裡會換成主題的內容。', ''));
    assert.equal(run('scripts/render-headers.mjs').code, 0);
    assert.equal(run('scripts/check-layers.mjs', '--update').code, 0); // the lock of this temporary copy only
    let r = deploy();
    assert.equal(r.code, 0, r.out);
    assert.ok(existsSync(out));
    const about = readFileSync(path.join(dir, 'views/about.html'), 'utf8');
    edit('views/about.html', (t) => t.replace('</main>', '<p>本頁為設計示意，內容虛構</p></main>'));
    r = deploy();
    assert.notEqual(r.code, 0);
    assert.match(r.out, /check-live\.mjs --build/);
    assert.match(r.out, /views\/about\.html still says 本頁為設計示意/);
    assert.equal(existsSync(out), false, 'nothing was bundled');
    writeFileSync(path.join(dir, 'views/about.html'), about);
    writeFileSync(path.join(dir, 'setup/theme-sample.json'), '{}');
    r = deploy();
    assert.notEqual(r.code, 0);
    assert.match(r.out, /a theme was applied/);
  });
  await check('no worker error was logged', () => assert.ok(!/page_failed|Uncaught|kv_\w+_failed/.test(output), output.slice(-1500)));
} catch (e) { failed++; console.log(`FAIL  ${e.message}`); } finally {
  stop(); server.close(); server.closeAllConnections();
  await sleep(500);
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
process.exit(failed ? 1 : 0);
