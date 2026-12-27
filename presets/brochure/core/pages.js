// Pure page building: path -> route -> data -> HTML document. No network, no KV, no clock except the `now` passed in, so
// the same functions can also run at deploy time and write static files.
import { escapeHtml } from './html.js';
import { render } from './template.js';
import { safeImage, safePath } from './urls.js';

/** The fixed set of views. The first five are pages of their own; the others are chosen by the content. */
export const SECTIONS = ['home', 'about', 'services', 'news', 'contact'];
const LISTED = ['article', 'category', 'image', 'robots']; // built-in types that are never a page of their own
export const VIEWS = [...SECTIONS, 'article', 'page', 'not-found'];

const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
export const KEY = /^[a-z0-9][a-z0-9-]{0,62}$/;
const SLUG = /^[a-z0-9][a-z0-9-]{0,149}$/;

/** A document body of the platform (GET /site/content/{key}) that has the shape we need, else null. */
export const validDoc = (d) => (isObject(d) && typeof d.key === 'string' && KEY.test(d.key) && typeof d.type_key === 'string' && isObject(d.content) ? d : null);

/** The index entry of a document: what lists, <head> and routing need, without the body. */
export function summarise(d, etag) {
  const c = d.content, seo = isObject(d.seo) ? d.seo : {};
  return {
    key: d.key, etag, type: d.type_key, slug: SLUG.test(seo.slug ?? '') ? seo.slug : d.key,
    title: str(d.title, 300), summary: str(c.summary, 500) || str(c.description, 500),
    image: str(c.cover_image, 2048) || str(c.hero_image, 2048) || str(c.image, 2048),
    category: str(c.category, 63), tags: (Array.isArray(c.tags) ? c.tags : []).filter((t) => typeof t === 'string').slice(0, 20),
    date: Number.isNaN(Date.parse(d.published_at)) ? '' : d.published_at,
    seo_title: str(seo.seo_title, 150), seo_description: str(seo.seo_description, 300), seo_image: str(seo.og_image_key, 255), noindex: seo.noindex === true,
  };
}

const find = (index, type, name) => index.docs.find((d) => d.type === type && d.slug === name) ?? index.docs.find((d) => d.type === type && d.key === name);

/** What a path shows: { view, type?, name?, entry? }, { redirect } or null (not found). `entry` may be missing for a draft. */
export function route(path, index) {
  if (path !== '/' && path.endsWith('/') && safePath(path.slice(0, -1))) return { redirect: path.slice(0, -1) };
  if (!safePath(path)) return null;
  const [first = '', second, ...rest] = path.slice(1).split('/');
  if (rest.length) return null;
  if (second !== undefined) return first === 'news' && SLUG.test(second) ? { view: 'article', type: 'article', name: second, entry: find(index, 'article', second) } : null;
  if (first === '' || (first !== 'home' && SECTIONS.includes(first))) {
    const view = first || 'home';
    return { view, entry: index.docs.find((d) => d.key === view && !LISTED.includes(d.type)) }; // a document with the page's own key carries its SEO and content
  }
  return VIEWS.includes(first) || !SLUG.test(first) ? null : { view: 'page', type: 'page', name: first, entry: find(index, 'page', first) };
}

let formatter;
function dateText(iso, cfg) {
  if (!iso) return '';
  if (formatter?.zone !== cfg.timeZone) formatter = { zone: cfg.timeZone, format: new Intl.DateTimeFormat('en-US', { timeZone: cfg.timeZone, year: 'numeric', month: 'numeric', day: 'numeric' }) };
  const [month, day, year] = formatter.format.format(new Date(iso)).split('/');
  return `${year} 年 ${month} 月 ${day} 日`;
}

function card(e, index, cfg) {
  const category = e.category && find(index, 'category', e.category);
  return {
    title: e.title, summary: e.summary, image: e.image, tags: e.tags, category: category ? category.title : e.category,
    date: e.date.slice(0, 10), date_text: dateText(e.date, cfg), url: e.type === 'article' ? `/news/${e.slug}` : `/${e.slug}`,
  };
}

// Published articles, newest first. An index object is never changed, so its cards are made once.
const cards = new WeakMap();
function articleCards(index, cfg) {
  if (cards.get(index)?.cfg !== cfg) {
    const list = index.docs.filter((d) => d.type === 'article').map((d) => [Date.parse(d.date || 0), d]).sort((a, b) => b[0] - a[0]);
    cards.set(index, { cfg, list: list.map(([, d]) => card(d, index, cfg)) });
  }
  return cards.get(index).list;
}

/** The data a view can read. This is the contract with the design layer; names are only ever added. */
export function pageData({ view, entry, content = {}, path, index, cfg, now }) {
  const own = cfg.pages[view] ?? {};
  const c = entry ? card(entry, index, cfg) : {};
  return {
    site: { ...cfg.site, year: new Date(now).getUTCFullYear() },
    page: {
      ...c, path, content,
      title: c.title || own.title || '',
      description: entry?.seo_description || c.summary || own.description || cfg.site.description,
    },
    articles: view === 'home' || view === 'news' ? articleCards(index, cfg) : [],
  };
}

function head({ data, entry, view, cfg, preview }) {
  const { site, page } = data;
  const name = entry?.seo_title || page.title;
  const title = view === 'home' ? name || site.name : `${name || site.name}｜${site.name}`;
  const url = cfg.siteUrl + (entry && (view === 'article' || view === 'page') ? page.url : page.path);
  const image = safeImage(entry?.seo_image ? `${cfg.imageOrigin}/${entry.seo_image}` : page.image || cfg.shareImage, cfg.imageOrigin);
  const meta = (key, id, v) => (v ? `<meta ${key}="${id}" content="${escapeHtml(v)}">` : '');
  const missing = view === 'not-found';
  return [
    '<meta charset="utf-8">', '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtml(title)}</title>`,
    meta('name', 'description', page.description),
    missing || preview || entry?.noindex ? '<meta name="robots" content="noindex">' : '',
    missing ? '' : `<link rel="canonical" href="${escapeHtml(url)}">`,
    meta('property', 'og:type', view === 'article' ? 'article' : 'website'),
    meta('property', 'og:title', title), meta('property', 'og:description', page.description),
    missing ? '' : meta('property', 'og:url', url), meta('property', 'og:site_name', site.name),
    meta('property', 'og:image', image && (image[0] === '/' ? cfg.siteUrl + image : image)),
    view === 'article' ? meta('property', 'article:published_time', entry?.date) : '',
    '<link rel="stylesheet" href="/styles.css">',
    preview ? '<link rel="stylesheet" href="/_core/preview.css">' : '',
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
export function renderPage({ views, view, entry, content, path, index, cfg, now, preview = '' }) {
  const data = pageData({ view, entry, content, path, index, cfg, now });
  const body = render(views[view], data, { path, imageOrigin: cfg.imageOrigin });
  return htmlDocument(cfg.lang, head({ data, entry, view, cfg, preview }), views[view].bodyClass, (preview ? banner(preview) : '') + body);
}

/** A page of the core itself (preview entry, last-resort error). `body` is trusted core markup. */
export const corePage = (cfg, title, body) => htmlDocument(cfg.lang, `<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<meta name="robots" content="noindex">\n<title>${escapeHtml(title)}</title>\n<link rel="stylesheet" href="/_core/preview.css">`, 'core-page', body);
