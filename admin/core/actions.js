// Action functions handed to the design layer (ctx.actions). Each one enforces, inside the core and BEFORE
// any request goes out: the permission, the state rule, validation, the stale-write/SKU guards (via lib/)
// and, for irreversible actions, the confirmation dialog. The design layer supplies only the input values
// and (through design/copy.js) the wording. A declined confirmation returns {cancelled: true}.
import { session } from "../lib/session.js";
import * as catalog from "../lib/catalog.js";
import * as orders from "../lib/orders.js";
import * as members from "../lib/members.js";
import * as team from "../lib/team.js";
import * as upload from "../lib/upload.js";
import { t } from "../lib/design.js";
import { toast } from "../ui/kit.js";
import { showReview } from "../ui/design-review.js";
import { showEscalationConfirm } from "../ui/design-confirm.js";
import { coreText } from "../lib/fixed-text.js";
import { ApiError } from "../lib/api.js";
import { intentKeeper } from "../lib/idempotency-key.js";
import { parseInteger, isValidSlug, formatNumber } from "../ui/format.js";
import { ask } from "./confirm.js";
import { need, readOnlyGuarded } from "./guard.js";
import { requestVersionPreview } from "./version-preview.js";
import { takeContentActions } from "./content-actions.js";
import { takeDesignActions } from "./design-actions.js";
import { ActionError, invalid, blocked, denied, previewDenied } from "./errors.js";

const createContentActions = takeContentActions();
const createDesignActions = takeDesignActions();

const S = () => session.shopID;
const CANCELLED = Object.freeze({ cancelled: true });
const must = (fields) => { if (Object.keys(fields).length) throw invalid(fields); };
const idOrNull = (v) => (v === null || v === "" || v === undefined ? null : Number(v));

// ── Products ───────────────────────────────────────────────────────────
/**
 * form = { title, subtitle, slug, description, status (0|1),
 *          sizes: { S: {enabled, sku_code, price, stock, is_active}, M: ..., L: ... }   (price/stock are the raw text)
 *          category_ids: number[] | null }
 * or, instead of `sizes`, rows: [{ id | null, name, sku_code, price, stock, is_active }] for choices of any name (see saveRows).
 * original = the product as the form loaded it, or null when creating. Stale-write and SKU-drop guards run in lib/catalog.js.
 */
async function saveProduct(original, form) {
  need(original ? "product.edit" : "product.create");
  const f = {};
  const title = String(form.title ?? "").trim();
  const subtitle = String(form.subtitle ?? "").trim();
  const slug = String(form.slug ?? "").trim();
  if (!title) f["/title"] = t("v.title.required");
  if (subtitle.length > 200) f["/subtitle"] = t("v.subtitle.long");
  if (!slug) f["/slug"] = t("v.slug.required");
  else if (!isValidSlug(slug)) f["/slug"] = t("v.slug.invalid");
  if (Array.isArray(form.rows)) return saveRows(original, form, { title, subtitle, slug }, f);
  const sizes = {};
  let enabled = 0;
  for (const size of catalog.SIZES) {
    const e = form.sizes?.[size];
    if (!e || !e.enabled) {
      // A size that already exists can never be switched off or dropped through the form: a screen that omits
      // it (or sends enabled:false) leaves that SKU exactly as it is.
      const have = original ? catalog.skuForSize(original, size) : null;
      sizes[size] = have
        ? { enabled: true, sku_code: have.sku_code, price_amount: have.price_amount, stock_qty: have.stock_qty, is_active: have.is_active }
        : { enabled: false };
      continue;
    }
    enabled++;
    const out = { enabled: true, sku_code: String(e.sku_code ?? "").trim(), price_amount: parseInteger(e.price), stock_qty: parseInteger(e.stock), is_active: Boolean(e.is_active) };
    if (!out.sku_code) f[`/skus/${size}`] = t("v.sku.code", { size });
    if (Number.isNaN(out.price_amount)) f[`/skus/${size}/price`] = t("v.sku.price", { size });
    if (Number.isNaN(out.stock_qty)) f[`/skus/${size}/stock`] = t("v.sku.stock", { size });
    sizes[size] = out;
  }
  if (!original && enabled === 0) f["/skus"] = t("v.sku.none");
  must(f);
  return catalog.saveProduct(S(), original, {
    title, subtitle, slug, description: String(form.description ?? ""), status: form.status === 1 ? 1 : 0,
    sizes, category_ids: Array.isArray(form.category_ids) ? form.category_ids.map(Number) : null,
  });
}

