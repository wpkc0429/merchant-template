// A fresh `Idempotency-Key` for one admin write the platform can deduplicate (points adjust, signing-secret rotation; docs/CORE-CHANGELOG.md).
// 8-255 visible ASCII characters is what the platform accepts; a UUID (36) or 32 hex characters are well inside that. Returns "" when the browser
// has no secure random source: the caller then sends no header at all, which is the platform's unchanged, non-deduplicated behaviour (never a guessable key).
/** @returns {string} a new random key, or "" when none can be made safely. */
export function newIdempotencyKey() {
  const c = globalThis.crypto;
  try {
    if (c && typeof c.randomUUID === "function") return c.randomUUID();
    if (c && typeof c.getRandomValues === "function") {
      const b = c.getRandomValues(new Uint8Array(16));
      return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
    }
  } catch { /* fall through: no key */ }
  return "";
}

/** How long a kept key may be reused (the platform keeps one for 24 h; a person who comes back later is making a new decision). */
export const INTENT_MAX_AGE_MS = 30 * 60 * 1000;

/** The most intents kept at once (a person adjusts a handful of members at a time); the oldest is dropped beyond this. */
export const INTENT_MAX_KEPT = 20;

/**
 * Keeps the key of each write intent across attempts. `sig` identifies what is being sent (the same values -> the same key); intents with
 * different signatures never affect each other (member A's unknown outcome survives member B's success).
 * pick(sig): the kept key when that signature has one that is young enough, else a new one (which is then kept). settle(sig): forget that signature's key.
 * An attempt whose outcome is unknown keeps the key (so a re-submit is deduplicated); success or a definite refusal settles it.
 */
export function intentKeeper(now = () => Date.now()) {
  const kept = new Map(); // sig -> {key, at}, insertion order = age
  const prune = () => {
    const t = now();
    for (const [s, v] of kept) if (t - v.at >= INTENT_MAX_AGE_MS) kept.delete(s);
    while (kept.size >= INTENT_MAX_KEPT) kept.delete(kept.keys().next().value);
  };
  return {
    pick(sig) {
      const k = kept.get(sig);
      if (k && now() - k.at < INTENT_MAX_AGE_MS) return k.key;
      kept.delete(sig);
      const key = newIdempotencyKey();
      if (key) { prune(); kept.set(sig, { key, at: now() }); }
      return key;
    },
    settle(sig) { kept.delete(sig); },
  };
}
