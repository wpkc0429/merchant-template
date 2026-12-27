// Request handling: route, snapshot, draft preview, headers. worker.js is only the wiring around it.
import { createApi } from './api.js';
import { readConfig } from './config.js';
import { securityHeaders } from './headers.js';
import { escapeHtml } from './html.js';
import { corePage, renderPage, route, summarise, validDoc, KEY, VIEWS } from './pages.js';
import { createStore } from './store.js';
import { compile } from './template.js';
import { safePath } from './urls.js';

const COOKIE = '__Host-brochure-preview';
const TOKEN = /^[A-Za-z0-9._~+/=-]{8,3000}$/;
const PREVIEW_SECONDS = 600; // the platform's token is valid for 10 minutes by default
const DRAFT_TIMEOUT = 3_000;
const MAX_FORM = 8_192;

const cookieToken = (request) => {
  const v = (request.headers.get('cookie') ?? '').split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1) ?? '';
  return TOKEN.test(v) ? v : '';
};
const setCookie = (value, age) => `${COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${age}`;

export function createApp({ config, views: sources, seed, fetch: fetchFn = (...a) => fetch(...a), now = Date.now, random = Math.random, log = console.warn }) {
  const cfg = readConfig(config);
  const api = createApi(cfg, fetchFn);
  const store = createStore({ api, seed, now, random, log });
  const views = Object.fromEntries(VIEWS.map((v) => [v, compile(sources[v], `views/${v}.html`)]));
  const baseHeaders = securityHeaders(cfg);

  function respond(body, { status = 200, preview = false, headers = {} } = {}) {
    return new Response(body, {
      status,
      headers: {
        ...baseHeaders,
        'Content-Type': 'text/html; charset=utf-8',
        // Browsers ask again on every view, so an update shows at once and a preview is never mixed with a stored copy.
        'Cache-Control': preview ? 'no-store' : 'public, max-age=0, must-revalidate',
        ...(preview ? { 'X-Robots-Tag': 'noindex, nofollow' } : {}),
        ...headers,
      },
    });
  }

  async function page(path, env, ctx, token) {
    const index = await store.index(env.CONTENT, ctx);
    const to = route(path, index);
    if (to?.redirect) return respond(null, { status: 301, preview: Boolean(token), headers: { Location: to.redirect } });

    let entry = to?.entry, content, banner = '';
    if (token) {
      banner = '預覽中：這一頁沒有草稿可看，或預覽已過期，顯示的是已發佈的內容';
      const key = entry?.key ?? to?.pending?.key ?? to?.name ?? to?.view;
      if (to && KEY.test(key)) {
        // The draft stays in this request: it is never handed to the store, so it cannot reach KV or another visitor.
        const r = await api.draft(key, token, DRAFT_TIMEOUT);
        const doc = r.ok && validDoc(r.data);
        if (doc && doc.key === key && (!to.type || doc.type_key === to.type)) {
          entry = { ...summarise(doc, 'draft'), path };
          content = doc.content;
          banner = '預覽中：這一頁顯示的是草稿';
        }
      }
    }
    if (!entry && to?.pending) {
      const doc = await store.lookup(to.pending);
      if (doc) { entry = { ...summarise(doc, 'pending'), path }; content = doc.content; }
    }
    // "Not found" would tell a search engine to drop the page, so it is only said when the list of published documents is known.
    if (!entry && to?.type && (to.pending || index.seed)) return unavailable(503, { preview: Boolean(token), headers: { 'Retry-After': '60' } });
    const found = to && (entry || !to.type);
    if (found && entry && !content) content = (await store.doc(env.CONTENT, entry, ctx))?.content;
    const view = found ? to.view : 'not-found';
    const html = renderPage({ views, view, entry: found ? entry : undefined, content, path, index, cfg, now: now(), preview: banner });
    return respond(html, { status: found ? 200 : 404, preview: Boolean(token) });
  }

  const unavailable = (status, more) => respond(corePage(cfg, '暫時無法顯示', '<main class="core-card"><h1>暫時無法顯示</h1><p>請稍後再試。</p></main>'), { status, ...more });

  const previewForm = (error = '') => respond(corePage(cfg, '預覽草稿', `<main class="core-card">
<h1>預覽草稿</h1>
<p>在後台取得預覽碼後貼在這裡。預覽碼只存在這個瀏覽器，約 10 分鐘後失效。</p>${error && `\n<p role="alert">${escapeHtml(error)}</p>`}
<form method="post" action="/_preview">
<label for="token">預覽碼</label>
<input id="token" name="token" type="password" autocomplete="off" required>
<label for="path">要看的頁面（選填，例如 /news/hello）</label>
<input id="path" name="path" type="text" autocomplete="off" placeholder="/">
<button type="submit">開始預覽</button>
</form>
</main>`), { status: error ? 400 : 200, preview: true });

  async function preview(request, url) {
    if (request.method === 'GET' || request.method === 'HEAD') return previewForm();
    // Only this site's own form may start or end a preview.
    if (request.headers.get('origin') !== url.origin) return previewForm('請從這個頁面送出預覽碼。');
    // Without a length the body could be of any size, and reading it is what costs.
    if (!/^[0-9]{1,6}$/.test(request.headers.get('content-length') ?? '') || Number(request.headers.get('content-length')) > MAX_FORM) return previewForm('預覽碼太長。');
    const form = new URLSearchParams(await request.text());
    const go = (cookie, to) => respond(null, { status: 303, preview: true, headers: { Location: to, 'Set-Cookie': cookie } });
    if (form.get('end')) return go(setCookie('', 0), '/');
    const token = (form.get('token') ?? '').trim();
    if (!TOKEN.test(token)) return previewForm('預覽碼的格式不對，請重新複製。');
    return go(setCookie(token, PREVIEW_SECONDS), safePath(form.get('path')?.trim()) || '/');
  }

  async function handle(request, env, ctx) {
    const url = new URL(request.url);
    const isPreview = url.pathname === '/_preview';
    const methods = isPreview ? ['GET', 'HEAD', 'POST'] : ['GET', 'HEAD'];
    if (!methods.includes(request.method)) return respond(null, { status: 405, headers: { Allow: methods.join(', ') } });
    return isPreview ? preview(request, url) : page(url.pathname, env, ctx, cookieToken(request));
  }

  return {
    async fetch(request, env, ctx) {
      let response;
      try { response = await handle(request, env, ctx); } catch (e) {
        log(JSON.stringify({ event: 'page_failed', reason: String(e?.message) }));
        response = unavailable(500);
      }
      return request.method === 'HEAD' ? new Response(null, response) : response;
    },
  };
}