/**
 * The same save for choices of any name (shoe sizes, one size, colours): one row per SKU, {id} for an existing one, {name} for a new one.
 * A SKU without a row stays exactly as it is. An empty sku_code of a NEW row is filled in. lib/catalog.js writes only the fields that differ
 * from what the screen had read, and refuses when somebody else changed the same field meanwhile.
 */
const ROWS_MAX = 200;
async function saveRows(original, form, head, f) {
  const known = new Map((original?.skus || []).map((s) => [s.id, s]));
  const nameOf = (s) => Object.values(s.options || {}).join(" ").trim();
  const names = new Set([...known.values()].map(nameOf));
  const codes = new Set([...known.values()].map((s) => s.sku_code));
  if (form.rows.length > ROWS_MAX) f["/rows"] = t("v.rows.max", { n: ROWS_MAX });
  if (form.rows.some((r) => (r.id === null || r.id === undefined)) && !catalog.canAddChoice(original)) f["/rows"] = t("v.rows.axes");
  const rows = form.rows.map((r, i) => {
    const isNew = r.id === null || r.id === undefined;
    const old = isNew ? null : known.get(r.id);
    if (!isNew && !old) throw new catalog.StaleProductError();
    const name = old ? nameOf(old) : String(r.name ?? "").trim();
    let code = String(r.sku_code ?? "").trim();
    if (!old && !code && head.slug) {
      const tail = /^[A-Za-z0-9.]+$/.test(name) ? name : String(i + 1);
      code = `${head.slug}-${tail}`;
      for (let n = 2; codes.has(code); n++) code = `${head.slug}-${tail}-${n}`;
    }
    codes.add(code);
    const out = { id: old ? old.id : null, name, sku_code: code, price_amount: parseInteger(r.price), stock_qty: parseInteger(r.stock), is_active: Boolean(r.is_active) };
    const size = name || String(i + 1);
    if (old && !code) f[`/rows/${i}/code`] = t("v.sku.code", { size });
    if (Number.isNaN(out.price_amount)) f[`/rows/${i}/price`] = t("v.sku.price", { size });
    if (Number.isNaN(out.stock_qty)) f[`/rows/${i}/stock`] = t("v.sku.stock", { size });
    if (!old) {
      if (!name || name.length > 40) f[`/rows/${i}/name`] = t("v.rows.name");
      else if (names.has(name)) f[`/rows/${i}/name`] = t("v.rows.dup");
      names.add(name);
    }
    return out;
  });
  if (!original && !rows.length) f["/rows"] = t("v.sku.none");
  must(f);
  return catalog.saveProductRows(S(), original, {
    ...head, description: String(form.description ?? ""), status: form.status === 1 ? 1 : 0,
    category_ids: Array.isArray(form.category_ids) ? form.category_ids.map(Number) : null,
  }, rows);
}

async function deleteProduct(id) {
  need("product.delete");
  const p = await catalog.getProduct(S(), id);
  if (!(await ask("confirm.deleteProduct", { title: p.title }))) return CANCELLED;
  await catalog.deleteProduct(S(), id);
  return { ok: true };
}

/** Offers to create the new-arrivals category (slug new-arrivals) after confirmation. Returns the category, or {cancelled}. */
async function createNewArrivalsCategory() {
  need("category.create");
  if (!(await ask("confirm.createNewArrivals", { slug: catalog.NEW_ARRIVALS_SLUG }, { danger: false }))) return CANCELLED;
  return catalog.createCategory(S(), { name: catalog.NEW_ARRIVALS_NAME, slug: catalog.NEW_ARRIVALS_SLUG });
}

