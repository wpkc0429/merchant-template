// The settings screens (CORE, docs/DECISIONS.md D31): /settings (time zone and admin branding, plus cards to the two screens below), /settings/payments (the shop's
// ECPay credentials) and /settings/publish-hook (the content publish hook). All three are CORE-OWNED, like the profile (D21): no ctx function, no route id the design
// layer can map a view to, no copy key (the wording is in lib/fixed-text.js, `st.*`). HashKey, HashIV, the hook URL and the signing secret never reach the design layer:
// they go from an input in a CLOSED shadow root (ui/settings-root.js) through here into ONE request body (lib/ecpay.js, lib/publish-hook.js) and are dropped.
//
// This module is the controller; ui/settings*.js draw. What it guarantees, for every function below:
//   * the permission is checked here before anything else (the UI hides things, this refuses), then the preview host (read-only, nothing is sent),
//   * input is validated by lib/ with the platform's rules, and a confirmation (core/confirm.js, fixed warning) comes before every irreversible call,
//   * a failure is reduced to {status, code, pointers} (lib/shop-settings.js failure()) and answered with FIXED text: the platform's own message, the response body and
//     the request never leave the lib module, and no value the person typed is ever put into a message.
// The API calls come from boot-phase capabilities (lib/boot.js, D19). No logging, no storage here (scripts/check-layers.mjs enforces it, D31).
import { session } from "../lib/session.js";
import { can } from "../lib/perm.js";
import { isReadOnly } from "../lib/preview.js";
import { coreText } from "../lib/fixed-text.js";
import { takeShopSettingsApi, failure, validateTimezone, validateBranding, validateCancelMode, CANCEL_MODES, TIMEZONES } from "../lib/shop-settings.js";
import { takeEcpayApi, validateCredentials, CHOOSE_PAYMENT, MERCHANT_ID_MAX, HASH_MAX } from "../lib/ecpay.js";
import { takeHookApi, validateHookUrl, URL_MAX } from "../lib/publish-hook.js";
import { intentKeeper } from "../lib/idempotency-key.js";
import { applyBranding } from "../ui/kit.js";
import { need } from "./guard.js";
import { ask } from "./confirm.js";
import { ActionError } from "./errors.js";
import { settingsPage } from "../ui/settings.js";
import { paymentsPage } from "../ui/settings-payments.js";
import { hookPage } from "../ui/settings-hook.js";

const shopApi = takeShopSettingsApi(); // boot phase only (lib/boot.js, D19)
const ecpayApi = takeEcpayApi();
const hookApi = takeHookApi();

const S = () => session.shopID;
// reason "invalid_input" = refused by the checks here (nothing was sent); "invalid" = the platform refused it.
const fail = (message, reason, status, fields) => new ActionError(reason.startsWith("invalid") ? "invalid" : reason === "rate_limited" ? "limit" : "state", message, { reason, status, fields });
const readOnlyFail = () => fail(coreText("pv.readOnly"), "read_only", 403);
const mustWrite = () => { if (isReadOnly()) throw readOnlyFail(); };

/**
 * A failed call -> an ActionError with calm FIXED wording. `opts.fields`: {pointer: text key}; `opts.codes`: {platform detail code: text key};
 * `opts.byStatus`: {status: text key} for the screen's own cases. Nothing the platform or the person wrote is used.
 */
function friendly(e, opts = {}) {
  if (e && e.isActionError) return e;
  const f = failure(e);
  const load = opts.load === true;
  if (f.status === 0) return fail(coreText(load ? "st.err.load" : "st.err.network"), "network", 0);
  if (opts.byStatus && opts.byStatus[f.status]) return fail(coreText(opts.byStatus[f.status]), "error", f.status);
  if (f.status === 401) return fail(coreText("st.err.auth"), "unauthorized", 401);
  if (f.status === 403) return f.code === "preview_read_only" || f.code === "read_only" ? readOnlyFail() : fail(coreText("st.err.forbidden"), "denied", 403);
  if (f.status === 404 || f.status === 405) return fail(coreText(load ? "st.unavailable" : "st.err.generic"), "unavailable", f.status);
  if (f.status === 429) return fail(coreText("st.err.rate", { minutes: Math.max(1, Math.ceil((f.retryAfter || 60) / 60)) }), "rate_limited", 429);
  if ((f.status === 400 || f.status === 422) && !load) {
    const fields = {};
    for (const p of f.pointers) if (opts.fields && opts.fields[p]) fields[p] = coreText(opts.fields[p]);
    const code = f.detailCodes.find((c) => opts.codes && opts.codes[c]);
    if (code) { const m = coreText(opts.codes[code]); const first = f.pointers[0] || ""; return fail(m, "invalid", f.status, first ? { [first]: m } : undefined); }
    return fail(coreText(opts.rejected || "st.err.rejected"), "invalid", f.status, Object.keys(fields).length ? fields : undefined);
  }
  if (f.status >= 500) return fail(coreText(load ? "st.err.load" : "st.err.server"), "server_error", f.status);
  return fail(coreText(load ? "st.err.load" : "st.err.generic"), "error", f.status);
}

