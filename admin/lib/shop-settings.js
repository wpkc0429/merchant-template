// The shop's own settings (CORE, docs/DECISIONS.md D31): time zone, the admin branding and the customer order cancel policy.
//   GET /admin/sites/{id}/settings   (site.view)    -> {site_id, timezone: string|null, effective_timezone: {name, source}, admin_branding: {logo_url, primary_color, accent_color},
//                                                       customer_cancel_policy: {mode: "off"|"unpaid_only"|"unpaid_and_unshipped", cutoff_hours_before_delivery?: 0..1440}}
//   PUT /admin/sites/{id}/settings   (site.update)  {timezone}  OR  {admin_branding}  OR  {customer_cancel_policy}   (three separate saves: each leaves the others untouched;
//                                                    an omitted key means "unchanged", and the policy object REPLACES the stored one, so the save re-reads it to carry the optional cutoff over)
// Like lib/profile.js the API calls are NOT exported by name: they sit behind a boot-phase capability (takeShopSettingsApi), so no module imported after
// sealApi() (a design module) can call them. This file also holds the one function every settings API module uses to turn a failure into the ONLY
// thing the rest of the code may see of it: {status, code, pointers, detailCodes, retryAfter}. Never the platform's message, never the request, never a body.
// No logging, no storage, no URL building from user input here (settings modules are scanned for that by scripts/check-layers.mjs, D31).
import { takeApi, ApiError } from "./api.js";
import { capability } from "./boot.js";

const { api } = takeApi(); // boot phase only (lib/api.js)

const CODE_RE = /^[a-z][a-z0-9_]{0,47}$/;
const POINTER_RE = /^(?:\/[a-z_]{1,32}){1,3}$/;
/** A failed call, reduced to data that can never carry a secret: {status (0 = no answer), code, pointers, detailCodes, retryAfter}. */
export function failure(e) {
  if (!(e instanceof ApiError)) return Object.freeze({ status: 0, code: "", pointers: Object.freeze([]), detailCodes: Object.freeze([]), retryAfter: 0, count: 0 });
  const list = Array.isArray(e.details) ? e.details : [];
  const pointers = list.map((d) => (d && typeof d.pointer === "string" && POINTER_RE.test(d.pointer) ? d.pointer : "")).filter(Boolean);
  const detailCodes = list.map((d) => (d && typeof d.code === "string" && CODE_RE.test(d.code) ? d.code : "")).filter(Boolean);
  return Object.freeze({
    status: Number.isInteger(e.status) ? e.status : 0,
    code: typeof e.code === "string" && CODE_RE.test(e.code) ? e.code : "",
    pointers: Object.freeze([...new Set(pointers)]), detailCodes: Object.freeze([...new Set(detailCodes)]),
    retryAfter: Number.isFinite(e.retryAfter) ? e.retryAfter : 0,
    count: Number.isSafeInteger(e.details?.count) && e.details.count > 0 ? e.details.count : 0, // how many (production_payments_pending); 0 = not said
  });
}

// ── validation (the platform checks again; this only saves a round trip and gives a calm message) ──
const SPACE = "\t\n\v\f\r \u0085   -     　";
const EDGE = new RegExp(`^[${SPACE}]+|[${SPACE}]+$`, "g");
/** Control characters (Cc), bidirectional overrides and isolates, implicit direction marks. */
export const CONTROL_RE = new RegExp("[\u0000-\u001F\u007F-\u009F‪-‮⁦-⁩‎‏؜]");
export const trimEdges = (s) => String(s).replace(EDGE, "");
export const hasControl = (s) => CONTROL_RE.test(String(s));

/** The time zones the screen offers (IANA names). "" = no choice of the shop (the platform default). A stored value outside the list is still shown (see ui). */
export const TIMEZONES = Object.freeze(["Asia/Taipei", "Asia/Tokyo", "Asia/Seoul", "Asia/Hong_Kong", "Asia/Shanghai", "Asia/Singapore", "Asia/Bangkok", "Asia/Manila",
  "Australia/Sydney", "Europe/London", "Europe/Paris", "Europe/Berlin", "America/New_York", "America/Chicago", "America/Denver", "America/Los_Angeles", "Pacific/Honolulu", "UTC"]);
const OFFSET_RE = /^(?:UTC|GMT)?[+-][0-9]/; // UTC+8, GMT-3, +08:00: a fixed offset is not a time zone
const TZ_RE = /^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z][A-Za-z0-9_+-]*){0,2}$/;
/** {ok, value} where value is the name or null (= the platform default); {ok:false}. A fixed offset such as +08:00 and "Local" are refused like the platform does. */
export function validateTimezone(raw) {
  if (raw === null || raw === "") return { ok: true, value: null };
  if (typeof raw !== "string" || raw.length > 64 || !TZ_RE.test(raw) || raw === "Local" || OFFSET_RE.test(raw)) return { ok: false };
  return { ok: true, value: raw };
}

