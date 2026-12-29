// Orders, payments and shipments (data access + the state rules the UI mirrors).
// The API is the authority for every rule below; these helpers only decide what to OFFER.
import { takeApi } from "./api.js";

const { api } = takeApi(); // boot phase only: sealed before the design layer loads (lib/api.js)
import { taipeiDate } from "./dates.js";

const base = (shopID) => `/admin/sites/${shopID}`;

// Enumerations (the API owns them; see the Order schema in the OpenAPI document).
export const ORDER_STATUS = { PROCESSING: 0, CANCELLED: 1 };
export const PAYMENT = { UNPAID: 0, PAID: 1, REFUNDED: 2, PARTIAL_REFUND: 3 };
export const FULFILLMENT = { NONE: 0, SHIPPED: 1, DELIVERED: 2, RETURNED: 3, PARTIAL: 4 };
export const SHIPMENT = { SHIPPED: 1, DELIVERED: 2, RETURNED: 3 };

/** Manual refund tracking (the platform never refunds by itself): 0 none, 1 refund needed, 2 handled by the merchant (a declaration, not the payment provider's fact). */
export const REFUND = { NONE: 0, NEEDED: 1, HANDLED: 2 };
/** The fixed list of cancel reason codes the platform accepts (CancelOrderRequest.reason_code). */
export const CANCEL_REASON = {
  CHANGED_MIND: "changed_mind", ORDERED_BY_MISTAKE: "ordered_by_mistake", WRONG_DELIVERY_DETAILS: "wrong_delivery_details",
  DELIVERY_TIME_UNSUITABLE: "delivery_time_unsuitable", DUPLICATE_ORDER: "duplicate_order", MERCHANT_UNAVAILABLE: "merchant_unavailable", OTHER: "other",
};
const CANCEL_REASON_CODES = Object.values(CANCEL_REASON);
/** Platform limits: the free-text cancel reason is at most 200 characters, the refund note at most 500. */
export const CANCEL_REASON_MAX = 200;
export const REFUND_NOTE_MAX = 500;

export const ORDERS_PAGE_SIZE = 20;

/** Filters: {page, status, payment, fulfillment, refund, from, to, q, memberID}; blank values are omitted. */
export async function listOrders(shopID, f = {}) {
  const p = new URLSearchParams({ page: String(f.page || 1), page_size: String(f.pageSize || ORDERS_PAGE_SIZE) });
  const put = (k, v) => { if (v !== "" && v !== undefined && v !== null) p.set(k, String(v)); };
  put("status", f.status); put("payment_status", f.payment); put("fulfillment_status", f.fulfillment);
  put("refund_state", f.refund);
  put("delivery_from", f.from); put("delivery_to", f.to); put("member_id", f.memberID);
  if (f.q && f.q.trim()) p.set("q", f.q.trim());
  const d = await api("GET", `${base(shopID)}/orders?${p}`);
  return { orders: d.orders || [], total: d.total ?? 0, page: d.page ?? 1, pageSize: d.page_size ?? ORDERS_PAGE_SIZE };
}

export const getOrder = (shopID, id) => api("GET", `${base(shopID)}/orders/${id}`);
export const listOrderPayments = async (shopID, id) => (await api("GET", `${base(shopID)}/orders/${id}/payments`)).payments || [];
export const listOrderShipments = async (shopID, id) => (await api("GET", `${base(shopID)}/orders/${id}/shipments`)).shipments || [];
/** reasonCode / reason are optional; with neither the request has no body (as before). */
export function cancelOrder(shopID, id, { reasonCode, reason } = {}) {
  const body = {};
  if (reasonCode) body.reason_code = reasonCode;
  if (reason) body.reason = reason;
  return api("POST", `${base(shopID)}/orders/${id}/cancel`, Object.keys(body).length ? body : undefined);
}
/**
 * Declares that the manual refund of an order (cancelled, returned, or paid more than once) was done outside the system (needs order.refund). note is optional.
 * payments: how many successful payments the screen showed; the platform refuses when there is another one by now. An older platform does not tell the count: then it is not sent.
 */
export function markRefundHandled(shopID, id, note, payments) {
  const body = {};
  if (note) body.note = note;
  if (Number.isInteger(payments)) body.expected_succeeded_payments = payments;
  return api("POST", `${base(shopID)}/orders/${id}/refund-handled`, Object.keys(body).length ? body : undefined);
}
/** What a refund is about: "" (paid once), "extra" (paid more than once, the order goes on: only the extra money) or "all" (paid more than once, and cancelled or returned). */
export const repeatedPayment = (o) => (o.duplicate_payment !== true ? "" : o.status === ORDER_STATUS.CANCELLED || o.fulfillment_status === FULFILLMENT.RETURNED ? "all" : "extra");
/** What decides how much is owed is the same in both readings of an order. */
export const sameOwed = (a, b) => ["status", "fulfillment_status", "succeeded_payments"].every((k) => a[k] === b[k]);

// Free text from a screen: control and bidi-control characters become spaces, then trimmed.
const cleanText = (v) => [...String(v ?? "")].map((c) => { const n = c.codePointAt(0); return n < 32 || (n >= 127 && n <= 159) || n === 0x2028 || n === 0x2029 || (n >= 0x202a && n <= 0x202e) || (n >= 0x2066 && n <= 0x2069) ? " " : c; }).join("").trim();
/** Normalizes the cancel input from a screen: {ok:true, reasonCode, reason} or {ok:false, fields:{pointer: code}} (code | long). */
export function validateCancelInput(input) {
  const reasonCode = String(input?.reasonCode ?? "").trim();
  const reason = cleanText(input?.reason);
  const fields = {};
  if (reasonCode && !CANCEL_REASON_CODES.includes(reasonCode)) fields["/reason_code"] = "code";
  if ([...reason].length > CANCEL_REASON_MAX) fields["/reason"] = "long";
  return Object.keys(fields).length ? { ok: false, fields } : { ok: true, reasonCode, reason };
}
/** The refund note: {ok:true, note} (possibly empty) or {ok:false} when over 500 characters. */
export function validateRefundNote(note) {
  const text = cleanText(note);
  return [...text].length > REFUND_NOTE_MAX ? { ok: false } : { ok: true, note: text };
}