// ── /settings ──────────────────────────────────────────────────────────
const SHOP_FIELDS = { "/timezone": "st.err.tz", "/logo_url": "st.err.logo", "/primary_color": "st.err.color", "/accent_color": "st.err.color", "/admin_branding": "st.err.logo",
  "/admin_branding/logo_url": "st.err.logo", "/admin_branding/primary_color": "st.err.color", "/admin_branding/accent_color": "st.err.color",
  "/customer_cancel_policy": "st.err.cancel", "/customer_cancel_policy/mode": "st.err.cancel" };

const shopController = (alive) => Object.freeze({
  alive, readOnly: isReadOnly(),
  canEdit: can("site.update"),
  cards: Object.freeze({ payments: can("payment_credential.manage"), hook: can("content.manage") }),
  timezones: TIMEZONES,
  cancelModes: CANCEL_MODES,
  load: async () => { try { return await shopApi.get(S()); } catch (e) { throw friendly(e, { load: true }); } },
  /** value: "" (the platform default) or an IANA name; `current`: the stored value or null. Resolves to the new settings, or null when the person declined. */
  saveTimezone: async (value, current) => {
    need("site.update"); mustWrite();
    const v = validateTimezone(value);
    if (!v.ok) throw fail(coreText("st.v.tz"), "invalid_input", 422, { "/timezone": coreText("st.v.tz") });
    const detail = coreText("cf.tz.detail", { from: current || coreText("cf.tz.toDefault"), to: v.value || coreText("cf.tz.toDefault") });
    if (!(await ask("confirm.changeTimezone", {}, { detail }))) return null;
    try { return await shopApi.saveTimezone(S(), v.value); } catch (e) { throw friendly(e, { fields: SHOP_FIELDS }); }
  },
  /** raw: {logo_url, primary_color, accent_color}. Resolves to the new settings (the branding is applied to this page at once). */
  saveBranding: async (raw) => {
    need("site.update"); mustWrite();
    const v = validateBranding(raw);
    if (!v.ok) {
      const fields = Object.fromEntries(Object.entries(v.fields).map(([p, c]) => [p, coreText(c === "logo" ? "st.err.logo" : "st.err.color")]));
      throw fail(Object.values(fields)[0], "invalid_input", 422, fields);
    }
    let r;
    try { r = await shopApi.saveBranding(S(), v.value); } catch (e) { throw friendly(e, { fields: SHOP_FIELDS }); }
    try { applyBranding(r.branding, session.shopName); } catch { /* the page keeps working without it */ }
    return r;
  },
  /**
   * mode: one of CANCEL_MODES (the customer order cancel policy). Only {customer_cancel_policy} is sent (lib/shop-settings.js), so the time zone and the branding stay as they are.
   * No confirmation: it is a reversible setting, not an irreversible action. Resolves to the new settings.
   */
  saveCancelPolicy: async (mode) => {
    need("site.update"); mustWrite();
    const v = validateCancelMode(mode);
    if (!v.ok) throw fail(coreText("st.v.cancel"), "invalid_input", 422, { "/customer_cancel_policy/mode": coreText("st.v.cancel") });
    try { return await shopApi.saveCancelPolicy(S(), v.value); } catch (e) { throw friendly(e, { fields: SHOP_FIELDS }); }
  },
});

