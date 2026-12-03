// The AI edit INTAKE (v0.12.0, docs/DECISIONS.md D36): the one call that sends the owner's own words to the AI edit orchestrator.
//   POST {intake}/v1/shops/{shop}/design-requests   Authorization: Bearer <admin token>, Idempotency-Key, {site: "admin", text}
//   201 {request_id, status, prompt_flags[], queued} | 200 the same (an idempotent replay)
// The intake is reached same-origin through the nginx proxy `/ai-edit/` (lib/api.js aiEdit; the CSP connect-src stays 'self'). It checks the person with the
// PLATFORM (the owner holds design.request and design.approve); this file checks nothing about permissions (core/design-compose.js does, first).
// Builds no DOM. Everything the page may use from an answer is a plain object built here (ids and enums checked); the raw body, the status line and the
// error text of the service never leave this file: a failure is reduced to {status, code, retryAfter}, and the core answers with FIXED wording.
import { takeApi, ApiError } from "./api.js";

const { aiEdit } = takeApi(); // boot phase only (lib/api.js)
import { cleanText, FLAGS } from "./design-history.js";
import { isId } from "./versionpreview.js";
import { intentKeeper } from "./idempotency-key.js";

export const TEXT_MAX = 4000;
/** The only site the first version offers (the storefront needs the platform's preview CORS work first). */
export const SITE = "admin";

const codePoints = (s) => Array.from(s).length;

/**
 * The text the person typed -> {ok: true, value} (trimmed, control and bidirectional-override characters removed, line breaks kept) or {ok: false, code}.
 * code: "required" (nothing left) | "too_long" (more than 4000 characters; `length` says how many) | "type" (not a string).
 */
export function validateText(raw) {
  if (typeof raw !== "string") return { ok: false, code: "type", length: 0 };
  const value = cleanText(raw, 1_000_000, true).trim();
  const length = codePoints(value);
  if (!length) return { ok: false, code: "required", length: 0 };
  if (length > TEXT_MAX) return { ok: false, code: "too_long", length };
  return { ok: true, value, length };
}
/** How many characters the intake will count for this input (the counter on the page). */
export const textLength = (raw) => (typeof raw === "string" ? codePoints(cleanText(raw, 1_000_000, true).trim()) : 0);

// One kept Idempotency-Key per text (the keeper of lib/idempotency-key.js): a press whose outcome is UNKNOWN (network, 5xx) is repeated with the same key, so
// the intake answers 200 with the first answer instead of creating a second request; a definite answer (created or refused) forgets the key.
let keeper = intentKeeper();
const sig = (shopID, text) => `${shopID}\n${text}`;

// The draft text of the submit page (v0.12.0): in memory only, for ONE person in ONE shop. lib/session.js calls clearDraft() on sign-in, sign-out, session loss and user change (like
// clearReviewBasis), so a text one person began never shows for the next person who signs in on the same browser (also the kept Idempotency-Keys go).
let draft = { shop: 0, user: 0, text: "" };
export const draftGet = (shop, user) => (draft.shop === shop && draft.user === user && shop && user ? draft.text : "");
export const draftSet = (shop, user, text) => { draft = shop && user ? { shop, user, text: typeof text === "string" ? text.slice(0, 20000) : "" } : { shop: 0, user: 0, text: "" }; };
export function clearDraft() { draft = { shop: 0, user: 0, text: "" }; keeper = intentKeeper(); }

/** The request failure reduced to what the core needs. status 0 = the answer never arrived (network, or an error page that is not from the service). */
export function failure(e) {
  if (e instanceof ApiError) return { status: e.status, code: typeof e.code === "string" ? e.code : "", retryAfter: Number.isFinite(e.retryAfter) ? e.retryAfter : 0 };
  return { status: 0, code: "", retryAfter: 0 };
}

/** The 200 / 201 body -> {requestId, status, flags, queued} or null when it is not what the contract says. */
export function normalizeCreated(d) {
  if (!d || typeof d !== "object" || !isId(d.request_id)) return null;
  return {
    requestId: d.request_id,
    status: typeof d.status === "string" ? cleanText(d.status, 40) : "",
    flags: Array.isArray(d.prompt_flags) ? [...new Set(d.prompt_flags.filter((f) => FLAGS.includes(f)))] : [],
    queued: d.queued === true,
  };
}

/** What submit() throws: only the status, the service's error code (a short enum string) and Retry-After; never a body or a message. */
export class IntakeError extends Error {
  constructor({ status, code, retryAfter }) { super("intake"); this.name = "IntakeError"; this.status = status; this.code = code; this.retryAfter = retryAfter; }
}

/** Sends the (already validated) text. Resolves to {requestId, status, flags, queued, replayed}; throws an IntakeError. */
async function submit(shopID, text) {
  const k = sig(shopID, text);
  const key = keeper.pick(k);
  const headers = key ? { "Idempotency-Key": key } : undefined; // no secure random source: no header (a plain, non-deduplicated send), never a guessable key
  let res;
  try {
    res = await aiEdit("POST", `/shops/${shopID}/design-requests`, { site: SITE, text }, headers);
  } catch (e) {
    const f = failure(e);
    if (f.status !== 0 && f.status < 500) keeper.settle(k); // a definite refusal: the next press is a new decision
    throw new IntakeError(f);
  }
  const made = normalizeCreated(res.data);
  if (!made) throw new IntakeError({ status: 0, code: "bad_answer", retryAfter: 0 }); // an answer that is not the contract's: keep the key (the request may exist)
  keeper.settle(k);
  return { ...made, replayed: res.status === 200 || Boolean(res.headers && res.headers.get && res.headers.get("Idempotency-Replayed") === "true") };
}

/** Boot phase only (lib/boot.js, D19): the core page takes it once; nothing imported later can send to the intake. */
import { capability } from "./boot.js";
export const takeIntakeApi = capability("design intake api", Object.freeze({ submit }));
