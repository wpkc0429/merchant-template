// sitemap.xml and robots.txt. Pure: both come from the content snapshot, so they also answer while the platform is offline.
import { escapeHtml } from './html.js';
import { SECTIONS } from './pages.js';

/** Every page a search engine may list. A page whose settings are not loaded yet is left out: it may be noindex. */
export function sitemap(index, cfg) {
  const waiting = new Set(index.pending.map((d) => d.path));
  const entries = new Map(SECTIONS.map((s) => (s === 'home' ? '/' : `/${s}`)).filter((p) => !waiting.has(p)).map((p) => [p, null]));
  for (const d of index.docs) if (d.path) entries.set(d.path, d);
  const urls = [...entries].filter(([, d]) => !d?.noindex)
    .map(([path, d]) => `<url><loc>${escapeHtml(cfg.siteUrl + path)}</loc>${d?.last_published ? `<lastmod>${escapeHtml(d.last_published)}</lastmod>` : ''}</url>\n`);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('')}</urlset>\n`;
}

/** The owner's rules, or the platform's own default. A noindex page is not added as "Disallow": a search engine that may not
    open it never sees the noindex. */
export const robots = (rules, cfg) => `${(typeof rules === 'string' && rules.trim()) || 'User-agent: *\nAllow: /'}\n\nSitemap: ${cfg.siteUrl}/sitemap.xml\n`;