// ── /settings/payments ─────────────────────────────────────────────────
const PAY_FIELDS = { "/merchant_id": "st.err.merchant_id", "/hash_key": "st.err.hash_key", "/hash_iv": "st.err.hash_iv", "/choose_payment": "st.err.choose_payment" };
const PAY_CODES = { stage_merchant_id: "st.err.stage_merchant_id" };
const VALIDATION_TEXT = { required: "st.v.required", long: "st.v.long", control: "st.v.control" };

const paymentsController = (alive) => Object.freeze({
  alive, readOnly: isReadOnly(),
  limits: Object.freeze({ merchantIdMax: MERCHANT_ID_MAX, hashMax: HASH_MAX }),
  choosePayment: CHOOSE_PAYMENT,
  load: async () => { need("payment_credential.manage"); try { return await ecpayApi.get(S()); } catch (e) { throw friendly(e, { load: true }); } },
  /**
   * raw: {merchantId, hashKey, hashIv, choosePayment} straight from the inputs; `state`: what load() returned. The two hash values exist only in `raw` and in the one
   * request body; nothing here keeps, logs or echoes them. Resolves to the new state (booleans only) or null when the person declined.
   * A 409 production_payments_pending (nothing was stored: customers are paying with the stored keys) is asked about with its own fixed warning. After a yes the settings
   * are read once more: when they are not what `state` showed, or can not be read, nothing more is sent (reason "changed" / "unread").
   */
  save: async (raw, state) => {
    need("payment_credential.manage"); mustWrite();
    const first = !(state && state.hashKeySet && state.hashIvSet);
    const v = validateCredentials(raw, { firstTime: first, currentChoose: state ? state.choosePayment : "" });
    if (!v.ok) {
      const fields = {};
      for (const [p, code] of Object.entries(v.fields)) fields[p] = coreText(first && code === "required" && p !== "/merchant_id" ? "st.v.hash.required" : VALIDATION_TEXT[code] || "st.v.control");
      throw fail(Object.values(fields)[0], "invalid_input", 422, fields);
    }
    const lines = [coreText("cf.pay.detail.merchant", { id: v.value.merchant_id })];
    if (v.value.hash_key) lines.push(coreText("cf.pay.detail.key"));
    if (v.value.hash_iv) lines.push(coreText("cf.pay.detail.iv"));
    if (!v.value.hash_key || !v.value.hash_iv) lines.push(coreText("cf.pay.detail.keep"));
    if ("choose_payment" in v.value) lines.push(coreText("cf.pay.detail.choose", { value: v.value.choose_payment || coreText("st.pay.choose.default") }));
    if (!(await ask("confirm.saveEcpayCredentials", {}, { detail: lines.join("\n") }))) return null;
    const shop = S(), refused = (e) => friendly(e, { fields: PAY_FIELDS, codes: PAY_CODES });
    let paying;
    try { return await ecpayApi.put(shop, v.value); } catch (e) {
      paying = failure(e);
      if (paying.status !== 409 || paying.code !== "production_payments_pending") throw refused(e);
    }
    if (!(await ask("confirm.replaceEcpayKeys", {}, { detail: paying.count ? coreText("cf.pay.detail.pending", { n: paying.count }) : "" }))) return null;
    let now;
    try { now = await ecpayApi.get(shop); } catch (e) {
      const f = failure(e);
      throw f.status === 401 || f.status === 403 ? friendly(e) : fail(coreText("st.err.unread"), "unread", f.status);
    }
    if (S() !== shop || !state || !["merchantId", "choosePayment", "hashKeySet", "hashIvSet", "updatedAt", "environment"].every((k) => now[k] === state[k])) throw fail(coreText("st.err.changed"), "changed", 409);
    try { return await ecpayApi.put(shop, v.value, { confirmPending: true }); } catch (e) { throw refused(e); }
  },
});

// ── /settings/publish-hook ─────────────────────────────────────────────
const HOOK_CODES = { stage_merchant_id: "st.err.hookUrl" };
const hookBy = { 404: "st.err.hookGone" };
const hookErr = (e, extra = {}) => {
  const f = failure(e);
  if (f.status === 429 && f.code === "hook_daily_cap_reached") return fail(coreText("st.err.hookCap"), "limit", 429);
  if (f.status === 429 && extra.rate) return fail(coreText("st.err.hookRate"), "rate_limited", 429);
  if (f.status === 409 && extra.disabled) return fail(coreText("st.err.hookDisabled"), "state", 409);
  return friendly(e, { byStatus: extra.gone === false ? undefined : hookBy, fields: { "/url": "st.err.hookUrl" }, rejected: extra.rejected || "st.err.hookUrl", codes: HOOK_CODES });
};
const urlProblem = (code) => fail(coreText(`st.v.url.${code}`), "invalid_input", 422, { "/url": coreText(`st.v.url.${code}`) });

