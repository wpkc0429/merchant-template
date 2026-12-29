#!/usr/bin/env node
// Offline tests of the admin refund support (can_cancel, cancel reason, paid cancel, mark refund handled, the refund filter, read-only hosts) against a fake platform.
// Run: node scripts/test-refund.mjs. It runs itself twice: as a normal page and as a PREVIEW host (ST_MODE=preview). Nothing here talks to a real platform.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { signIn } from "./lib/test-signin.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MODE = process.env.ST_MODE || "";
const g = globalThis;
if (!MODE) {
  let bad = 0;
  for (const m of ["normal", "preview"]) {
    const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url)], { env: { ...process.env, ST_MODE: m }, encoding: "utf8" });
    process.stdout.write(r.stdout); process.stderr.write(r.stderr);
    if (r.status !== 0) bad++;
  }
  process.exit(bad ? 1 : 0);
}
const PREVIEW = MODE === "preview";

// ── a tiny DOM: enough for h(), buttons and the core dialog (the shadow-less path of ui/kit.js) ──
class FNode {
  constructor(tag) { this.tag = tag; this.children = []; this.attrs = {}; this.listeners = {}; this.dataset = {}; this.style = { setProperty() {} }; this.classList = { add() {}, remove() {}, toggle() {} }; this.className = ""; this.disabled = false; this.parent = null; }
  append(...k) { for (const x of k) { const c = typeof x === "string" ? textNode(x) : x; c.parent = this; this.children.push(c); } }
  replaceChildren(...k) { this.children = []; this.append(...k); }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  removeAttribute(k) { delete this.attrs[k]; }
  addEventListener(t, fn) { (this.listeners[t] ||= []).push(fn); }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); }
  querySelector() { return null; }
  get textContent() { return this.text !== undefined ? this.text : this.children.map((c) => c.textContent).join(""); }
  set textContent(v) { this.children = []; this.text = String(v); }
  showModal() { dialogs.push(this); queueMicrotask(() => answerDialog(this)); }
  close(v) { this.returnValue = v; for (const f of this.listeners.close || []) f({}); }
}
const textNode = (s) => { const n = new FNode("#text"); n.text = String(s); return n; };
const all = (n, out = []) => { out.push(n); for (const c of n.children) all(c, out); return out; };
const dialogs = [];
let auto = "yes"; // how the fake person answers: "yes" | "no"
const seenDialogs = [], toasts = new FNode("div"); // where the page says things
function answerDialog(d) {
  const nodes = all(d);
  const buttons = nodes.filter((n) => n.tag === "button");
  seenDialogs.push({ text: d.textContent, warning: nodes.find((n) => n.attrs["data-testid"] === "confirm-warning")?.textContent || "", detail: nodes.find((n) => n.attrs["data-testid"] === "confirm-detail")?.textContent || "", buttons: buttons.map((b) => b.textContent) });
  const btn = auto === "yes" ? buttons.find((b) => b.dataset.testid === "confirm-yes") : buttons[0];
  if (btn) for (const f of btn.listeners.click || []) f({ isTrusted: true });
}
g.Node = FNode;
g.document = { createElement: (t) => new FNode(t), createTextNode: textNode, createComment: () => new FNode("#comment"), body: new FNode("body"), head: new FNode("head"), documentElement: new FNode("html"), getElementById: () => null, querySelector: () => toasts };
g.window = { ADMIN_CONFIG: PREVIEW ? { preview: { kind: "version", tag: "design-2026-11-01", expiresAt: "2999-01-01T00:00:00Z" } } : {}, scrollTo() {}, addEventListener() {}, open: () => null };
g.location = { hostname: "localhost", origin: "http://localhost:3001", hash: "", href: "http://localhost:3001/", reload() {} };
g.sessionStorage = { getItem: () => null, setItem() {}, removeItem() {} };
g.history = { replaceState() {} };

const imp = (p) => import(pathToFileURL(path.join(ROOT, p)).href);
let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => { if (cond) pass++; else { fail++; process.stderr.write(`  FAIL [${MODE}] ${name} ${extra}
`); } };
const rejects = async (fn) => { try { await fn(); return null; } catch (e) { return e; } };
const cc = (...codes) => String.fromCharCode(...codes);
const rnd = (n = 18) => "T" + randomBytes(n).toString("hex"); // a fresh fake secret per run

