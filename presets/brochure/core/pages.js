// Pure page building: path -> route -> data -> HTML document. No network, no KV, no clock except the `now` passed in, so
// the same functions can also run at deploy time and write static files.
import { formEnd, scripts } from './forms.js';
import { escapeHtml } from './html.js';
import { render } from './template.js';
import { safeImage, safePath } from './urls.js';

/** The fixed set of views. The first five are pages of their own; the others are chosen by the content. */
export const SECTIONS = ['home', 'about', 'services', 'news', 'contact'];
const LISTED = ['article', 'category', 'image', 'robots']; // built-in types that are never a page of their own
export const VIEWS = [...SECTIONS, 'article', 'page', 'not-found'];

const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
/** What a view says as long as it holds sample texts: the footer line of a theme, and the text of the preset itself. */
export const SAMPLE_MARK = '本頁為設計示意', PRESET_MARK = '套用主題後，這裡會換成主題的內容';
/** The document with what every page shows, such as the button in the header. Its key and its type are the platform's. */
export const GLOBAL = 'global';
export const KEY = /^[a-z0-9][a-z0-9-]{0,62}$/;
const SLUG = /^[a-z0-9][a-z0-9-]{0,149}$/;

/** A document body of the platform (GET /site/content/{key}) that has the shape we need, else null. */
export const validDoc = (d) => (isObject(d) && typeof d.key === 'string' && KEY.test(d.key) && typeof d.type_key === 'string' && isObject(d.content) ? d : null);

const time = (v) => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? v : '');
const slugOf = (d) => (isObject(d.seo) && SLUG.test(d.seo.slug ?? '') ? d.seo.slug : d.key);

/** The index entry of a document: what lists, <head> and routing need, without the body. `version` names its body in KV. */
export function summarise(d, version) {
  const c = d.content, seo = isObject(d.seo) ? d.seo : {};
  return {
    key: d.key, version, type: d.type_key, slug: slugOf(d),
    title: str(d.title, 300), summary: str(c.summary, 500) || str(c.description, 500),
    image: str(c.cover_image, 2048) || str(c.hero_image, 2048) || str(c.image, 2048),
    category: str(c.category, 63), tags: (Array.isArray(c.tags) ? c.tags : []).filter((t) => typeof t === 'string').slice(0, 20),
    // The platform's published_at is the time of the LAST publish. first_published_at may be null or missing: then the first
    // date is unknown and stays '', the last one never stands in for it.
    last_published: time(d.published_at), first_published: time(d.first_published_at),
    seo_title: str(seo.seo_title, 150), seo_description: str(seo.seo_description, 300), seo_image: str(seo.og_image_key, 255), noindex: seo.noindex === true,
  };
}

/** The one URL of every document ('' = it has none), as a Map from key to path. Everything else uses this answer: routes,
    lists, canonical. `rows` are documents or list rows of the platform. The result does not depend on their order.
    A fixed page's key keeps the fixed path. Otherwise the slug, unless it is a view's name, another document's key or
    already used (the smaller key goes first); then the key. */
export function assignPaths(rows) {
  const paths = new Map();
  for (const type of ['article', 'page']) {
    const base = type === 'article' ? '/news/' : '/';
    const free = (name) => type === 'article' || !VIEWS.includes(name);
    const own = rows.filter((d) => d.type_key === type && !(type === 'page' && SECTIONS.includes(d.key))).sort((a, b) => (a.key < b.key ? -1 : 1));
    const taken = new Set(own.map((d) => d.key));
    for (const d of own) {
      const slug = slugOf(d);
      const name = slug !== d.key && free(slug) && !taken.has(slug) ? slug : d.key;
      taken.add(name);
      paths.set(d.key, free(name) ? base + name : '');
    }
  }
  for (const d of rows) if (SECTIONS.includes(d.key) && !LISTED.includes(d.type_key)) paths.set(d.key, d.key === 'home' ? '/' : `/${d.key}`);
  return paths;
}

/** The index of a site: an entry for every row that `found` (a Map from key to summary) has, and in `pending` what is
    published but not loaded yet. */
export function buildIndex(rows, found, rest) {
  const paths = assignPaths(rows);
  const docs = [], pending = [];
  for (const { key, type_key: type } of [...rows].sort((a, b) => (a.key < b.key ? -1 : 1))) {
    const path = paths.get(key) ?? '';
    if (found.has(key)) docs.push({ ...found.get(key), path });
    else if (path || type === 'robots' || (key === GLOBAL && type === GLOBAL)) pending.push({ key, type, path });
  }
  return { ...rest, docs, pending };
}