// ── Product images (limits and HEIC conversion live in lib/upload.js) ──
async function uploadProductImage(productId, file, hooks) {
  need("product.edit");
  const have = (await catalog.listImages(S(), productId)).length;
  if (have >= upload.maxImages()) throw new ActionError("limit", t("img.limit", { max: upload.maxImages() }), { reason: "limit" });
  return upload.uploadProductImage(S(), productId, file, { onStage: hooks?.onStage, onProgress: hooks?.onProgress });
}
const setImageAlt = async (productId, imageId, alt) => { need("product.edit"); return catalog.setImageAlt(S(), productId, imageId, String(alt ?? "").slice(0, 300)); };
async function deleteImage(productId, imageId) {
  need("product.edit");
  if (!(await ask("confirm.deleteImage"))) return CANCELLED;
  await catalog.deleteImage(S(), productId, imageId);
  return { ok: true, images: await catalog.listImages(S(), productId) };
}
const moveImage = async (productId, imageId, delta) => { need("product.edit"); return catalog.moveImage(S(), productId, imageId, delta < 0 ? -1 : 1); };

// ── Categories ─────────────────────────────────────────────────────────
function categoryFields(name, slug) {
  const f = {};
  if (!name) f["/name"] = t("v.category.name");
  if (!isValidSlug(slug)) f["/slug"] = t("v.slug.short");
  return f;
}
/** input = {name, slug, parentId: number|null}. */
async function createCategory({ name, slug, parentId = null }) {
  need("category.create");
  const body = { name: String(name ?? "").trim(), slug: String(slug ?? "").trim() };
  must(categoryFields(body.name, body.slug));
  const tree = await catalog.categoryTree(S());
  const flat = catalog.flattenTree(tree);
  const pid = idOrNull(parentId);
  return catalog.createCategory(S(), { ...body, parent_id: pid, position: pid === null ? tree.length : (flat.find((c) => c.id === pid)?.children.length ?? 0) });
}
async function updateCategory(id, { name, slug, parentId = null }) {
  need("category.edit");
  const body = { name: String(name ?? "").trim(), slug: String(slug ?? "").trim() };
  must(categoryFields(body.name, body.slug));
  const node = catalog.flattenTree(await catalog.categoryTree(S())).find((c) => c.id === id);
  if (!node) throw new ActionError("state", t("err.404"), { reason: "gone", status: 404 });
  const pid = idOrNull(parentId);
  if (pid === null) { if (node.parent_id !== null) body.clear_parent = true; }
  else if (pid !== node.parent_id) body.parent_id = pid;
  return catalog.updateCategory(S(), id, body);
}
async function deleteCategory(id) {
  need("category.delete");
  const node = catalog.flattenTree(await catalog.categoryTree(S())).find((c) => c.id === id);
  if (!node) throw new ActionError("state", t("err.404"), { reason: "gone", status: 404 });
  const sub = (node.children || []).length;
  if (!(await ask("confirm.deleteCategory", { name: node.name, n: sub }, { textKey: sub ? "confirm.deleteCategory.textSub" : "confirm.deleteCategory.text" }))) return CANCELLED;
  await catalog.deleteCategory(S(), id);
  return { ok: true };
}
/** Moves a category among its siblings; the sibling list comes from a fresh read, never from the screen. */
async function moveCategory(id, delta) {
  need("category.edit");
  const tree = await catalog.categoryTree(S());
  const node = catalog.flattenTree(tree).find((c) => c.id === id);
  if (!node) return;
  await catalog.moveCategory(S(), node.parent ? node.parent.children : tree, id, delta < 0 ? -1 : 1);
}
async function setProductOrder(categoryId, productIds) {
  need("category.edit");
  return catalog.setProductOrder(S(), categoryId, productIds.map(Number));
}

// ── Shipping methods ───────────────────────────────────────────────────
function shippingBody(f) {
  const body = { name: String(f.name ?? "").trim(), carrier: String(f.carrier ?? "").trim(), flat_rate: parseInteger(f.flatRate), is_active: Boolean(f.isActive) };
  const e = {};
  if (!body.name) e["/name"] = t("v.ship.name");
  if (!body.carrier) e["/carrier"] = t("v.ship.carrier");
  if (Number.isNaN(body.flat_rate)) e["/flat_rate"] = t("v.ship.rate");
  must(e);
  return body;
}
const createShippingMethod = async (f) => { need("shipping_method.create"); return catalog.createShippingMethod(S(), shippingBody(f)); };
const updateShippingMethod = async (id, f) => { need("shipping_method.edit"); return catalog.updateShippingMethod(S(), id, shippingBody(f)); };
const setShippingActive = async (id, isActive) => { need("shipping_method.edit"); return catalog.updateShippingMethod(S(), id, { is_active: Boolean(isActive) }); };