// ── a fake platform ──
const calls = [];
let routes = [];
g.fetch = async (url, init = {}) => {
  const u = String(url), method = init.method || "GET";
  const body = init.body ? JSON.parse(init.body) : undefined;
  calls.push({ method, url: u.replace("http://localhost:8080/api/v1", ""), body, raw: init.body || "" });
  const r = routes.find((x) => x.method === method && u.includes(x.match));
  if (!r) return new Response(JSON.stringify({ error: { code: "not_found", message: "no stub" } }), { status: 404, headers: { "content-type": "application/json" } });
  const out = typeof r.reply === "function" ? r.reply({ url: u, body, n: (r.n = (r.n || 0) + 1) }) : r.reply;
  if (out instanceof Error) throw out;
  return new Response(out.status === 204 ? null : JSON.stringify(out.body ?? null), { status: out.status || 200, headers: { "content-type": "application/json", ...(out.headers || {}) } });
};
const on = (method, match, reply) => routes.unshift({ method, match, reply });
const reset = () => { calls.length = 0; routes = []; seenDialogs.length = 0; auto = "yes"; };
const posts = () => calls.filter((c) => c.method === "POST");
const logs = [];
for (const k of ["log", "warn", "error", "info", "debug"]) { console[k] = (...a) => { logs.push(a.map(String).join(" ")); }; }
process.on("uncaughtException", (e) => { process.stderr.write(String(e && e.stack || e) + "\n"); process.exit(1); });
process.on("unhandledRejection", (e) => { process.stderr.write(String(e && e.stack || e) + "\n"); process.exit(1); });

const apiMod = await imp("lib/api.js");
const net = apiMod.takeApi();
const { ApiError } = apiMod;
const { state: session } = (await imp("lib/session.js")).takeSession();
const { setPermissions } = (await imp("lib/perm.js")).takePermissions();
const { loadDesign, t } = await imp("lib/design.js");
const { actions } = await imp("core/actions.js");
const { CORE_TEXT, CORE_CONFIRM_IDS, coreText } = await imp("lib/fixed-text.js");
const { WARNED_CONFIRM_IDS } = await imp("lib/design-schema.js");
await loadDesign();
await signIn(net, "secret-access-token-123");
session.shopID = 7; session.shopName = "Test Shop";

// ── test-refund: admin refund support (can_cancel, cancel reason, paid cancel, mark refund handled, refund filter, read-only) ──
const PERMS2 = {
  owner: ["order.view", "order.cancel", "order.refund", "payment.view", "shipment.view"],
  staff: ["order.view", "order.cancel", "payment.view", "shipment.view"],   // no order.refund
  viewer: ["order.view"],
};
const asR = (who) => setPermissions(PERMS2[who]);
const order = (o = {}) => ({ id: 41, status: 0, payment_status: 0, fulfillment_status: 0, can_cancel: true, cancel_blocked_reason: null, cancelled_by: null, cancel_reason_code: null, cancel_reason: null,
  refund_state: 0, refund_needed_at: null, refund_handled_at: null, refund_note: null, items: [], ...o });
const OID = "/admin/sites/7/orders/41";
const conflict = (code) => ({ status: 409, body: { error: { code: "conflict", message: "PLATFORM TEXT", details: { code } } } });
const { REFUND, CANCEL_REASON, canCancelOrder, listOrders, validateCancelInput, validateRefundNote, cancelBlockedReason, refundState } = await imp("lib/orders.js");
const api = JSON.parse((await import("node:fs")).readFileSync(path.join(ROOT, "lib/public-api.json"), "utf8"));
const { fixedWarning } = await imp("core/warnings.js");
const { makeContext } = await imp("core/context.js");
const urlOf = (c) => c.url.replace(/\?.*$/, "");