/** What a path shows: { view, type?, name?, entry?, pending? }, { redirect } or null (no such address). `pending`: its document is
    published but not loaded yet. With a `type` the page needs a document: one of the two, or the visitor's own draft. */
export function route(path, index) {
  if (path !== '/' && path.endsWith('/') && safePath(path.slice(0, -1))) return { redirect: path.slice(0, -1) };
  if (!safePath(path)) return null;
  const entry = index.docs.find((d) => d.path === path), pending = index.pending.find((d) => d.path === path);
  const [first = '', second, ...rest] = path.slice(1).split('/');
  if (rest.length) return null;
  if (second === undefined && (first === '' || (first !== 'home' && SECTIONS.includes(first)))) return { view: first || 'home', entry, pending };
  const [type, name] = second === undefined ? ['page', first] : ['article', second];
  if ((second !== undefined && first !== 'news') || (type === 'page' && VIEWS.includes(name)) || !SLUG.test(name)) return null;
  if (entry || pending) return { view: type, type, name, entry, pending };
  const byKey = [...index.docs, ...index.pending].find((d) => d.type === type && d.key === name && d.path); // its URL is its slug
  return byKey ? { redirect: byKey.path } : { view: type, type, name };
}

let formatter;
/** The calendar day in the site's time zone: { iso: '2026-12-02', text: '2026 年 12 月 2 日' }. */
function day(time, cfg) {
  if (!time) return { iso: '', text: '' };
  if (formatter?.zone !== cfg.timeZone) formatter = { zone: cfg.timeZone, format: new Intl.DateTimeFormat('en-US', { timeZone: cfg.timeZone, year: 'numeric', month: 'numeric', day: 'numeric' }) };
  const [m, d, y] = formatter.format.format(new Date(time)).split('/');
  return { iso: `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`, text: `${y} 年 ${m} 月 ${d} 日` };
}

function card(e, index, cfg) {
  const named = (field) => index.docs.find((d) => d.type === 'category' && d[field] === e.category);
  const first = day(e.first_published, cfg), last = day(e.last_published, cfg);
  return {
    title: e.title, summary: e.summary, image: e.image, tags: e.tags, category: ((e.category && (named('key') ?? named('slug'))) || {}).title ?? e.category,
    published: first.iso, published_text: first.text, last_published: last.iso, last_published_text: last.text, url: e.path,
  };
}

// Published articles, newest first: by the first publish, or by the last one where the first is not known. An index object is never changed, so its cards are made once.
const cards = new WeakMap();
function articleCards(index, cfg) {
  if (cards.get(index)?.cfg !== cfg) {
    const list = index.docs.filter((d) => d.type === 'article').map((d) => [Date.parse(d.first_published || d.last_published || 0), d]).sort((a, b) => b[0] - a[0]);
    cards.set(index, { cfg, list: list.map(([, d]) => card(d, index, cfg)) });
  }
  return cards.get(index).list;
}

/** The data a view can read. This is the contract with the design layer; names are only ever added. */
export function pageData({ view, entry, content = {}, global = {}, path, index, cfg, now }) {
  const own = cfg.pages[view] ?? {};
  const c = entry ? card(entry, index, cfg) : {};
  // The texts of a fixed page (a type of the page's own name, content.schema.json) are listed on the platform under a name for
  // the owner, such as "首頁". That is not the title of the page.
  const listed = entry && entry.type === view && SECTIONS.includes(view);
  return {
    site: { ...cfg.site, year: new Date(now).getUTCFullYear() },
    page: {
      ...c, path, content,
      title: (listed ? own.title || (view === 'home' ? '' : c.title) : c.title || own.title) || '',
      description: entry?.seo_description || c.summary || own.description || cfg.site.description,
    },
    global,
    articles: view === 'home' || view === 'news' ? articleCards(index, cfg) : [],
  };
}

/** schema.org data of an article as a data block. It is no script to the browser, so the CSP needs no exception for it. A
    first date that is not known is left out. */
