// The one source of the security headers. The Worker adds them to every response it builds; scripts/render-headers.mjs
// writes the same values to public/_headers, because Cloudflare applies that file to static files only.

const TURNSTILE = 'https://challenges.cloudflare.com';

/** `api`: a script of the page calls the platform. `turnstile`: its form has the check against bots. Only the answers that
    need them get these two; static files and every other page keep the shorter policy. */
export function securityHeaders(cfg, { api = false, turnstile = false } = {}) {
  const csp = {
    'default-src': "'none'",
    'script-src': `'self'${turnstile ? ` ${TURNSTILE}` : ''}`,
    'style-src': "'self'",
    'img-src': `'self' ${cfg.imageOrigin}`,
    'font-src': "'self'",
    'form-action': "'self'",
    'frame-ancestors': "'none'",
    'base-uri': "'none'",
    'object-src': "'none'",
    ...(api ? { 'connect-src': cfg.apiOrigin } : {}),
    ...(turnstile ? { 'frame-src': TURNSTILE } : {}),
  };
  return {
    'Content-Security-Policy': Object.entries(csp).map(([k, v]) => `${k} ${v}`).join('; '),
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'X-Frame-Options': 'DENY',
    'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
    'Permissions-Policy': 'accelerometer=(), camera=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), payment=(), usb=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
  };
}

/** Static files stay out of search engines on every host but the site's own, as the Worker's answers do: noindex for all, taken
    off again for the one host. Cloudflare applies "/*" before a rule with a host, whatever the order in the file. */
export const headersFile = (cfg) => [
  '# Derived file, do not edit: node scripts/render-headers.mjs writes it from core/headers.js and site.config.json.',
  '/*', ...Object.entries(securityHeaders(cfg)).map(([k, v]) => `  ${k}: ${v}`), '  X-Robots-Tag: noindex',
  ...(cfg.siteUrl.startsWith('https:') ? ['', `https://${new URL(cfg.siteUrl).hostname}/*`, '  ! X-Robots-Tag'] : []), '',
].join('\n');
