// The submit page of the AI edit (CORE, v0.12.0, docs/DECISIONS.md D36): #/design/new, where the shop owner describes a change in their own words.
// It is CORE-OWNED, like the profile (D21) and the settings (D31): no ctx function, no route id the design layer can map a view to, no copy key (the wording is in
// lib/fixed-text.js, `dc.*`). Why the core draws it: the text leaves for a service that is not the platform, and the privacy notice, the "nothing goes live before you
// approve" sentence and the error wording must not be something a design edit can hide or reword. This module is the controller; ui/design-compose.js draws.
//
// What it guarantees: the permission (design.request AND design.approve, the same pair the intake checks with the platform: the owner) is checked here before anything
// is sent, then the preview host (read-only: nothing is sent), then the text is validated by lib/design-intake.js (never sent empty or over 4000 characters), and
// every failure is reduced to {status, code, retryAfter} and answered with FIXED wording (coreText `dc.err.*`): the service's own message and body never get here.
// The text the person typed is KEPT after any failure (and across a page change, in memory only: no storage, no log) until a request was created.
// The API calls come from boot-phase capabilities (lib/boot.js, D19). No logging, no storage here.
import { session } from "../lib/session.js";
import { can } from "../lib/perm.js";
import { isReadOnly } from "../lib/preview.js";
import { coreText } from "../lib/fixed-text.js";
import * as dh from "../lib/design-history.js";
import { takeIntakeApi, validateText, textLength, TEXT_MAX, IntakeError, draftGet, draftSet, clearDraft } from "../lib/design-intake.js";
import { navigate } from "../lib/router.js";
import { ActionError } from "./errors.js";
import { genericError } from "./design-history.js";
import { composePage } from "../ui/design-compose.js";

const intake = takeIntakeApi(); // boot phase only (lib/boot.js, D19)

const S = () => session.shopID;
/** Statuses of a request that is still running on its site: the platform allows one at a time (409 request_in_progress); `escalated` is history and does not count. */
const ACTIVE = ["drafting", "previewing", "awaiting_approval", "approved"];
const fail = (message, reason, status, extra) => Object.assign(new ActionError(reason === "rate_limited" ? "limit" : reason.startsWith("invalid") ? "invalid" : "state", message, { reason, status }), extra || {});

const waitText = (sec) => {
  const s = Math.max(1, Math.ceil(sec || 60));
  return s < 60 ? coreText("dc.wait.sec", { n: s }) : coreText("dc.wait.min", { n: Math.ceil(s / 60) });
};

/** A failed send -> an ActionError with fixed wording (and `reason` = the service's error code, `keepText: true`). Every error code of the intake has its own sentence. */
export function submitError(e) {
  if (e && e.isActionError) return e;
  if (!(e instanceof IntakeError)) return fail(coreText("dc.err.network"), "network", 0);
  const { status, code, retryAfter } = e;
  const k = (key, params) => fail(coreText(key, params), code || "error", status);
  if (status === 0) return fail(coreText("dc.err.network"), "network", 0);
  switch (code) {
    case "invalid_json": case "invalid_idempotency_key": case "unsupported_media_type": case "invalid_site": return k("dc.err.format");
    case "unauthenticated": return k("dc.err.auth");
    case "requester_not_permitted": return k("dc.err.owner");
    case "ai_edit_not_enabled": return k("dc.err.notEnabled");
    case "request_in_progress": return k("dc.err.inProgress");
    case "body_too_large": case "text_too_long": return k("dc.err.tooLarge");
    case "text_required": return k("dc.v.required");
    case "idempotency_key_reused": return k("dc.err.reused");
    case "validation_failed": return k("dc.err.rejected");
    case "rate_limited": return fail(coreText("dc.err.rate", { wait: waitText(retryAfter) }), code, status, { retryAfter });
    case "daily_cap_reached": return k("dc.err.daily");
    case "platform_unavailable": return k("dc.err.platform");
    case "ai_edit_disabled": return k("dc.err.disabled");
    case "queue_full": return k("dc.err.queue");
    case "base_unavailable": return k("dc.err.base");
    case "platform_busy": return fail(coreText("dc.err.busy", { wait: waitText(retryAfter || 30) }), code, status, { retryAfter });
    default: break;
  }
  // No (known) code: the answer did not come from the service (a proxy error page, a missing proxy) or it is an error the contract does not list.
  if (status === 401) return fail(coreText("dc.err.auth"), "unauthenticated", status);
  if (status === 403) return fail(coreText("dc.err.owner"), "requester_not_permitted", status);
  if (status === 413) return fail(coreText("dc.err.tooLarge"), "body_too_large", status);
  if (status === 429) return fail(coreText("dc.err.rate", { wait: waitText(retryAfter) }), "rate_limited", status, { retryAfter });
  if (status === 404 || status === 405 || status === 502 || status === 503 || status === 504) return fail(coreText("dc.err.unavailable"), "unavailable", status);
  return fail(coreText("dc.err.generic"), "error", status);
}