// 1. what the design layer may use
ok("public-api.json: ctx.actions has markRefundHandled", api["ctx.actions"].includes("markRefundHandled"));
ok("public-api.json: ctx.enums has REFUND, CANCEL_REASON and the two limits", ["REFUND", "CANCEL_REASON", "CANCEL_REASON_MAX", "REFUND_NOTE_MAX"].every((k) => api["ctx.enums"].includes(k)) && api["ctx.enums.REFUND"].length === 3 && api["ctx.enums.CANCEL_REASON"].length === 7);
ok("the new confirm id is warned AND core-owned (fixed title, buttons and warning; no copy key)", WARNED_CONFIRM_IDS.includes("markRefundHandled") && CORE_CONFIRM_IDS.includes("markRefundHandled") && CORE_TEXT["cf.markRefundHandled.title"] && CORE_TEXT["cf.markRefundHandled.yes"] && fixedWarning("markRefundHandled").length > 10);
ok("the permission is order.refund and only the owner role has it in this test table", PERMS2.owner.includes("order.refund") && !PERMS2.staff.includes("order.refund"));

// 2. can_cancel logic
ok("canCancelOrder follows can_cancel when the platform sends it (a paid, unshipped order may be cancelled)", canCancelOrder(order({ payment_status: 1, can_cancel: true })) === true);
ok("canCancelOrder: can_cancel false wins (shipped)", canCancelOrder(order({ can_cancel: false, cancel_blocked_reason: "shipped", fulfillment_status: 1 })) === false);
ok("canCancelOrder: a cancelled order is never offered, whatever can_cancel says", canCancelOrder(order({ status: 1, can_cancel: true })) === false);
ok("canCancelOrder: without can_cancel (older platform) the old rule applies: unpaid + unshipped only", canCancelOrder({ status: 0, payment_status: 0, fulfillment_status: 0 }) === true && canCancelOrder({ status: 0, payment_status: 1, fulfillment_status: 0 }) === false && canCancelOrder({ status: 0, payment_status: 0, fulfillment_status: 4 }) === false);
ok("cancelBlockedReason and refundState tolerate missing fields", cancelBlockedReason({}) === "" && cancelBlockedReason({ cancel_blocked_reason: "shipped" }) === "shipped" && refundState({}) === 0 && refundState({ refund_state: 1 }) === 1 && refundState({ refund_state: 9 }) === 0);

// 3. the refund filter param
{
  reset(); on("GET", "/orders", { body: { orders: [], total: 0, page: 1, page_size: 20 } });
  await listOrders(7, { refund: 1 });
  ok("listOrders sends refund_state=1 for the refund filter", /[?&]refund_state=1(&|$)/.test(calls[0].url), calls[0].url);
  reset(); on("GET", "/orders", { body: { orders: [], total: 0 } });
  await listOrders(7, { refund: "" }); await listOrders(7, {});
  ok("listOrders omits refund_state when blank", calls.every((c) => !/refund_state/.test(c.url)));
  }

// 4. validation tables
{
  const reasonOK = validateCancelInput({ reasonCode: "changed_mind", reason: "  客人來電  " });
  ok("cancel input: valid code and trimmed text", reasonOK.ok && reasonOK.reasonCode === "changed_mind" && reasonOK.reason === "客人來電");
  ok("cancel input: nothing is fine", validateCancelInput({}).ok && validateCancelInput(undefined).ok);
  ok("cancel input: an unknown code is refused", validateCancelInput({ reasonCode: "nope" }).fields["/reason_code"] === "code");
  ok("cancel input: 200 characters ok, 201 refused (code points)", validateCancelInput({ reason: "😀".repeat(200) }).ok && validateCancelInput({ reason: "a".repeat(201) }).fields["/reason"] === "long");
  ok("cancel input: control and bidi characters become spaces", validateCancelInput({ reason: "a" + cc(0x202e) + "b" + cc(0) + "c" }).reason === "a b c");
  ok("cancel input: every platform enum value is accepted", Object.values(CANCEL_REASON).every((c) => validateCancelInput({ reasonCode: c }).ok) && Object.values(CANCEL_REASON).length === 7);
  ok("refund note: empty ok, 500 ok, 501 refused", validateRefundNote("").ok && validateRefundNote("a".repeat(500)).ok && !validateRefundNote("a".repeat(501)).ok && validateRefundNote("  x ").note === "x");
}