// ── Member tiers ───────────────────────────────────────────────────────
function tierBody(f) {
  const body = { name: String(f.name ?? "").trim(), min_points: parseInteger(f.minPoints), discount_percent: parseInteger(f.discountPercent) };
  const e = {};
  if (!body.name) e["/name"] = t("v.tier.name");
  if (Number.isNaN(body.min_points)) e["/min_points"] = t("v.tier.points");
  if (Number.isNaN(body.discount_percent) || body.discount_percent > 100) e["/discount_percent"] = t("v.tier.percent");
  must(e);
  return body;
}
const createMemberTier = async (f) => { need("member_tier.create"); return members.createMemberTier(S(), tierBody(f)); };
const updateMemberTier = async (id, f) => { need("member_tier.edit"); return members.updateMemberTier(S(), id, tierBody(f)); };

// ── Manual point adjustment (D31) ──────────────────────────────────────
// Each confirmed adjustment carries an Idempotency-Key (one per intent, lib/idempotency-key.js), so the platform applies it at most once even if it is sent again.
// When the answer is lost (network, 5xx, timeout) the core still does not re-send by itself: it reads the balance again and decides from that (balance == old + delta
// means it went through); otherwise it says "unknown, check the ledger" and KEEPS the key, so if the person submits the same member, amount and reason again the
// platform replays the first result instead of applying twice. Success, or a definite refusal, ends the intent: the next adjustment gets a new key, and so does
// any change of member, amount or reason. The cap per adjustment (O7) lives here, not on the platform.
const adjustKey = intentKeeper();
const adjusting = new Set(); // members with an adjustment in flight: a double click or a second call cannot send twice
const ADJUST_ERR = { int: "member.points.adjust.err.int", zero: "member.points.adjust.err.zero", max: "member.points.adjust.err.max", required: "member.points.adjust.err.reasonRequired", long: "member.points.adjust.err.reasonLong", control: "member.points.adjust.err.reasonControl" };
const signed = (n) => `${n > 0 ? "+" : ""}${formatNumber(n)}`;
/** A failure of the adjust request that CANNOT have changed the balance (the platform answered with a client error), as an ActionError. */
function adjustRefused(e) {
  if (e.status === 401) return new ActionError("state", t("err.401"), { reason: "unauthorized", status: 401 });
  if (e.status === 403) return e.code === "preview_read_only" || e.code === "read_only" ? previewDenied() : denied();
  if (e.status === 404) return new ActionError("state", t("err.404"), { reason: "gone", status: 404 });
  if (e.status === 429) return new ActionError("limit", t("err.429Wait", { minutes: Math.max(1, Math.ceil((e.retryAfter || 60) / 60)) }), { reason: "rate_limited", status: 429 });
  if (e.status === 400 || e.status === 422) {
    const at = new Set((Array.isArray(e.details) ? e.details : []).map((d) => (d && typeof d.pointer === "string" ? d.pointer : "")));
    const f = {};
    if (at.has("/points_delta")) f["/points_delta"] = t("member.points.adjust.err.rejected");
    if (at.has("/reason")) f["/reason"] = t("member.points.adjust.err.rejected");
    return Object.keys(f).length ? invalid(f) : invalid({}, t("member.points.adjust.err.rejected"));
  }
  return new ActionError("state", t("err.generic"), { reason: "error", status: e.status });
}
const definite = (e) => e instanceof ApiError && e.status >= 400 && e.status < 500 && e.status !== 408;