const rotateKey = intentKeeper();
const ROTATE_SIG = "rotate"; // one rotation intent at a time (the platform scopes the key to the shop)
const hookController = (alive) => Object.freeze({
  alive, readOnly: isReadOnly(), urlMax: URL_MAX,
  load: async () => { need("content.manage"); try { return await hookApi.get(S()); } catch (e) { throw friendly(e, { load: true }); } },
  /** raw: the URL as typed. Asks the platform to check it (nothing is saved or called), shows the host and the fixed warning, and only then saves. Resolves to the new status, or null. */
  setUrl: async (raw) => {
    need("content.manage"); mustWrite();
    const v = validateHookUrl(raw);
    if (!v.ok) throw urlProblem(v.code);
    let host;
    try { host = (await hookApi.dryRun(S(), v.value)).host; } catch (e) { throw hookErr(e, { gone: false }); }
    if (!(await ask("confirm.setPublishHook", {}, { detail: coreText("cf.hook.detail.host", { host: host || "?" }), danger: false }))) return null;
    try { return await hookApi.setUrl(S(), v.value); } catch (e) { throw hookErr(e, { gone: false }); }
  },
  setEnabled: async (enabled) => { need("content.manage"); mustWrite(); try { return await hookApi.setEnabled(S(), enabled === true); } catch (e) { throw hookErr(e); } },
  test: async () => { need("content.manage"); mustWrite(); try { return await hookApi.test(S()); } catch (e) { throw hookErr(e, { rate: true }); } },
  fire: async () => {
    need("content.manage"); mustWrite();
    if (!(await ask("confirm.fireHook", {}, { danger: false }))) return null;
    try { return await hookApi.fire(S()); } catch (e) { throw hookErr(e, { rate: true, disabled: true }); }
  },
  remove: async () => {
    need("content.manage"); mustWrite();
    if (!(await ask("confirm.deletePublishHook", {}))) return false;
    try { await hookApi.remove(S()); return true; } catch (e) { throw hookErr(e); }
  },
  /** Resolves to the new signing secret (a string, shown once by the UI and then dropped) or null when the person declined. */
  rotate: async () => {
    need("content.manage"); mustWrite();
    if (!(await ask("confirm.rotateHookSecret", {}))) return null;
    // One Idempotency-Key per rotation intent. If the answer was lost (network, 5xx) or the first request is still running (409), the key is kept, so confirming
    // again cannot rotate twice: the platform replays the first outcome, and because it never stores the secret that replay carries none (see below).
    let r;
    try { r = await hookApi.rotate(S(), rotateKey.pick(ROTATE_SIG)); } catch (e) {
      const f = failure(e);
      if (!(f.status === 0 || f.status === 408 || f.status >= 500 || (f.status === 409 && f.code === "idempotency_key_in_progress"))) rotateKey.settle(ROTATE_SIG);
      throw hookErr(e, { rate: true, rejected: "st.err.rejected" });
    }
    rotateKey.settle(ROTATE_SIG);
    if (r.issued) throw fail(coreText("st.hook.secret.issued"), "error", 200); // rotated by the earlier request, whose secret cannot be shown again
    if (!r.secret) throw fail(coreText("st.hook.secret.empty"), "error", 200);
    return r.secret;
  },
});

/** The page elements (each loads itself). `alive` says whether the route is still the current one. */
export const mountSettings = (alive = () => true) => settingsPage(shopController(alive));
export const mountSettingsPayments = (alive = () => true) => paymentsPage(paymentsController(alive));
export const mountSettingsHook = (alive = () => true) => hookPage(hookController(alive));

/** The controllers themselves, for scripts/test-settings.mjs. Like `actions` in core/actions.js they are core-only: the import map refuses every design module this file (D19). */
export const settingsControllers = Object.freeze({ shop: shopController, payments: paymentsController, hook: hookController });
