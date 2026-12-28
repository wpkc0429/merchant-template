// The only code that talks to the platform API. Every failure (network, timeout, redirect, status, JSON, shape) becomes
// { ok: false }, so no caller needs a try/catch. Redirects are not followed: the preview token must never reach another host.

const etagOf = (r) => /^(?:W\/)?"([A-Za-z0-9_-]{1,64})"$/.exec(r.headers.get('etag') ?? '')?.[1] ?? '';

export function createApi(cfg, fetchFn) {
  async function get(path, { timeout, headers = {} }) {
    try {
      const r = await fetchFn(cfg.apiOrigin + path, {
        headers: { Accept: 'application/json', 'X-Publishable-Key': cfg.publishableKey, ...headers },
        redirect: 'manual', signal: AbortSignal.timeout(timeout),
      });
      if (r.status !== 200) { await r.body?.cancel(); return { ok: false, status: r.status }; }
      const text = await r.text();
      return { ok: true, status: 200, etag: etagOf(r), text, data: JSON.parse(text) };
    } catch (e) {
      return { ok: false, status: 0, reason: e?.name || 'Error' };
    }
  }
  return {
    form: (key, timeout) => get(`/api/v1/site/forms/${key}/definition`, { timeout }),
    redirect: (path, timeout) => get(`/api/v1/site/seo/redirect?path=${encodeURIComponent(path)}`, { timeout }),
    list: (etag, timeout) => get('/api/v1/site/content', { timeout, headers: etag ? { 'If-None-Match': `"${etag}"` } : {} }),
    doc: (key, timeout) => get(`/api/v1/site/content/${key}`, { timeout }),
    draft: (key, token, timeout) => get(`/api/v1/site/content/${key}/preview`, { timeout, headers: { 'X-Preview-Token': token } }),
  };
}
