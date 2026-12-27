// The owner's redirects, asked from the platform one address at a time, only for addresses this site does not have. Answers
// stay in the memory of this Worker instance. They are not written to KV: its free limit counts writes, and content needs them.
const KEEP = 300_000;    // an answer, "no redirect" too
const PAUSE = 60_000;    // after the platform failed to answer; also the time that MAX_ASKED counts for
const MAX_ASKED = 30;    // bots try many addresses, and the platform's limit is shared with the content
const MAX_KEPT = 500;
const TIMEOUT = 1_500;

export function createRedirects({ api, now }) {
  const kept = new Map();
  let from = -Infinity, asked = 0, pausedUntil = -Infinity;

  async function ask(path) {
    const old = kept.get(path);
    if (old && now() < old.until) return old.answer;
    if (now() - from >= PAUSE) { from = now(); asked = 0; }
    if (now() < pausedUntil || asked >= MAX_ASKED) return undefined;
    asked++;
    const r = await api.redirect(path, TIMEOUT);
    if (!r.ok && r.status !== 404) { pausedUntil = now() + PAUSE; return undefined; }
    const answer = r.ok && typeof r.data?.to === 'string' ? { to: r.data.to, status: r.data.status_code === 302 ? 302 : 301 } : null;
    if (kept.size >= MAX_KEPT) kept.clear();
    kept.set(path, { answer, until: now() + KEEP });
    return answer;
  }

  /** { to, status }, null when there is none, or undefined when nobody can say right now. `pathname` is that of a URL; the
      owner may have written an address with other letters than a-z either as it reads or as %-codes. */
  return async function find(pathname) {
    if (pathname.length > 512 || pathname.startsWith('//')) return null; // no redirect can have such an address
    let readable = pathname;
    try { readable = decodeURI(pathname); } catch { /* not %-codes */ }
    for (const path of new Set([readable, pathname])) {
      const answer = await ask(path);
      if (answer !== null) return answer;
    }
    return null;
  };
}
