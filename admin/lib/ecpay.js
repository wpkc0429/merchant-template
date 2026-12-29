// The shop's own ECPay credentials (CORE, docs/DECISIONS.md D31). The ONLY place where HashKey and HashIV are put into a request body.
//   GET /admin/sites/{id}/ecpay-credentials  (payment_credential.manage = the owner)
//        -> {configured, merchant_id, choose_payment, hash_key_configured, hash_iv_configured, updated_at, environment, checkout_host, production_available, production_blockers}
//        HashKey and HashIV are NEVER in a response; only whether they are set.
//   PUT  same path {merchant_id, hash_key?, hash_iv?, choose_payment?}   an empty or absent hash_key / hash_iv keeps the stored one; the first save needs both.
//        409 production_payments_pending {count}: customers are paying with the stored keys, nothing was stored; confirm_pending_payments: true stores all the same
//        (an older platform never answers this, so the field is never sent to it).
// The calls are behind a boot-phase capability (takeEcpayApi): nothing imported after sealApi() can call them. A response is reduced to a whitelist of
// fields, so even a platform that sent a secret by mistake could not reach the screen. No logging, no storage here (scripts/check-layers.mjs, D31).
import { takeApi } from "./api.js";
import { capability } from "./boot.js";
import { trimEdges, hasControl } from "./shop-settings.js";

const { api } = takeApi(); // boot phase only (lib/api.js)

export const MERCHANT_ID_MAX = 191;
export const HASH_MAX = 64;
export const CHOOSE_PAYMENT = Object.freeze(["Credit", "ALL", "WebATM", "ATM", "CVS", "BARCODE", "ApplePay"]);
export const ENVIRONMENTS = Object.freeze(["default", "stage", "production"]);
export const BLOCKERS = Object.freeze(["deployment_disabled", "not_configured", "stage_merchant_id"]);

const len = (s) => { let n = 0; for (const _ of String(s)) n++; return n; }; // eslint-disable-line no-unused-vars
/**
 * What the form may send. `firstTime`: nothing is stored yet, so both hashes are required. Returns {ok, value} where value has only the keys to send
 * (a blank hash is OMITTED = keep), or {ok:false, fields:{pointer: code}} with codes "required" | "long" | "control". Values are never echoed.
 */
export function validateCredentials(raw, { firstTime = false, currentChoose = "" } = {}) {
  const fields = {};
  const merchant = trimEdges(raw?.merchantId ?? ""), key = trimEdges(raw?.hashKey ?? ""), iv = trimEdges(raw?.hashIv ?? "");
  if (!merchant) fields["/merchant_id"] = "required";
  else if (hasControl(merchant)) fields["/merchant_id"] = "control";
  else if (len(merchant) > MERCHANT_ID_MAX) fields["/merchant_id"] = "long";
  for (const [p, v] of [["/hash_key", key], ["/hash_iv", iv]]) {
    if (!v) { if (firstTime) fields[p] = "required"; } else if (hasControl(v)) fields[p] = "control"; else if (len(v) > HASH_MAX) fields[p] = "long";
  }
  const choose = typeof raw?.choosePayment === "string" ? raw.choosePayment : "";
  if (choose && !/^[A-Za-z]{2,24}$/.test(choose)) fields["/choose_payment"] = "control";
  if (Object.keys(fields).length) return { ok: false, fields };
  const value = { merchant_id: merchant };
  if (key) value.hash_key = key;
  if (iv) value.hash_iv = iv;
  if (choose !== (currentChoose || "")) value.choose_payment = choose === "" ? null : choose;
  return { ok: true, value };
}

const path = (shopID) => `/admin/sites/${encodeURIComponent(shopID)}/ecpay-credentials`;
const str = (v) => (typeof v === "string" ? v : "");
function pick(d) {
  const o = d && typeof d === "object" ? d : {};
  const env = ENVIRONMENTS.includes(o.environment) ? o.environment : "";
  return Object.freeze({
    configured: o.configured === true,
    merchantId: str(o.merchant_id),
    choosePayment: typeof o.choose_payment === "string" ? o.choose_payment : "",
    hashKeySet: o.hash_key_configured === true,
    hashIvSet: o.hash_iv_configured === true,
    updatedAt: str(o.updated_at),
    // The environment block comes from a newer platform (ecpay-per-shop-environment). Without it `environment` is "" and the screen hides the whole block.
    environment: env,
    checkoutHost: str(o.checkout_host).slice(0, 255),
    productionAvailable: o.production_available === true,
    blockers: Object.freeze((Array.isArray(o.production_blockers) ? o.production_blockers : []).filter((b) => BLOCKERS.includes(b))),
  });
}
const get = async (shopID) => pick(await api("GET", path(shopID)));
/** `value` came out of validateCredentials(). The request body is built here and nowhere else. */
const put = async (shopID, value, { confirmPending = false } = {}) => pick(await api("PUT", path(shopID), { ...value, ...(confirmPending ? { confirm_pending_payments: true } : {}) }));
/** Boot phase only (lib/boot.js, D19): core/settings.js takes it once. */
export const takeEcpayApi = capability("ecpay api", Object.freeze({ get, put }));