/** input = {delta: integer, reason: string}. Resolves to {ok: true, points, level} or {cancelled: true}; throws ActionError (kind permission | state | invalid | limit). */
async function adjustMemberPoints(memberId, input) {
  need("point.adjust", "member.view");
  const id = typeof memberId === "string" && /^[0-9]{1,15}$/.test(memberId) ? Number(memberId) : memberId;
  if (!Number.isSafeInteger(id) || id < 1) throw new ActionError("state", t("err.404"), { reason: "gone", status: 404 });
  const v = members.validateAdjustment({ delta: input?.delta, reason: input?.reason });
  if (!v.ok) throw invalid(Object.fromEntries(Object.entries(v.fields).map(([p, code]) => [p, t(ADJUST_ERR[code], { max: formatNumber(members.ADJUST_MAX), reasonMax: members.REASON_MAX })])));
  if (adjusting.has(id)) throw new ActionError("state", t("member.points.adjust.err.busy"), { reason: "in_progress" });
  adjusting.add(id);
  try {
    let m;
    try { m = await members.getMember(S(), id); } catch (e) { throw e instanceof ApiError && definite(e) ? adjustRefused(e) : new ActionError("state", t("err.generic"), { reason: "error" }); }
    const before = Number(m?.points);
    if (!Number.isSafeInteger(before)) throw new ActionError("state", t("err.generic"), { reason: "error" });
    const after = before + v.delta;
    if (after < 0) throw invalid({ "/points_delta": t("member.points.adjust.err.negative", { points: formatNumber(before) }) }); // nothing is sent
    const who = m.email || t("members.fallbackName", { id });
    const detail = [coreText("adj.detail.member", { who }), coreText("adj.detail.delta", { delta: signed(v.delta) }), coreText("adj.detail.before", { before: formatNumber(before) }),
      coreText("adj.detail.after", { after: formatNumber(after) }), coreText("adj.detail.reason", { reason: v.reason })].join("\n");
    if (!(await ask("confirm.adjustPoints", { email: who, delta: signed(v.delta), before: formatNumber(before), after: formatNumber(after) }, { danger: v.delta < 0, detail }))) return CANCELLED;
    const sig = `${S()}|${id}|${v.delta}|${v.reason}`;
    try {
      const r = await members.adjustPoints(S(), id, v, adjustKey.pick(sig));
      adjustKey.settle(sig);
      return { ok: true, points: r.points, level: r.level };
    } catch (e) {
      // 409 idempotency_key_in_progress: the first request is still running, so its outcome is unknown: the key stays (the same re-submit is safe later) and the person is told to check the ledger.
      if (e instanceof ApiError && e.status === 409 && e.code === "idempotency_key_in_progress") throw new ActionError("state", t("member.points.adjust.err.unknown"), { reason: "unknown_outcome" });
      if (definite(e)) { adjustKey.settle(sig); throw adjustRefused(e); } // every other client error ended the attempt
      // The answer is unknown (the request may or may not have been applied). Never send it again: read the balance instead.
      let fresh = null;
      try { fresh = await members.getMember(S(), id); } catch { /* still unknown */ }
      if (fresh && Number(fresh.points) === after) { adjustKey.settle(sig); return { ok: true, points: fresh.points, level: fresh.level ?? null, recovered: true }; }
      throw new ActionError("state", t("member.points.adjust.err.unknown"), { reason: "unknown_outcome" });
    }
  } finally { adjusting.delete(id); }
}

// ── Orders and shipments ───────────────────────────────────────────────
// The stable machine code of a 409 (the platform's error.details.code; error.code itself stays "conflict"), or "".
const conflictCode = (e) => (e instanceof ApiError && e.status === 409 && e.body?.error?.details && typeof e.body.error.details.code === "string" ? e.body.error.details.code : "");
const CANCEL_BLOCKED = ["shipped", "refunding", "already_cancelled"]; // the 409 / cancel_blocked_reason codes that have their own calm text; anything else gets the generic one
const cancelBlockedError = (why) => blocked("notCancellable", CANCEL_BLOCKED.includes(why) ? t(`cancelBlocked.${why}`) : t("err.cancelBlocked"));
const REFUND_CONFLICT = { refund_already_handled: ["refundAlreadyHandled", "refund.err.alreadyHandled"], refund_not_needed: ["refundNotNeeded", "refund.err.notNeeded"], succeeded_payments_changed: ["refundCountChanged", "refund.err.countChanged"] };
const refundConflict = (code) => { const [reason, key] = REFUND_CONFLICT[code] || ["refundChanged", "refund.err.changed"]; return blocked(reason, t(key)); };

