// Version preview API (platform change design-history, D25): the two routes the core uses.
//   POST /admin/sites/{id}/design/requests/{requestId}/version-preview  -> 202 {id, status: "queued", ...}
//   GET  /admin/sites/{id}/design/version-previews/{previewId}          -> the preview (`origin` only for the person who asked)
// Everything the design layer receives is the plain object normalize() returns: no shop id, no token, no raw response.
import { takeApi } from "./api.js";

const { api } = takeApi(); // boot phase only: sealed before the design layer loads (lib/api.js)

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isId = (v) => typeof v === "string" && UUID_RE.test(v);

const base = (shopID) => `/admin/sites/${shopID}/design`;
export const createVersionPreview = (shopID, requestId) => api("POST", `${base(shopID)}/requests/${requestId}/version-preview`);
export const fetchVersionPreview = (shopID, previewId) => api("GET", `${base(shopID)}/version-previews/${previewId}`);

const RULE_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}$/;
const ACTIVE = new Set(["queued", "claimed", "ready"]);

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
// Where THIS admin is served from, read once when the module loads (the boot phase, before any design code runs; the design layer cannot change it afterwards).
// Local development only: an admin on a loopback host (http://127.0.0.1:..., http://localhost:...) may be shown a loopback preview link in the core-drawn review dialog (ui/design-review.js; a design view's h() link still needs https, ui/kit.js), because a locally
// run platform hands out a local preview origin. An admin on any other host (every real deployment) stays strict. null when there is no window (tests).
const HOME = (() => {
  try {
    const l = globalThis.location;
    return l && typeof l.hostname === "string" ? { hostname: l.hostname, protocol: String(l.protocol) } : null;
  } catch { return null; }
})();
const isLoopbackHome = (home) => !!home && (home.protocol === "http:" || home.protocol === "https:") && LOOPBACK.has(String(home.hostname).toLowerCase());

/**
 * An origin the browser may be sent to: https only, scheme + host only (no path, query, fragment or credentials), a real DNS name (a dot inside, no trailing dot,
 * no IP literal). "" otherwise. The one exception (local development): when the admin itself is served from a loopback host, an http or https origin whose host is
 * EXACTLY localhost, 127.0.0.1 or [::1] is accepted too (any port); lookalikes (localhost.evil.com, 127.0.0.1.evil.com), 0.0.0.0 and other IPs are still refused.
 * `home` is the admin's own {hostname, protocol} (a test passes one; the default is what the page was loaded from).
 */
export function safeOrigin(v, home = HOME) {
  try {
    const u = new URL(String(v));
    if (u.protocol !== "https:" && u.protocol !== "http:") return "";
    if (u.username || u.password || u.search || u.hash || (u.pathname && u.pathname !== "/")) return "";
    const host = u.hostname;
    if (LOOPBACK.has(host)) return isLoopbackHome(home) ? u.origin : "";
    if (u.protocol !== "https:") return "";
    if (!host.includes(".") || host.endsWith(".") || host.startsWith("[") || /^[0-9.]+$/.test(host)) return "";
    return u.origin;
  } catch { return ""; }
}

/**
 * The API object -> what a screen gets. state: waiting (queued, claimed) | ready | failed | expired (expired, superseded, or past
 * expires_at by the clock). `origin` only when the platform sent it (the person who asked, ready, not expired) and it is a plain origin.
 * `readOnly` is always true. failureDetail and failureRuleIds are DATA: render them as text.
 */
export function normalize(d, now = Date.now()) {
  const exp = Date.parse(d.expires_at);
  let status = String(d.status || "");
  if (ACTIVE.has(status) && Number.isFinite(exp) && exp <= now) status = "expired";
  const state = status === "queued" || status === "claimed" ? "waiting" : status === "ready" ? "ready" : status === "failed" ? "failed" : "expired";
  return {
    id: String(d.id || ""), site: d.site === "admin" ? "admin" : "storefront",
    requestId: String(d.target_request_id || ""), tag: String(d.target_tag || ""),
    status, state, superseded: status === "superseded",
    failureCode: d.failure_code ? String(d.failure_code).slice(0, 80) : "",
    failureDetail: d.failure_detail ? String(d.failure_detail).slice(0, 300) : "",
    failureRuleIds: Array.isArray(d.failure_rule_ids) ? d.failure_rule_ids.map(String).filter((x) => RULE_RE.test(x)).slice(0, 20) : [],
    coreVersion: String(d.core_version || ""),
    createdAt: d.created_at || "", readyAt: d.ready_at || null, expiresAt: d.expires_at || "",
    readOnly: true,
    origin: state === "ready" ? safeOrigin(d.origin) : "",
  };
}