// The draft survives a page change (a person who opens the history to check something does not lose a long text) but only in memory, only for this shop, and only until a request was created.
// It is keyed by shop AND person and cleared with the session (lib/session.js), so another owner of the same shop never sees it.
const U = () => (session.user ? session.user.id : 0);
const draftFor = () => draftGet(S(), U());

const readFailure = (e) => genericError(e);

/** What the page needs from the core. `alive` says whether the route is still the current one; `query` is the route query (`from` = a finished request to start from). */
export const controller = (alive, query = {}) => Object.freeze({
  alive,
  max: TEXT_MAX,
  readOnly: isReadOnly(),
  /** The owner (design.request and design.approve). Anyone else gets the notice, not the form. */
  canSubmit: () => can("design.request") && can("design.approve"),
  length: (raw) => textLength(raw),
  draft: draftFor,
  setDraft: (text) => draftSet(S(), U(), text),
  /** {enabled, active: {id} | null, from: string | null}. A failure of the state read is an error (the page offers a retry); the list and the `from` read are best effort. */
  load: async () => {
    let state;
    try { state = dh.normalizeState(await dh.fetchState(S()), "admin"); } catch (e) { throw readFailure(e); }
    let active = null, from = null;
    try {
      const q = dh.listQuery({ site: "admin", pageSize: 20 });
      const list = dh.normalizePage(await dh.fetchRequests(S(), q));
      const a = list.requests.find((r) => ACTIVE.includes(r.status));
      if (a) active = { id: a.id };
    } catch { /* the intake answers 409 request_in_progress if there is one */ }
    const id = typeof query.from === "string" ? query.from : "";
    if (id && dh.isId(id) && !draftFor()) {
      try { const r = dh.normalizeRequest(await dh.fetchRequest(S(), id), []); if (r.promptText) from = Array.from(r.promptText).slice(0, TEXT_MAX).join(""); } catch { /* start empty */ }
    }
    return { enabled: state.designEnabled === true, active, from };
  },
  validate: (raw) => { const r = validateText(raw); return r.ok ? { ok: true } : { ok: false, code: r.code, message: coreText(`dc.v.${r.code}`, { n: r.length }) }; },
  /** Resolves to {requestId, flags}; throws an ActionError. The text is validated again here (the page's check is only UX). */
  submit: async (raw) => {
    if (!can("design.request") || !can("design.approve")) throw fail(coreText("dc.err.owner"), "requester_not_permitted", 403);
    if (isReadOnly()) throw fail(coreText("pv.readOnly"), "read_only", 403); // nothing is sent from a preview host
    const v = validateText(raw);
    if (!v.ok) throw fail(coreText(`dc.v.${v.code}`, { n: v.length }), "invalid_input", 422);
    try {
      const r = await intake.submit(S(), v.value);
      clearDraft();
      return { requestId: r.requestId, flags: r.flags };
    } catch (e) { throw submitError(e); }
  },
  go: (path) => navigate(path),
});

/** The page element (it loads itself). */
export const mountDesignCompose = (alive = () => true, match = {}) => composePage(controller(alive, match && match.query ? match.query : {}));