function articleData({ entry, headline, description, url, image, cfg }) {
  const site = { '@type': 'Organization', name: cfg.site.name, url: `${cfg.siteUrl}/` };
  const data = {
    '@context': 'https://schema.org', '@type': 'Article', headline, description, image, mainEntityOfPage: url, inLanguage: cfg.lang,
    datePublished: entry.first_published, dateModified: entry.last_published, author: site, publisher: site,
  };
  const json = JSON.stringify(data, (k, v) => (v === '' ? undefined : v));
  return `<script type="application/ld+json">${json.replace(/[<>&\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)}</script>`;
}

/** The address of a picture of the platform. It keeps a picture as <key>/thumb.webp and <key>/large.webp (api/internal/media,
    URLFor); a key that already names a file is taken as it is. */
const pictureUrl = (key, cfg) => (key ? `${cfg.imageOrigin}${cfg.imagePath}/${key}${/\.[A-Za-z0-9]{2,5}$/.test(key) ? '' : '/large.webp'}` : '');

function head({ data, entry, view, cfg, preview, script }) {
  const { site, page } = data;
  const name = entry?.seo_title || page.title;
  const title = view === 'home' ? name || site.name : `${name || site.name}｜${site.name}`;
  const url = cfg.siteUrl + page.path; // route() answers a document at its one URL only
  // The first one that may be shown: a picture on another host must not hide the site's own.
  const image = [pictureUrl(entry?.seo_image, cfg), page.image, cfg.shareImage].find((v) => v && safeImage(v, cfg.imageOrigin)) ?? '';
  const meta = (key, id, v) => (v ? `<meta ${key}="${id}" content="${escapeHtml(v)}">` : '');
  const missing = view === 'not-found';
  const share = image && (image[0] === '/' ? cfg.siteUrl + image : image);
  return [
    '<meta charset="utf-8">', '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtml(title)}</title>`,
    meta('name', 'description', page.description),
    missing || preview || entry?.noindex ? '<meta name="robots" content="noindex">' : '',
    missing ? '' : `<link rel="canonical" href="${escapeHtml(url)}">`,
    meta('property', 'og:type', view === 'article' ? 'article' : 'website'),
    meta('property', 'og:title', title), meta('property', 'og:description', page.description),
    missing ? '' : meta('property', 'og:url', url), meta('property', 'og:site_name', site.name),
    meta('property', 'og:image', share), meta('name', 'twitter:card', share ? 'summary_large_image' : 'summary'),
    ...(view === 'article' && entry ? [
      meta('property', 'article:published_time', entry.first_published), meta('property', 'article:modified_time', entry.last_published),
      articleData({ entry, headline: page.title, description: page.description, url, image: share, cfg }),
    ] : []),
    '<link rel="stylesheet" href="/styles.css">',
    preview ? '<link rel="stylesheet" href="/_core/preview.css">' : '',
    ...script,
  ].filter(Boolean).join('\n');
}

const htmlDocument = (lang, headHtml, bodyClass, body) => `<!DOCTYPE html>
<html lang="${escapeHtml(lang)}">
<head>
${headHtml}
</head>
<body${bodyClass ? ` class="${escapeHtml(bodyClass)}"` : ''}>
${body}
</body>
</html>
`;

const banner = (text) => `<form class="core-preview" method="post" action="/_preview"><p role="status">${escapeHtml(text)}</p><input type="hidden" name="end" value="1"><button type="submit">結束預覽</button></form>\n`;

/** The whole HTML document of one page. `preview` is the banner text of a draft preview, or ''. */
export function renderPage({ views, view, entry, content, global, path, index, cfg, now, preview = '' }) {
  const data = pageData({ view, entry, content, global, path, index, cfg, now });
  const body = render(views[view], data, { path, imageOrigin: cfg.imageOrigin, form: views[view].form && formEnd(cfg) });
  // What nobody published is not a page view: an unknown address, and the owner's own preview.
  const script = scripts({ cfg, form: views[view].form, anyForm: Object.values(views).some((v) => v.form), count: view !== 'not-found' && !preview, menu: views[view].menu });
  return htmlDocument(cfg.lang, head({ data, entry, view, cfg, preview, script }), views[view].bodyClass, (preview ? banner(preview) : '') + body);
}

/** A page of the core itself (preview entry, last-resort error). `body` is trusted core markup. */
export const corePage = (cfg, title, body, head = '') => htmlDocument(cfg.lang, `<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<meta name="robots" content="noindex">\n<title>${escapeHtml(title)}</title>\n<link rel="stylesheet" href="/_core/preview.css">${head}`, 'core-page', body);
