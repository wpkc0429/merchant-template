// The one source of the security headers. The Worker adds them to every response it builds; scripts/render-headers.mjs
// writes the same values to public/_headers, because Cloudflare applies that file to static files only.

export function securityHeaders(cfg) {
  const csp = {
    'default-src': "'none'",
    'script-src': "'self'",
    'style-src': "'self'",
    'img-src': `'self' ${cfg.imageOrigin}`,
    'font-src': "'self'",
    'form-action': "'self'",
    'frame-ancestors': "'none'",
    'base-uri': "'none'",
    'object-src': "'none'",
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

export const headersFile = (cfg) => [
  '# Derived file, do not edit: node scripts/render-headers.mjs writes it from core/headers.js and site.config.json.',
  '/*', ...Object.entries(securityHeaders(cfg)).map(([k, v]) => `  ${k}: ${v}`), '',
].join('\n');
