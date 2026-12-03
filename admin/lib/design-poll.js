// The polling schedule of an open design request (v0.12.0, docs/DECISIONS.md D36). The platform has no push channel (no SSE, no WebSocket), so while the AI works the
// detail screen asks again, gently: every 10 s while the status is drafting or previewing (the AI is working), every 30 s while a person has to act or the publish is
// running (awaiting_approval, approved), never for a finished or handed-back request. It sleeps while the tab is hidden and checks once, at once, when the tab is shown
// again; it backs off (doubling, at most 2 minutes) after a failure and gives up after 8 failures in a row, on 401 / 403 / 404, and after one hour. It never re-sends
// anything: the check is a conditional GET (If-None-Match), so an unchanged request costs one 304 and no body.
// The module builds no DOM and reads no global itself: the clock, the timers and the visibility come in through `env` (core/design-history.js passes the real ones;
// admin/scripts/test-design-poll.mjs passes fakes).

/** Milliseconds between two checks, by the status the screen last saw. A status without an entry is not polled. */
export const POLL_MS = Object.freeze({ drafting: 10_000, previewing: 10_000, awaiting_approval: 30_000, approved: 30_000 });
export const BACKOFF_MAX_MS = 120_000;
export const MAX_FAILS = 8;
export const MAX_WATCH_MS = 60 * 60 * 1000;
/** After the tab is shown again, the earliest the next check may happen (a flickering tab must not turn into a request storm). */
export const MIN_GAP_MS = 2_000;
const GIVE_UP = new Set([401, 403, 404]);

/** The delay before the next check, or 0 when this status is not polled. `fails` = failures in a row. */
export function delayFor(status, fails = 0) {
  const base = Object.hasOwn(POLL_MS, status) ? POLL_MS[status] : 0;
  if (!base) return 0;
  return Math.min(BACKOFF_MAX_MS, base * 2 ** Math.min(Math.max(0, fails), 10));
}

/**
 * Starts watching. `check()` resolves to {changed: false} or {changed: true, request}; it throws on a failure (an error with a numeric `status` is classified).
 * `onChange(request)` receives every new version. Returns stop(): idempotent, safe from inside onChange.
 * env: {setTimer(fn, ms) -> id, clearTimer(id), now() -> ms, hidden() -> bool, onVisible(fn) -> remove()}
 */
export function startWatch({ status, check, onChange, alive = () => true, env }) {
  let stopped = false, timer = null, fails = 0, last = status, running = false, sleeping = false, lastRun = -Infinity;
  const started = env.now();
  let removeVisible = () => {};
  const stop = () => {
    if (stopped) return;
    stopped = true;
    if (timer !== null) env.clearTimer(timer);
    timer = null;
    try { removeVisible(); } catch { /* nothing to remove */ }
  };
  const safeAlive = () => { try { return alive() !== false; } catch { return false; } };
  const plan = () => {
    if (stopped) return;
    const d = delayFor(last, fails);
    if (!d || env.now() - started >= MAX_WATCH_MS) return stop();
    timer = env.setTimer(tick, d);
  };
  async function tick() {
    timer = null;
    if (stopped) return;
    if (!safeAlive()) return stop();
    if (env.hidden()) { sleeping = true; return; } // the visibility listener resumes it
    if (running) return;
    running = true; sleeping = false; lastRun = env.now();
    try {
      const r = await check();
      if (stopped || !safeAlive()) return stop();
      fails = 0;
      if (r && r.changed && r.request) {
        last = r.request.status;
        try { onChange(r.request); } catch { /* a throwing screen must not stop the schedule */ }
      }
    } catch (e) {
      if (stopped || !safeAlive()) return stop();
      const st = e && Number.isFinite(e.status) ? e.status : 0;
      fails++;
      if (GIVE_UP.has(st) || fails >= MAX_FAILS) return stop();
    } finally { running = false; }
    plan();
  }
  removeVisible = env.onVisible(() => {
    if (stopped || !sleeping || env.hidden()) return;
    if (timer !== null) { env.clearTimer(timer); timer = null; }
    const wait = Math.max(0, MIN_GAP_MS - (env.now() - lastRun));
    timer = env.setTimer(tick, wait);
  });
  plan();
  return stop;
}
