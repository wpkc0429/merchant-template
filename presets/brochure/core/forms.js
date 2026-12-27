// What the core adds to a page with a form, and the script tags of a page. Pure. The views only hold the fields and the
// button; sending, messages, the trap for bots and Turnstile are public/_core/form.js. The browser talks to the platform
// itself: sent through the Worker, every visitor would share one address and with it the platform's limit per address.
import { escapeHtml } from './html.js';
import { safeHref } from './urls.js';

/** "電話 …、信箱 …" as links, or '' when the site has neither. */
export function contactLinks({ site }) {
  const link = (label, text, url) => (text && safeHref(url) ? `${label} <a href="${escapeHtml(url)}">${escapeHtml(text)}</a>` : '');
  return [link('電話', site.phone, site.phone_url), link('信箱', site.email, site.email_url)].filter(Boolean).join('、');
}

/** The end of every form. The status line is there from the start, or a screen reader would not read what is put into it. */
export function formEnd(cfg) {
  const links = contactLinks(cfg);
  return `<div class="core-trap" aria-hidden="true"><label for="core-website">請不要填寫這一欄</label><input id="core-website" name="website" type="text" tabindex="-1" autocomplete="off"></div>
<p class="core-status" role="status"></p>
${links && `<p class="core-contact" hidden>也可以直接聯絡我們：${links}</p>\n`}<noscript><p class="core-status">這個表單需要瀏覽器開啟 JavaScript 才能送出。${links && `也可以直接聯絡我們：${links}`}</p></noscript>
`;
}

/** The lines for <head>. `form` is the key of the page's form, `anyForm` says that some page has one: then every page keeps
    the campaign of the visit (utm_*) for it. `count`: this page may be reported as a page view. `menu`: it has a menu that folds away. */
export function scripts({ cfg, form, anyForm, count, menu }) {
  const tag = (name, data) => `<script src="/_core/${name}.js" defer${Object.entries(data).map(([k, v]) => (v ? ` data-${k}="${escapeHtml(v)}"` : '')).join('')}></script>`;
  const api = { api: cfg.apiOrigin, key: cfg.publishableKey };
  return [
    ...(menu ? [tag('menu', {})] : []),
    ...(cfg.traffic || anyForm ? [tag('visit', cfg.traffic && count ? api : {})] : []),
    ...(form ? ['<link rel="stylesheet" href="/_core/form.css">', tag('form', { ...api, form, turnstile: cfg.turnstileSiteKey })] : []),
  ];
}
