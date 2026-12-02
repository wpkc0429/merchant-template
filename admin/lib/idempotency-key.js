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

/**
 * Keeps the key of ONE write intent across attempts. `sig` identifies what is being sent (the same values -> the same key).
 * pick(sig): the kept key when the signature is the same and young enough, else a new one (which is then kept). settle(): forget it.
 * An attempt whose outcome is unknown keeps the key (so a re-submit is deduplicated); success or a definite refusal settles it.
 */
export function intentKeeper(now = () => Date.now()) {
  let kept = null;
  return {
    pick(sig) {
      if (kept && kept.sig === sig && now() - kept.at < INTENT_MAX_AGE_MS) return kept.key;
      const key = newIdempotencyKey();
      kept = key ? { sig, key, at: now() } : null;
      return key;
    },
    settle() { kept = null; },
  };
}