// 5. cancel flow (unpaid, then paid)
if (!PREVIEW) {
  asR("staff"); reset();
  on("GET", OID, { body: order() }); on("POST", OID + "/cancel", { body: order({ status: 1, can_cancel: false, cancelled_by: "merchant", refund_state: 0 }) });
  let r = await actions.cancelOrder(41);
  ok("cancel: unpaid order, no input -> ONE POST without a body, ok, refundNeeded false", r.ok === true && r.refundNeeded === false && posts().length === 1 && posts()[0].raw === "" && urlOf(posts()[0]).endsWith(OID + "/cancel"), JSON.stringify(calls));
  ok("cancel: the dialog carries the fixed warning and NO refund detail for an unpaid order", seenDialogs.length === 1 && /庫存會歸還/.test(seenDialogs[0].warning) && seenDialogs[0].detail === "");

  reset(); on("GET", OID, { body: order({ payment_status: 1 }) });
  on("POST", OID + "/cancel", { body: order({ payment_status: 1, status: 1, can_cancel: false, cancelled_by: "merchant", refund_state: 1, refund_needed_at: "2026-12-01T00:00:00Z" }) });
  r = await actions.cancelOrder(41, { reasonCode: "merchant_unavailable", reason: " 缺貨 " });
  ok("cancel: a PAID, unshipped order can be cancelled; the body carries reason_code and the trimmed reason", r.ok === true && posts().length === 1 && JSON.stringify(posts()[0].body) === JSON.stringify({ reason_code: "merchant_unavailable", reason: "缺貨" }), JSON.stringify(posts()));
  ok("cancel: the result says a manual refund is needed", r.refundNeeded === true);
  ok("cancel: the dialog for a paid order warns that the refund must be done by hand (core text, not copy)", seenDialogs[0].detail === coreText("cancel.detail.refund") && /不會自動退款/.test(seenDialogs[0].detail), seenDialogs[0].detail);

  reset(); auto = "no"; on("GET", OID, { body: order({ payment_status: 1 }) });
  r = await actions.cancelOrder(41);
  ok("cancel: declining sends nothing", r.cancelled === true && posts().length === 0);
  auto = "yes";

  reset(); on("GET", OID, { body: order({ can_cancel: false, cancel_blocked_reason: "shipped", fulfillment_status: 1 }) });
  let e = await rejects(() => actions.cancelOrder(41));
  ok("cancel: can_cancel false -> blocked with the calm 'shipped' text, nothing sent, no dialog", e && e.kind === "state" && e.message === t("cancelBlocked.shipped") && posts().length === 0 && seenDialogs.length === 0);
  reset(); on("GET", OID, { body: order({ can_cancel: false, cancel_blocked_reason: "policy_off" }) });
  e = await rejects(() => actions.cancelOrder(41));
  ok("cancel: an unlisted blocked reason gets the generic text", e && e.message === t("err.cancelBlocked"));

  for (const bad of [{ reasonCode: "x" }, { reason: "a".repeat(201) }]) {
    reset(); on("GET", OID, { body: order() });
    e = await rejects(() => actions.cancelOrder(41, bad));
    ok(`cancel: bad input ${JSON.stringify(bad).slice(0, 30)} -> invalid before any request`, e && e.kind === "invalid" && e.fields && calls.length === 0 && seenDialogs.length === 0);
  }

  reset(); on("GET", OID, { body: order() }); on("POST", OID + "/cancel", conflict("shipped"));
  e = await rejects(() => actions.cancelOrder(41));
  ok("cancel: a 409 with details.code shipped -> calm text, never the platform message", e && e.kind === "state" && e.message === t("cancelBlocked.shipped") && !/PLATFORM/.test(e.message));
  reset(); on("GET", OID, { body: order() }); on("POST", OID + "/cancel", conflict("order_changed"));
  e = await rejects(() => actions.cancelOrder(41));
  ok("cancel: another 409 code -> generic calm text", e && e.kind === "state" && e.message === t("err.cancelBlocked"));

  asR("viewer"); reset();
  e = await rejects(() => actions.cancelOrder(41));
  ok("cancel: without order.cancel -> permission, nothing sent", e && e.kind === "permission" && calls.length === 0);
}