/** items omitted = ship everything not yet shipped (the server's definition); otherwise [{order_item_id, quantity}]. */
export function createShipment(shopID, orderID, { carrier, tracking, items }) {
  const body = { carrier };
  if (tracking) body.tracking_number = tracking;
  if (items) body.items = items;
  return api("POST", `${base(shopID)}/orders/${orderID}/shipments`, body);
}
/** target: "delivered" | "returned" (returned also needs shipment.return, enforced by the API). */
export const advanceShipment = (shopID, orderID, shipmentID, target) =>
  api("PUT", `${base(shopID)}/orders/${orderID}/shipments/${shipmentID}`, { status: target });

// ── State rules (what to offer; the API still decides) ─────────────────
export const remainingQty = (item) => Math.max(0, Number(item.quantity) - Number(item.shipped_quantity || 0));
export const hasUnshipped = (order) => (order.items || []).some((i) => remainingQty(i) > 0);

/**
 * Whether to OFFER cancel. The platform computes `can_cancel` for the admin caller (a paid, unshipped order can be cancelled by the
 * merchant, which opens a manual refund); when it is present it decides. Without it (an older platform) the old rule applies:
 * unpaid and unshipped only. The API still re-checks (409).
 */
export const canCancelOrder = (o) => o.status === ORDER_STATUS.PROCESSING &&
  (typeof o.can_cancel === "boolean" ? o.can_cancel : o.payment_status === PAYMENT.UNPAID && o.fulfillment_status === FULFILLMENT.NONE);

/** The platform's reason code why cancel is not possible (shipped, refunding, ...), or "" when it sent none. */
export const cancelBlockedReason = (o) => (typeof o.cancel_blocked_reason === "string" ? o.cancel_blocked_reason : "");
/** True when money was received for the order, so cancelling it leaves a refund to do by hand. */
export const holdsPayment = (o) => o.payment_status === PAYMENT.PAID || o.payment_status === PAYMENT.PARTIAL_REFUND;
/** 0 | 1 | 2 (a missing or unknown value from an older platform is 0). */
export const refundState = (o) => (o.refund_state === REFUND.NEEDED || o.refund_state === REFUND.HANDLED ? o.refund_state : REFUND.NONE);

/** "" when shipping may be offered; otherwise the reason code ("cancelled" | "returned" | "unpaid" | "allShipped"). Wording lives in the copy (shipBlocker.<code>). */
export function shipBlocker(o, shipments) {
  if (o.status === ORDER_STATUS.CANCELLED) return "cancelled";
  if (shipments.some((s) => s.status === SHIPMENT.RETURNED) || o.fulfillment_status === FULFILLMENT.RETURNED) return "returned";
  if (o.payment_status === PAYMENT.UNPAID) return "unpaid";
  if (!hasUnshipped(o)) return "allShipped";
  return "";
}

/** A delivery still to be done: not cancelled, not delivered, not returned. */
export const isOpenDelivery = (o) => o.status === ORDER_STATUS.PROCESSING &&
  o.fulfillment_status !== FULFILLMENT.DELIVERED && o.fulfillment_status !== FULFILLMENT.RETURNED;

// ── Quick views ────────────────────────────────────────────────────────
/** Orders with this requested delivery date (default today, Asia/Taipei) that are not yet delivered. */
export async function deliveriesOn(shopID, date = taipeiDate()) {
  const out = [];
  for (let page = 1; page <= 20; page++) {
    const r = await listOrders(shopID, { from: date, to: date, status: ORDER_STATUS.PROCESSING, page, pageSize: 100 });
    out.push(...r.orders);
    if (out.length >= r.total || !r.orders.length) break;
  }
  return out.filter(isOpenDelivery);
}

/** Paid orders that still have nothing shipped, or only part of it. */
export async function unshippedPaidCount(shopID) {
  const one = (fulfillment) => listOrders(shopID, { payment: PAYMENT.PAID, status: ORDER_STATUS.PROCESSING, fulfillment, pageSize: 1 }).then((r) => r.total);
  const [none, partial] = await Promise.all([one(FULFILLMENT.NONE), one(FULFILLMENT.PARTIAL)]);
  return none + partial;
}

/** Chronological events for the timeline (all timestamps come from the API). kind: created | paid | shipped | delivered | returned | cancelled. */
export function timeline(order, payments, shipments) {
  const ev = [{ at: order.created_at, kind: "created" }];
  // paid_at is null on the mock provider's successful payments (status 1), so fall back to updated_at.
  for (const p of payments || []) if (p.status === 1) ev.push({ at: p.paid_at || p.updated_at, kind: "paid", provider: p.provider });
  for (const s of shipments || []) {
    if (s.shipped_at) ev.push({ at: s.shipped_at, kind: "shipped", id: s.id, carrier: s.carrier });
    if (s.delivered_at) ev.push({ at: s.delivered_at, kind: "delivered", id: s.id });
    if (s.status === SHIPMENT.RETURNED) ev.push({ at: s.updated_at, kind: "returned", id: s.id });
  }
  if (order.cancelled_at) ev.push({ at: order.cancelled_at, kind: "cancelled" });
  return ev.sort((x, y) => new Date(x.at) - new Date(y.at));
}
