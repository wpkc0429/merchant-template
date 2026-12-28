// Request handling: route, snapshot, draft preview, headers. worker.js is only the wiring around it.
import { createApi } from './api.js';
import { readConfig } from './config.js';
import { contactLinks } from './forms.js';
import { securityHeaders } from './headers.js';
import { escapeHtml } from './html.js';
import { corePage, renderPage, route, summarise, validDoc, GLOBAL, KEY, PRESET_MARK, SAMPLE_MARK, VIEWS } from './pages.js';
import { createRedirects } from './redirects.js';
import { robots, sitemap } from './seo.js';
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
  const sample = VIEWS.some((v) => sources[v].includes(SAMPLE_MARK) || sources[v].includes(PRESET_MARK));
  const shared = VIEWS.some((v) => views[v].edits.some((e) => e.path.startsWith(`${GLOBAL}.`)));
  const redirects = createRedirects({ api, now });
  const siteHost = new URL(cfg.siteUrl).host;
  const baseHeaders = securityHeaders(cfg);
  const viewHeaders = Object.fromEntries(VIEWS.map((v) => [v, securityHeaders(cfg, { api: cfg.traffic || Boolean(views[v].form), turnstile: Boolean(views[v].form && cfg.turnstileSiteKey) })]));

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

  async function page({ pathname: path, search }, env, ctx, token) {
    const index = await store.index(env.CONTENT, ctx);
    let to = route(path, index);
    const redirect = (target, status) => respond(null, { status, preview: Boolean(token), headers: { Location: target + search } });
    if (to?.redirect) {
      // Another name of a page: its key, or a "/" at the end. A draft that was never published is not a page yet.
      const live = livePath(path, index) || (token && to.redirect);
      if (live) return redirect(live, 301);
      to = route(to.redirect, index); // no such page without the "/" either, but the owner may have a redirect for the address as it is
    }

    let entry = to?.entry, content, banner = '';
    // Only a site whose views use the shared document asks for it. Without an answer the views show their own texts.
    const global = shared ? sharedContent(index, env, ctx, token).catch(() => null) : null;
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
    const later = () => unavailable(503, { preview: Boolean(token), headers: { 'Retry-After': '60' } });
    if (!entry && to?.type && (to.pending || index.seed)) return later();
    const found = to && (entry || !to.type);
    const moved = found ? null : await redirects(path);
    const target = moved && livePath(moved.to, index);
    if (target) return redirect(target, moved.status);
    if (moved) log(JSON.stringify({ event: 'redirect_to_no_page', reason: `${path} -> ${moved.to}`.slice(0, 300) }));
    // `undefined`: the platform could not say whether this address has moved, so it is not "not found" yet either.
    if (!found && (moved === undefined || (moved && index.seed))) return later();
    if (found && entry && !content) content = (await store.doc(env.CONTENT, entry, ctx))?.content;
    const view = found ? to.view : 'not-found';
    const common = await global;
    if (common?.draft && banner.startsWith('預覽中：這一頁沒有')) banner = '預覽中：頁首與頁尾顯示的是草稿，這一頁的其他部分是已發佈的內容';
    const html = renderPage({ views, view, entry: found ? entry : undefined, content, global: common?.content, path, index, cfg, now: now(), preview: banner });
    return respond(html, { status: found ? 200 : 404, preview: Boolean(token), headers: viewHeaders[view] });
  }

  /** The document that all pages share: { content, draft }, or null. A preview shows its draft, for this request only. */
  async function sharedContent(index, env, ctx, token) {
    if (token) {
      const r = await api.draft(GLOBAL, token, DRAFT_TIMEOUT), doc = r.ok && validDoc(r.data);
      if (doc && doc.key === GLOBAL && doc.type_key === GLOBAL) return { content: doc.content, draft: true };
    }
    const own = (d) => d.key === GLOBAL && d.type === GLOBAL;
    const entry = index.docs.find(own), pending = index.pending.find(own);
    const doc = entry ? await store.doc(env.CONTENT, entry, ctx) : pending && await store.lookup(pending);
    return doc ? { content: doc.content } : null;
  }

  /** Where a redirect ends: the address of a page that this site has right now, else ''. So it can neither leave the site nor
      go round in circles, whatever the platform answers. */
  function livePath(path, index) {
    let to = route(path, index);
    for (let i = 0; i < 3 && to?.redirect; i++) { path = to.redirect; to = route(path, index); }
    return to && !to.redirect && (!to.type || to.entry || to.pending) ? path : '';
  }

  /** Nobody can say what is published, so also not which rules and which noindex the owner has set. */
  const unknown = (index) => Boolean(index.seed && !index.off);

  async function robotsFile(env, ctx) {
    const index = await store.index(env.CONTENT, ctx);
    const own = (d) => d.key === 'robots' && d.type === 'robots';
    const entry = index.docs.find(own), pending = index.pending.find(own);
    const doc = entry ? await store.doc(env.CONTENT, entry, ctx) : pending && await store.lookup(pending);
    // The owner has rules, or may have some, but they cannot be read right now: "all is allowed" would be wrong.
    if (!doc && (entry || pending || unknown(index))) return unavailable(503, { headers: { 'Retry-After': '60' } });
    return file(robots(doc?.content.rules, cfg), 'text/plain');
  }
  const file = (text, type) => respond(text, { headers: { 'Content-Type': `${type}; charset=utf-8` } });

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
</main>`, '\n<script src="/_core/preview.js"></script>'), { status: error ? 400 : 200, preview: true });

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
    // Sample texts are for this machine only. scripts/check-live.mjs stops an upload, but not "wrangler dev --tunnel" or "--remote", nor a
    // deploy with other settings. What came through Cloudflare has this header, what "wrangler dev" gets on this machine has not.
    if (sample && request.headers.has('cf-ray')) return respond(corePage(cfg, '還沒有上線', '<main class="core-card"><h1>這個網站還沒有上線</h1></main>'), { status: 403, preview: true });
    const url = new URL(request.url);
    const isPreview = url.pathname === '/_preview';
    const methods = isPreview ? ['GET', 'HEAD', 'POST'] : ['GET', 'HEAD'];
    if (!methods.includes(request.method)) {
      // A form that was sent without its script. What was typed is not read here.
      const links = contactLinks(cfg);
      const body = request.method === 'POST' ? corePage(cfg, '沒有送出', `<main class="core-card"><h1>沒有送出</h1><p>這個表單需要瀏覽器開啟 JavaScript 才能送出。${links && `也可以直接聯絡我們：${links}`}</p></main>`) : null;
      return respond(body, { status: 405, headers: { Allow: methods.join(', ') } });
    }
    if (url.pathname === '/robots.txt') return robotsFile(env, ctx);
    if (url.pathname === '/sitemap.xml') {
      const index = await store.index(env.CONTENT, ctx);
      return unknown(index) ? unavailable(503, { headers: { 'Retry-After': '60' } }) : file(sitemap(index, cfg), 'application/xml');
    }
    return isPreview ? preview(request, url) : page(url, env, ctx, cookieToken(request));
  }

  return {
    async fetch(request, env, ctx) {
      let response;
      try { response = await handle(request, env, ctx); } catch (e) {
        log(JSON.stringify({ event: 'page_failed', reason: String(e?.message) }));
        response = unavailable(500);
      }
      // Any other name this Worker answers to (a test address, a second domain) stays out of search engines.
      if (new URL(request.url).host !== siteHost && !response.headers.has('X-Robots-Tag')) response.headers.set('X-Robots-Tag', 'noindex');
      return request.method === 'HEAD' ? new Response(null, response) : response;
    },
  };
}
