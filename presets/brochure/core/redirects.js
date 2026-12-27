// The owner's redirects, asked from the platform one address at a time, only for addresses this site does not have. Answers
// stay in the memory of this Worker instance. They are not written to KV: its free limit counts writes, and content needs them.
const KEEP = 300_000;    // a redirect; an older answer is still used while the platform cannot be asked
const NONE = 60_000;     // "no redirect": short, or a redirect made after somebody has seen the 404 would seem not to work
const PAUSE = 60_000;    // after the platform failed to answer; also the time that MAX_ASKED counts for
const MAX_ASKED = 30;    // addresses, of at most two requests each: the platform's limit (120 a minute) is shared with the content
const MAX_KEPT = 500;
const TIMEOUT = 1_500;
// What browsers and scanners ask for by themselves. No page was ever there, so it costs nothing.
const NEVER = /^\/(?:\.|favicon\.ico$|apple-touch-icon)|^\/\//;

const readable = (path) => { try { return decodeURI(path); } catch { return path; } };

export function createRedirects({ api, now }) {
  const kept = new Map(), running = new Map();
  let from = -Infinity, asked = 0, pausedUntil = -Infinity;

  function keep(path, answer, time) {
    kept.delete(path);
    // Full: first what says the least, "no redirect", then what is too old, then the oldest.
    for (const spare of [(e) => !e.answer, (e) => now() >= e.until, () => true]) {
      for (const [k, e] of kept) { if (kept.size < MAX_KEPT) break; if (spare(e)) kept.delete(k); }
    }
    kept.set(path, { answer, until: now() + time });
    return answer;
  }

  async function ask(path, spellings, old) {
    for (const p of spellings) {
      const r = await api.redirect(p, TIMEOUT);
      if (r.ok && typeof r.data?.to === 'string') return keep(path, { to: r.data.to, status: r.data.status_code === 302 ? 302 : 301 }, KEEP);
      if (r.ok || r.status === 404) continue;
      // No answer at all, too many questions, or a gateway without the platform behind it: leave the platform alone for a while.
      // Any other error may lie in this one address, and says nothing about the next.
      if ([0, 429, 502, 503, 504].includes(r.status)) pausedUntil = now() + PAUSE;
      return keep(path, old?.answer, PAUSE);
    }
    return keep(path, null, NONE);
  }

  /** { to, status }, null when there is none, or undefined when nobody can say right now. `path` is that of a URL, as it was
      asked for. The owner may have written an address with other letters than a-z either as it reads or as %-codes, and
      with or without the "/" at its end; the platform compares exactly. */
  return async function find(path) {
    if (path.length > 512 || NEVER.test(path)) return null;
    const old = kept.get(path);
    if (old && now() < old.until) return old.answer;
    if (running.has(path)) return running.get(path);
    if (now() - from >= PAUSE) { from = now(); asked = 0; }
    const spellings = [...new Set([path, path.replace(/(?<=.)\/$/, '')].flatMap((p) => [readable(p), p]))];
    const cost = Math.ceil(spellings.length / 2);
    if (now() < pausedUntil || asked + cost > MAX_ASKED) return old?.answer;
    asked += cost;
    const answer = ask(path, spellings, old).finally(() => running.delete(path));
    running.set(path, answer);
    return answer;
  };
}
