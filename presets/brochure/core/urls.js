// URL checks. safeHref and the absolute branch of safeImage give the same answers as the storefront template's
// public/commerce/content.js (safeHref, safeImageSrc); tests/urls.test.mjs runs one list of cases against both.

const SCHEMES = new Set(['http', 'https', 'mailto', 'tel']);
const hasControl = (s) => /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(s) || /^\s|\s$/.test(s);

/** The value when it is a safe link target, else ''. */
export function safeHref(v) {
  if (typeof v !== 'string' || !v || v.length > 2048 || hasControl(v)) return '';
  if (v[0] === '#') return v;
  if (v[0] === '\\' || /^\/[/\\]/.test(v)) return '';
  if (v[0] === '/') return v;
  const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(v);
  if (scheme) return SCHEMES.has(scheme[1].toLowerCase()) ? v : '';
  return /^[^/?#]*\\/.test(v) ? '' : v;
}

/** The value when it is an image of this site (/assets/...) or of the platform's image origin, else ''. */
export function safeImage(v, imageOrigin) {
  if (typeof v !== 'string' || !v || v.length > 2048 || hasControl(v) || /\s/.test(v)) return '';
  if (/^\/assets\/[A-Za-z0-9._/-]+$/.test(v)) return v.includes('..') ? '' : v;
  let u;
  try { u = new URL(v); } catch { return ''; }
  if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.username || u.password) return '';
  return imageOrigin && u.origin === imageOrigin ? v : '';
}

/** A path of this site that is safe in a Location header, else ''. */
export const safePath = (v) => (typeof v === 'string' && v.length <= 512 && /^\/(?:[a-z0-9][a-z0-9-]*(?:\/[a-z0-9][a-z0-9-]*)*)?$/.test(v) ? v : '');