/**
 * input (optional) = {reasonCode: one of ctx.enums.CANCEL_REASON values | "", reason: free text up to ctx.enums.CANCEL_REASON_MAX characters}.
 * Follows the platform's can_cancel (a paid, unshipped order can be cancelled; the dialog then says the refund must be done by hand).
 * Resolves {ok: true, refundNeeded} or {cancelled: true}; refundNeeded is true when the order now waits for a manual refund.
 */
async function cancelOrder(id, input = {}) {
  need("order.cancel");
  const v = orders.validateCancelInput(input);
  if (!v.ok) throw invalid(Object.fromEntries(Object.entries(v.fields).map(([p, code]) => [p, t(code === "long" ? "order.cancel.err.reasonLong" : "order.cancel.err.reasonCode", { max: orders.CANCEL_REASON_MAX })])));
  const o = await orders.getOrder(S(), id);
  if (!orders.canCancelOrder(o)) throw cancelBlockedError(orders.cancelBlockedReason(o));
  const detail = orders.holdsPayment(o) ? coreText("cancel.detail.refund") : "";
  if (!(await ask("confirm.cancelOrder", { id: o.id }, { cancelKey: "confirm.cancelOrder.no", detail }))) return CANCELLED;
  let res;
  try { res = await orders.cancelOrder(S(), o.id, v); } catch (e) {
    if (conflictCode(e)) throw cancelBlockedError(conflictCode(e));
    throw e;
  }
  return { ok: true, refundNeeded: orders.refundState(res || {}) === orders.REFUND.NEEDED };
}

/**
 * Declares that the manual refund of an order was made outside the system (owner only: order.refund). input = {note: optional text, up to
 * ctx.enums.REFUND_NOTE_MAX characters; shown: the order as the screen has it}. The declaration is not verified by the platform and cannot be undone, so the core always asks first.
 * What was paid back is what the screen said, so a cancellation, a return or another payment since then is a refusal (also while the question is open), and the number of
 * payments goes along when the platform tells it.
 * Resolves {ok: true} or {cancelled: true}; a 409 (nothing to mark, already marked, changed) throws an ActionError of kind "state" with a calm text.
 */
async function markRefundHandled(id, input = {}) {
  need("order.refund", "order.view");
  const n = orders.validateRefundNote(input?.note);
  if (!n.ok) throw invalid({ "/note": t("refund.err.noteLong", { max: orders.REFUND_NOTE_MAX }) });
  const shop = S();
  const fresh = async (was) => {
    const now = await orders.getOrder(shop, id), st = orders.refundState(now);
    if (st !== orders.REFUND.NEEDED) throw refundConflict(st === orders.REFUND.HANDLED ? "refund_already_handled" : "refund_not_needed");
    if (S() !== shop || (was && !orders.sameOwed(now, was))) throw refundConflict("changed");
    return now;
  };
  const o = await fresh(input?.shown);
  const about = orders.repeatedPayment(o);
  const detail = [about && coreText(`refund.detail.${about}`, { id: o.id }), n.note && coreText("refund.detail.note", { note: n.note })].filter(Boolean).join("\n");
  if (!(await ask("confirm.markRefundHandled", { id: o.id }, { danger: false, detail }))) return CANCELLED;
  await fresh(o);
  try { await orders.markRefundHandled(shop, o.id, n.note, o.succeeded_payments); } catch (e) {
    if (e?.status === 409) throw refundConflict(conflictCode(e));
    throw e;
  }
  return { ok: true };
}

/** input = {carrier, tracking, quantities: null (ship everything outstanding) | {orderItemId: "text"}}. */
async function createShipment(orderId, { carrier, tracking = "", quantities = null }) {
  need("shipment.create");
  if (!String(carrier ?? "").trim()) throw invalid({ "/carrier": t("v.ship.carrierName") }); // no request needed to know this
  const [o, shipments] = await Promise.all([orders.getOrder(S(), orderId), orders.listOrderShipments(S(), orderId)]);
  const why = orders.shipBlocker(o, shipments);
  if (why) throw blocked(why, t(`shipBlocker.${why}`));
  const f = {};
  const name = String(carrier ?? "").trim();
  if (!name) f["/carrier"] = t("v.ship.carrierName");
  let items;
  if (quantities) {
    items = [];
    for (const it of (o.items || []).filter((i) => orders.remainingQty(i) > 0)) {
      const raw = quantities[it.id] ?? quantities[String(it.id)] ?? "0";
      const n = parseInteger(raw);
      if (Number.isNaN(n)) { f[`/qty/${it.id}`] = t("v.qty.int"); continue; }
      if (n > orders.remainingQty(it)) { f[`/qty/${it.id}`] = t("v.qty.max", { n: orders.remainingQty(it) }); continue; }
      if (n > 0) items.push({ order_item_id: it.id, quantity: n });
    }
    if (!Object.keys(f).length && !items.length) f["/items"] = t("v.qty.none");
  }
  must(f);
  return orders.createShipment(S(), orderId, { carrier: name, tracking: String(tracking ?? "").trim(), items });
}

