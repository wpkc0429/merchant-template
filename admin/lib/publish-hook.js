// The shop's publish hook (CORE, docs/DECISIONS.md D31): the deploy-hook URL the platform calls after content is published.
//   GET    /admin/sites/{id}/content/publish-hook                 (content.manage = the owner) -> status only; the URL is NEVER returned (a masked tail and the host)
//   PUT    same path {url} | {enabled}   (?dry_run=true validates only)       DELETE same path
//   POST   .../test | .../fire | .../signing-secret   (the secret is returned ONCE)
// The calls are behind a boot-phase capability (takeHookApi). The URL is a credential: it goes from the input field into one request body here and is never
// stored, logged or shown again. Responses are reduced to a whitelist. No logging, no storage here (scripts/check-layers.mjs, D31).
import { takeApi } from "./api.js";
import { capability } from "./boot.js";
import { trimEdges, hasControl } from "./shop-settings.js";

const { api, apiRaw } = takeApi(); // boot phase only (lib/api.js)

export const URL_MAX = 512;
/** {ok, value} or {ok:false, code: "required" | "long" | "control" | "scheme"}. The platform enforces the host allowlist; this checks the shape only. */
export function validateHookUrl(raw) {
  const v = trimEdges(raw ?? "");
  if (!v) return { ok: false, code: "required" };
  if (hasControl(v) || /\s/.test(v)) return { ok: false, code: "control" };
  if (v.length > URL_MAX) return { ok: false, code: "long" };
  if (!/^https:\/\//i.test(v)) return { ok: false, code: "scheme" };
  return { ok: true, value: v };
}

const base = (shopID) => `/admin/sites/${encodeURIComponent(shopID)}/content/publish-hook`;
const str = (v) => (typeof v === "string" ? v : "");
const int = (v) => (Number.isFinite(v) ? v : 0);
function pick(d) {
  const o = d && typeof d === "object" ? d : {};
  return Object.freeze({
    configured: o.configured === true, enabled: o.enabled === true, host: str(o.host).slice(0, 255), urlMasked: str(o.url_masked).slice(0, 300),
    lastStatus: str(o.last_status).slice(0, 40), lastHttpStatus: int(o.last_http_status), lastAttemptAt: str(o.last_attempt_at), lastSuccessAt: str(o.last_success_at),
    consecutiveFailures: int(o.consecutive_failures), disabledReason: str(o.disabled_reason).slice(0, 40), failed: o.failed === true, pending: o.pending === true,
    dailyCount: int(o.daily_count), dailyCap: int(o.daily_cap),
  });
}
const callResult = (d) => Object.freeze({ ok: d?.ok === true, result: str(d?.result).slice(0, 40), httpStatus: int(d?.http_status) });
const get = async (shopID) => pick(await api("GET", base(shopID)));
/** Validates the URL on the platform without saving or calling it. Resolves to the host only. */
const dryRun = async (shopID, url) => { const d = await api("PUT", `${base(shopID)}?dry_run=true`, { url }); return Object.freeze({ host: str(d?.host).slice(0, 255) }); };
const setUrl = async (shopID, url) => pick(await api("PUT", base(shopID), { url }));
const setEnabled = async (shopID, enabled) => pick(await api("PUT", base(shopID), { enabled: enabled === true }));
const test = async (shopID) => callResult(await api("POST", `${base(shopID)}/test`, {}));
const fire = async (shopID) => callResult(await api("POST", `${base(shopID)}/fire`, {}));
const remove = async (shopID) => { await api("DELETE", base(shopID)); };
/**
 * Resolves to {secret, issued}: the new signing secret (shown once by the caller, then dropped), or, when the same Idempotency-Key is replayed, no secret and
 * issued: true (the platform rotated on the first request and never stores the secret, so it cannot be shown again).
 */
const rotate = async (shopID, idempotencyKey = "") => {
  const d = (await apiRaw("POST", `${base(shopID)}/signing-secret`, {}, idempotencyKey ? { "Idempotency-Key": idempotencyKey } : undefined)).data;
  const secret = typeof d?.signing_secret === "string" ? d.signing_secret : "";
  return Object.freeze({ secret, issued: !secret && d?.signing_secret_issued === true });
};
/** Boot phase only (lib/boot.js, D19): core/settings.js takes it once. */
export const takeHookApi = capability("publish hook api", Object.freeze({ get, dryRun, setUrl, setEnabled, test, fire, remove, rotate }));