/** The customer order cancel policy modes (the platform's enum, openapi CustomerCancelPolicy). Order = from the strictest to the most open. */
export const CANCEL_MODES = Object.freeze(["off", "unpaid_only", "unpaid_and_unshipped"]);
/** {ok, value} where value is one of CANCEL_MODES; {ok:false}. Anything else (null, "", another string, a non-string) is refused: the platform answers 422 for it as well. */
export function validateCancelMode(raw) {
  return typeof raw === "string" && CANCEL_MODES.includes(raw) ? { ok: true, value: raw } : { ok: false };
}

const COLOR_RE = /^#[0-9A-Fa-f]{6}$/;
/** The branding as the platform takes it: "" clears a key, colours are #rrggbb (lower case), the logo an absolute http(s) URL. Returns {ok, value} | {ok:false, fields:{"/logo_url": code}}. */
export function validateBranding(raw) {
  const fields = {};
  const logo = trimEdges(raw?.logo_url ?? ""), primary = trimEdges(raw?.primary_color ?? ""), accent = trimEdges(raw?.accent_color ?? "");
  if (logo) {
    let okUrl = !hasControl(logo) && logo.length <= 2048 && !/\s/.test(logo);
    if (okUrl) { try { const u = new URL(logo); okUrl = u.protocol === "https:" && !u.username && !u.password; } catch { okUrl = false; } }
    if (!okUrl) fields["/logo_url"] = "logo";
  }
  if (primary && !COLOR_RE.test(primary)) fields["/primary_color"] = "color";
  if (accent && !COLOR_RE.test(accent)) fields["/accent_color"] = "color";
  if (Object.keys(fields).length) return { ok: false, fields };
  return { ok: true, value: { logo_url: logo, primary_color: primary.toLowerCase(), accent_color: accent.toLowerCase() } };
}

// ── the API calls ──
const base = (shopID) => `/admin/sites/${encodeURIComponent(shopID)}/settings`;
const str = (v) => (typeof v === "string" ? v : "");
function pick(d) {
  const o = d && typeof d === "object" ? d : {};
  const b = o.admin_branding && typeof o.admin_branding === "object" ? o.admin_branding : {};
  const eff = o.effective_timezone && typeof o.effective_timezone === "object" ? o.effective_timezone : {};
  const c = o.customer_cancel_policy && typeof o.customer_cancel_policy === "object" ? o.customer_cancel_policy : null;
  const cutoff = c && Number.isInteger(c.cutoff_hours_before_delivery) && c.cutoff_hours_before_delivery >= 0 && c.cutoff_hours_before_delivery <= 1440 ? c.cutoff_hours_before_delivery : null;
  return Object.freeze({
    // null = a platform that does not send the policy yet (the screen then shows no policy form)
    cancelPolicy: c && CANCEL_MODES.includes(c.mode) ? Object.freeze({ mode: c.mode, cutoffHours: cutoff }) : null,
    timezone: typeof o.timezone === "string" ? o.timezone : null,
    effective: Object.freeze({ name: str(eff.name), source: str(eff.source) }),
    branding: Object.freeze({ logo_url: str(b.logo_url), primary_color: str(b.primary_color), accent_color: str(b.accent_color) }),
  });
}
const get = async (shopID) => pick(await api("GET", base(shopID)));
/** Exactly ONE of the two parts is sent (the platform keeps the other one unchanged only when it is absent from the body). */
const saveTimezone = async (shopID, timezone) => pick(await api("PUT", base(shopID), { timezone }));
const saveBranding = async (shopID, admin_branding) => pick(await api("PUT", base(shopID), { admin_branding }));
/**
 * Only {customer_cancel_policy} is sent (the other settings are omitted = unchanged). The platform replaces the whole policy object, so the stored optional
 * cutoff (not editable here) is read again right before and sent back unchanged, instead of being wiped by a mode-only body.
 */
const saveCancelPolicy = async (shopID, mode) => {
  const cur = pick(await api("GET", base(shopID))).cancelPolicy;
  const policy = { mode };
  if (cur && cur.cutoffHours !== null) policy.cutoff_hours_before_delivery = cur.cutoffHours;
  return pick(await api("PUT", base(shopID), { customer_cancel_policy: policy }));
};
/** Boot phase only (lib/boot.js, D19): core/settings.js takes it once. */
export const takeShopSettingsApi = capability("shop settings api", Object.freeze({ get, saveTimezone, saveBranding, saveCancelPolicy }));