/** target: "delivered" | "returned". Re-reads the shipments so a stale screen cannot advance a finished parcel. */
async function advanceShipment(orderId, shipmentId, target) {
  need("shipment.update");
  if (target !== "delivered" && target !== "returned") throw invalid({}, t("err.generic"));
  if (target === "returned") need("shipment.return");
  const s = (await orders.listOrderShipments(S(), orderId)).find((x) => x.id === shipmentId);
  if (!s || s.status !== orders.SHIPMENT.SHIPPED) throw blocked("shipmentChanged", t("err.shipmentChanged"));
  if (!(await ask(target === "returned" ? "confirm.shipReturned" : "confirm.shipDelivered", { id: shipmentId }, { danger: target === "returned" }))) return CANCELLED;
  await orders.advanceShipment(S(), orderId, shipmentId, target);
  return { ok: true };
}

// ── Team ───────────────────────────────────────────────────────────────
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
async function inviteMember({ email, roleId }) {
  need("user.manage_members");
  const addr = String(email ?? "").trim();
  const f = {};
  if (!EMAIL_RE.test(addr)) throw invalid({ "/email": t("v.email") }); // no request needed to know this
  const role = (await team.listRoles(S())).find((r) => r.id === Number(roleId));
  if (!role || !role.merchant_assignable) f["/role"] = t("v.role");
  must(f);
  return team.inviteMember(S(), addr, role.id);
}
async function revokeInvitation(id) {
  need("user.manage_members");
  const inv = (await team.listInvitations(S())).find((i) => i.id === id);
  if (!inv) throw new ActionError("state", t("err.inviteGone"), { reason: "gone", status: 404 });
  if (!(await ask("confirm.revokeInvite", { email: inv.email }))) return CANCELLED;
  await team.revokeInvitation(S(), id);
  return { ok: true };
}
async function setMemberActive(userId, active) {
  need("user.manage_members");
  const m = (await team.listTeam(S())).find((x) => x.user_id === userId);
  if (!m) throw new ActionError("state", t("err.404"), { reason: "gone", status: 404 });
  const why = team.blockedReason(m, session.user.id);
  if (why) throw blocked(why, t(`memberBlocked.${why}`));
  if (!(await ask(active ? "confirm.enableMember" : "confirm.disableMember", { email: m.email }, { danger: !active }))) return CANCELLED;
  await (active ? team.enableMember : team.disableMember)(S(), userId);
  return { ok: true };
}

const contentActions = createContentActions({ ask });
// openDesignReview / requestDesignRevert / cancelDesignRequest (D14): the review dialog is drawn by the core (ui/design-review.js).
const designActions = createDesignActions({ ask, review: showReview, escalate: showEscalationConfirm, notify: (m) => toast(m, "ok") });

// EVERY function in this table is wrapped by readOnlyGuarded(): on a preview host (lib/preview.js) each one throws ActionError
// reason "read_only" before doing anything. requestVersionPreview is in the table too (no preview from inside a preview).
export const actions = readOnlyGuarded({
  ...contentActions,
  requestVersionPreview,
  ...designActions,
  saveProduct, deleteProduct, createNewArrivalsCategory,
  uploadProductImage, setImageAlt, deleteImage, moveImage,
  createCategory, updateCategory, deleteCategory, moveCategory, setProductOrder,
  createShippingMethod, updateShippingMethod, setShippingActive,
  createMemberTier, updateMemberTier, adjustMemberPoints,
  cancelOrder, markRefundHandled, createShipment, advanceShipment,
  inviteMember, revokeInvitation, setMemberActive,
});