// 6. mark refund handled
if (!PREVIEW) {
  asR("owner"); reset();
  on("GET", OID, { body: order({ status: 1, payment_status: 1, refund_state: 1 }) });
  on("POST", OID + "/refund-handled", { body: order({ status: 1, payment_status: 1, refund_state: 2, refund_note: "已退" }) });
  let r = await actions.markRefundHandled(41, { note: "  已退  " });
  ok("refund: owner marks handled -> ONE POST to /refund-handled with the trimmed note", r.ok === true && posts().length === 1 && urlOf(posts()[0]).endsWith(OID + "/refund-handled") && JSON.stringify(posts()[0].body) === JSON.stringify({ note: "已退" }), JSON.stringify(posts()));
  ok("refund: the core confirmation has the fixed warning, core title and the note in the detail", seenDialogs.length === 1 && seenDialogs[0].warning === fixedWarning("markRefundHandled") && seenDialogs[0].detail.includes("已退") && seenDialogs[0].buttons.includes(coreText("cf.markRefundHandled.yes")), JSON.stringify(seenDialogs));
  ok("refund: the dialog title is core text", seenDialogs[0].text.includes(coreText("cf.markRefundHandled.title", { id: 41 })));

  reset(); on("GET", OID, { body: order({ status: 1, refund_state: 1 }) }); on("POST", OID + "/refund-handled", { body: order({ refund_state: 2 }) });
  await actions.markRefundHandled(41);
  ok("refund: no note -> no body at all", posts().length === 1 && posts()[0].raw === "");

  reset(); auto = "no"; on("GET", OID, { body: order({ status: 1, refund_state: 1 }) });
  r = await actions.markRefundHandled(41, { note: "x" });
  ok("refund: declining the confirmation sends nothing", r.cancelled === true && posts().length === 0);
  auto = "yes";

  asR("staff"); reset();
  let e = await rejects(() => actions.markRefundHandled(41, {}));
  ok("refund: without order.refund (staff) -> permission, nothing sent, no dialog", e && e.kind === "permission" && calls.length === 0 && seenDialogs.length === 0);

  asR("owner");
  reset(); on("GET", OID, { body: order({ status: 1, refund_state: 2 }) });
  e = await rejects(() => actions.markRefundHandled(41, {}));
  ok("refund: already handled (seen on the fresh read) -> calm text, no dialog, no POST", e && e.kind === "state" && e.message === t("refund.err.alreadyHandled") && posts().length === 0 && seenDialogs.length === 0);
  reset(); on("GET", OID, { body: order({ status: 0, refund_state: 0 }) });
  e = await rejects(() => actions.markRefundHandled(41, {}));
  ok("refund: nothing to mark -> calm text, no POST", e && e.kind === "state" && e.message === t("refund.err.notNeeded") && posts().length === 0);

  for (const [code, key] of [["refund_not_needed", "refund.err.notNeeded"], ["refund_already_handled", "refund.err.alreadyHandled"]]) {
    reset(); on("GET", OID, { body: order({ status: 1, refund_state: 1 }) }); on("POST", OID + "/refund-handled", conflict(code));
    e = await rejects(() => actions.markRefundHandled(41, {}));
    ok(`refund: a 409 ${code} (a race) -> ActionError with calm text ${key}, platform text hidden`, e && e.isActionError && e.kind === "state" && e.message === t(key) && !/PLATFORM/.test(e.message) && posts().length === 1);
  }
  reset(); on("GET", OID, { body: order({ status: 1, refund_state: 1 }) }); on("POST", OID + "/refund-handled", { status: 403, body: { error: { code: "forbidden", message: "x" } } });
  e = await rejects(() => actions.markRefundHandled(41, {}));
  ok("refund: a 403 from the platform propagates (the view maps it with errorMessage)", e && e.status === 403 && posts().length === 1);

  reset(); on("GET", OID, { body: order({ status: 1, refund_state: 1 }) });
  e = await rejects(() => actions.markRefundHandled(41, { note: "a".repeat(501) }));
  ok("refund: a note over 500 characters -> invalid on /note, nothing sent", e && e.kind === "invalid" && e.fields["/note"] && calls.length === 0);
  asR("viewer"); reset();
  e = await rejects(() => actions.markRefundHandled(41, {}));
  ok("refund: order.view alone is not enough", e && e.kind === "permission" && calls.length === 0);
}

