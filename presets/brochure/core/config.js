// Reads site.config.json into the shape the core uses. Throws on a value that could weaken the page or the CSP.

/** A bare origin: https, or http on this machine for local work. '' when it is anything else. */
export function originOf(v) {
  let u;
  try { u = new URL(v); } catch { return ''; }
  const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) return '';
  return u.origin === v && !/[*;,'"\s]/.test(v) ? v : '';
}

const text = (v) => (typeof v === 'string' ? v : '');

export function readConfig(raw) {
  const cfg = { lang: text(raw.lang) || 'zh-Hant-TW', timeZone: text(raw.timeZone) || 'Asia/Taipei', publishableKey: text(raw.publishableKey) };
  for (const k of ['siteUrl', 'apiOrigin', 'imageOrigin']) {
    cfg[k] = originOf(raw[k]);
    if (!cfg[k]) throw new Error(`site.config.json: ${k} must be an origin such as https://www.example.com, without a path`);
  }
  if (!/^pk_[A-Za-z0-9_]{8,}$/.test(cfg.publishableKey)) throw new Error('site.config.json: publishableKey must look like pk_...');
  if (!/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(cfg.lang)) throw new Error('site.config.json: lang must be a language tag');
  try { new Intl.DateTimeFormat('en', { timeZone: cfg.timeZone }); } catch { throw new Error('site.config.json: timeZone is not a known time zone'); }
  const c = raw.contact ?? {};
  cfg.site = {
    name: text(raw.name), description: text(raw.description),
    phone: text(c.phone), phone_url: c.phone ? `tel:${text(c.phone).replace(/[^0-9+]/g, '')}` : '',
    email: text(c.email), email_url: c.email ? `mailto:${text(c.email)}` : '',
    address: text(c.address), hours: text(c.hours),
  };
  if (!cfg.site.name) throw new Error('site.config.json: name is required');
  cfg.shareImage = text(raw.shareImage);
  cfg.pages = raw.pages ?? {};
  return cfg;
}