// 6b. paid more than once (platform change payment-safety): what is owed, what the declaration is about, and an order that is not what the screen showed
if (!PREVIEW) {
  const RH = OID + "/refund-handled", COUNT = "成功付款的筆數剛剛變了", MOVED = "在你打開之後有變動";
  const owes = (o = {}) => order({ payment_status: 1, refund_state: 1, succeeded_payments: 1, duplicate_payment: false, ...o }), twice = (o = {}) => owes({ succeeded_payments: 2, duplicate_payment: true, ...o });
  const reads = (...list) => on("GET", OID, ({ n }) => ({ body: list[Math.min(n, list.length) - 1] })), sent = () => posts().map((c) => c.body);
  const mark = (shown, note = "") => actions.markRefundHandled(41, { note, shown });
  asR("owner");

  reset(); reads(twice()); on("POST", RH, { body: twice({ refund_state: 2 }) });
  let r = await mark(twice());
  ok("repeat: the count that was seen goes along, no other field", r.ok === true && JSON.stringify(sent()) === '[{"expected_succeeded_payments":2}]', JSON.stringify(sent()));
  ok("repeat: the question is about the extra money, and that the order goes on", seenDialogs[0].detail === coreText("refund.detail.extra", { id: 41 }) && /照常進行/.test(seenDialogs[0].detail), seenDialogs[0].detail);
  for (const [name, o] of [["cancelled", { status: 1 }], ["returned", { fulfillment_status: 3 }]]) {
    reset(); reads(twice(o)); on("POST", RH, { body: twice({ refund_state: 2 }) }); await mark(twice(o), "轉帳");
    ok(`repeat and ${name}: the question is about all of it, with the note below`, seenDialogs[0].detail === `${coreText("refund.detail.all", { id: 41 })}\n${coreText("refund.detail.note", { note: "轉帳" })}` && JSON.stringify(sent()) === '[{"note":"轉帳","expected_succeeded_payments":2}]', seenDialogs[0].detail);
  }
  reset(); reads(owes({ status: 1 })); on("POST", RH, { body: owes({ refund_state: 2 }) }); await mark(owes({ status: 1 }));
  ok("paid once: no word about a second payment; the count goes along all the same", seenDialogs[0].detail === "" && JSON.stringify(sent()) === '[{"expected_succeeded_payments":1}]');

  for (const [name, now] of [["a cancellation", { status: 1 }], ["a return", { fulfillment_status: 3 }], ["another payment", { succeeded_payments: 3 }]]) {
    reset(); reads(twice(now)); on("POST", RH, { body: {} });
    let e = await rejects(() => mark(twice()));
    ok(`${name} since the screen was read: refused before the question, nothing sent`, e && e.kind === "state" && e.message.includes(MOVED) && posts().length === 0 && seenDialogs.length === 0, e && e.message);
    reset(); reads(twice(), twice(now)); on("POST", RH, { body: {} });
    e = await rejects(() => mark(twice()));
    ok(`${name} while the question is open: nothing sent`, e && e.kind === "state" && e.message.includes(MOVED) && posts().length === 0 && seenDialogs.length === 1, e && e.message);
  }
  reset(); reads(twice(), twice({ refund_state: 2 })); let e = await rejects(() => mark(twice()));
  ok("marked by somebody else while the question is open: said, nothing sent", e && e.message === t("refund.err.alreadyHandled") && posts().length === 0);
  reset(); reads(twice()); on("POST", RH, conflict("succeeded_payments_changed")); e = await rejects(() => mark(twice()));
  ok("another payment in the last moment: its own words, kind state (the screen reads the order again)", e && e.kind === "state" && e.message.includes(COUNT) && posts().length === 1, e && e.message);
  reset(); reads(twice()); on("POST", RH, conflict("something_new")); e = await rejects(() => mark(twice()));
  ok("a 409 with a code nobody knows: 'it changed', never 'no refund is needed'", e && e.kind === "state" && e.message.includes(MOVED));
  reset(); reads(twice()); on("POST", RH, { status: 409, body: { error: { code: "conflict", message: "x" } } }); e = await rejects(() => mark(twice()));
  ok("a 409 without a code: the same", e && e.kind === "state" && e.message.includes(MOVED));
  reset(); reads(order({ status: 1, payment_status: 1, refund_state: 1 })); on("POST", RH, { body: {} }); await mark(order({ status: 1, payment_status: 1, refund_state: 1 }), "x");
  ok("a platform without the new fields: the body is what it always was", JSON.stringify(sent()) === '[{"note":"x"}]' && seenDialogs[0].detail === coreText("refund.detail.note", { note: "x" }));

  // the screen, both design layers
  const settle = async () => { for (let i = 0; i < 30; i++) await new Promise((f) => setImmediate(f)); };
  for (const layer of ["design", "design-defaults"]) {
    const L = (s) => `${layer}: ${s}`, view = (await imp(`${layer}/views/order-detail.js`)).default;
    const open = async () => {
      on("GET", OID + "/payments", { body: { payments: [] } }); on("GET", OID + "/shipments", { body: { shipments: [] } });
      const root = new FNode("div"); await view(root, makeContext({ routeId: "orderDetail", params: { id: "41" } })); await settle();
      const at = (id) => all(root).find((n) => (n.attrs["data-testid"] || n.dataset.testid) === id);
      return { root, at, hint: () => at("refund-pending-text")?.textContent || "", go: async () => { for (const f of at("refund-form").listeners.submit) f({ preventDefault() {} }); await settle(); } };
    };
    const old = order({ status: 1, payment_status: 1, refund_state: 1 });
    reset(); reads(old); let v = await open();
    ok(L("paid once, or a platform that does not tell: no word about a cancellation, a return or a second payment"), v.hint() === t("refund.pending.text") && !/取消|退貨|重複|undefined|NaN/.test(v.hint()), v.hint());
    for (const [name, o, yes, no] of [["the order goes on", {}, "只退多收的那 1 筆，訂單照常進行，不影響出貨", /取消|退貨/], ["cancelled", { status: 1 }, "2 筆都要退給客人，已經退過的不用再退", /只退|照常/], ["returned", { fulfillment_status: 3 }, "除了退貨的款項，多收的 1 筆也要退給客人", /只退|照常/]]) {
      reset(); reads(twice(o)); v = await open(); ok(L(`paid twice, ${name}`), v.hint().includes(yes) && v.hint().includes("2 筆付款") && !no.test(v.hint()), v.hint());
    }
    reset(); reads(twice({ succeeded_payments: 3 })); v = await open(); ok(L("paid three times: two of them go back"), v.hint().includes("只退多收的那 2 筆"), v.hint());
    reset(); reads(twice()); v = await open(); ok(L("an order that goes on is not headed 取消"), v.root.textContent.includes(t("refund.titleOnly")) && !v.root.textContent.includes(t("refund.title")));
    // the screen hands the order it shows to the core, and reads it again after a refusal; the note stays
    let first = true; reset(); on("GET", OID, () => ({ body: first ? twice() : twice({ succeeded_payments: 3 }) })); on("POST", RH, { body: {} }); v = await open(); first = false;
    const note = v.at("refund-note-input"); note.value = "寫好的"; for (const f of note.listeners.input || []) f({}); await v.go();
    ok(L("another payment since the page was read: nothing sent, the page shows it, the note stays"), posts().length === 0 && seenDialogs.length === 0 && v.hint().includes("3 筆付款") && v.at("refund-note-input").value === "寫好的", `${v.hint()} ${v.at("refund-note-input").value}`);
  }
}

// 7. preview / read-only host
{
  asR("owner"); reset();
  on("GET", OID, { body: order({ status: 1, refund_state: 1 }) });
  const e1 = await rejects(() => actions.markRefundHandled(41, {}));
  const e2 = await rejects(() => actions.cancelOrder(41, {}));
  if (PREVIEW) ok("preview: markRefundHandled and cancelOrder are refused with reason read_only and send nothing", e1 && e1.reason === "read_only" && e2 && e2.reason === "read_only" && calls.length === 0 && seenDialogs.length === 0);
  else ok("normal host: both reach the platform (not read-only)", !(e1 && e1.reason === "read_only") && !(e2 && e2.reason === "read_only"));
}

process.stdout.write(`[${MODE}] test-refund: ${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);
