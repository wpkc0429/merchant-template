#!/usr/bin/env node
// Offline tests of the merchant settings (D31): the validation tables, the sealed API capabilities, the permission matrix of the three routes and the navigation item, what the
// design layer did NOT get (no ctx name for ECPay / hook / settings, no route id), the manual point adjustment (confirmation, balance rules, never sent twice, unknown outcome) and the
// settings controllers against a fake platform: every answer is FIXED text, no secret ever appears in a message, a log or a request that should not carry it. Run:
// node scripts/test-settings.mjs (scripts/test-guard.mjs runs it too). It runs itself twice: as a normal page and as a PREVIEW host (ST_MODE=preview).
// Test secrets are random fake strings made at run time; nothing here talks to a real ECPay or a real platform.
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
  append(...k) { for (const c of k) { c.parent = this; this.children.push(c); } }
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
const seenDialogs = [];
function answerDialog(d) {
  const nodes = all(d);
  const buttons = nodes.filter((n) => n.tag === "button");
  seenDialogs.push({ text: d.textContent, warning: nodes.find((n) => n.attrs["data-testid"] === "confirm-warning")?.textContent || "", detail: nodes.find((n) => n.attrs["data-testid"] === "confirm-detail")?.textContent || "", buttons: buttons.map((b) => b.textContent) });
  const btn = (typeof auto === "function" ? auto() : auto) === "yes" ? buttons.find((b) => b.dataset.testid === "confirm-yes") : buttons[0];
  if (btn) for (const f of btn.listeners.click || []) f({ isTrusted: true });
}
g.Node = FNode;
g.document = { createElement: (t) => new FNode(t), createTextNode: textNode, createComment: () => new FNode("#comment"), body: new FNode("body"), head: new FNode("head"), documentElement: new FNode("html"), getElementById: () => null };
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
  calls.push({ method, url: u.replace("http://localhost:8080/api/v1", ""), body, raw: init.body || "", idem: (init.headers || {})["Idempotency-Key"] || "" });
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
const settings = await imp("core/settings.js");
const lib = await imp("lib/shop-settings.js");
const ecpay = await imp("lib/ecpay.js");
const hook = await imp("lib/publish-hook.js");
const members = await imp("lib/members.js");
const { intentKeeper, INTENT_MAX_AGE_MS, INTENT_MAX_KEPT } = await imp("lib/idempotency-key.js");
const { ROUTES, NAV } = await imp("core/routes.js");
const { ROUTE_IDS, ICON_NAMES, WARNED_CONFIRM_IDS, validateRoutes, validateCopy } = await imp("lib/design-schema.js");
const { CORE_TEXT, CORE_CONFIRM_IDS, coreText } = await imp("lib/fixed-text.js");
const { FIXED_WARNINGS } = await imp("core/warnings.js");
await loadDesign();
await signIn(net, "secret-access-token-123");
session.shopID = 7; session.shopName = "Test Shop";

const PERMS = {
  owner: ["site.view", "site.update", "payment_credential.manage", "content.manage", "content.view", "point.adjust", "point.view", "member.view", "order.view", "user.manage_members"],
  editor: ["site.view", "point.adjust", "point.view", "member.view", "order.view", "content.view"],
  staff: ["order.view", "member.view"],
};
const as = (who) => setPermissions(PERMS[who]);
const can = (who, perm) => perm.every((p) => PERMS[who].includes(p));

// ── 1. validation tables ──
{
  const v = members.validateAdjustment;
  const bidi = cc(0x202e), nul = cc(0);
  const table = [
    ["positive", { delta: 100, reason: "補發點數" }, true],
    ["negative", { delta: -50, reason: "更正錯誤" }, true],
    ["the cap", { delta: 100000, reason: "x" }, true],
    ["the cap negative", { delta: -100000, reason: "x" }, true],
    ["over the cap", { delta: 100001, reason: "x" }, "/points_delta:max"],
    ["zero", { delta: 0, reason: "x" }, "/points_delta:zero"],
    ["a string is not a number", { delta: "10", reason: "x" }, "/points_delta:int"],
    ["a float", { delta: 1.5, reason: "x" }, "/points_delta:int"],
    ["NaN", { delta: NaN, reason: "x" }, "/points_delta:int"],
    ["Infinity", { delta: Infinity, reason: "x" }, "/points_delta:int"],
    ["missing delta", { reason: "x" }, "/points_delta:int"],
    ["reason required", { delta: 5, reason: "" }, "/reason:required"],
    ["reason only spaces", { delta: 5, reason: "  " + cc(0x3000) + " " }, "/reason:required"],
    ["reason 200 characters", { delta: 5, reason: "a".repeat(200) }, true],
    ["reason 201", { delta: 5, reason: "a".repeat(201) }, "/reason:long"],
    ["reason 200 emoji (code points, not UTF-16 units)", { delta: 5, reason: "😀".repeat(200) }, true],
    ["reason 201 emoji", { delta: 5, reason: "😀".repeat(201) }, "/reason:long"],
    ["reason with a control character", { delta: 5, reason: "a" + nul + "b" }, "/reason:control"],
    ["reason with a right-to-left override", { delta: 5, reason: "a" + bidi + "b" }, "/reason:control"],
    ["reason with a newline", { delta: 5, reason: "a\nb" }, "/reason:control"],
    ["reason not a string", { delta: 5, reason: 12 }, "/reason:required"],
  ];
  for (const [name, input, expect] of table) {
    const r = v(input);
    const got = r.ok ? true : Object.entries(r.fields).map(([p, c]) => `${p}:${c}`).join(",");
    ok(`adjustment: ${name}`, got === expect, `got ${got}`);
  }
  ok("adjustment: the reason is trimmed like Go TrimSpace", v({ delta: 1, reason: cc(0x3000) + "ok " }).reason === "ok");
  ok("ADJUST_MAX is 100000 and REASON_MAX is 200", members.ADJUST_MAX === 100000 && members.REASON_MAX === 200);

  const c = ecpay.validateCredentials;
  const K = rnd(8), I = rnd(8);
  ok("credentials: first time needs both hashes", JSON.stringify(c({ merchantId: "2000132", hashKey: "", hashIv: "" }, { firstTime: true }).fields) === JSON.stringify({ "/hash_key": "required", "/hash_iv": "required" }));
  ok("credentials: first time with both", c({ merchantId: " 2000132 ", hashKey: K, hashIv: I }, { firstTime: true }).value.merchant_id === "2000132");
  ok("credentials: an update with blank hashes OMITS them (keep)", JSON.stringify(c({ merchantId: "2000132", hashKey: "", hashIv: "" }).value) === JSON.stringify({ merchant_id: "2000132" }));
  ok("credentials: an update with only a new HashKey sends only that", JSON.stringify(Object.keys(c({ merchantId: "1", hashKey: K, hashIv: "" }).value)) === JSON.stringify(["merchant_id", "hash_key"]));
  ok("credentials: merchant id required", c({ merchantId: "  ", hashKey: K, hashIv: I }).fields["/merchant_id"] === "required");
  ok("credentials: merchant id too long (191)", c({ merchantId: "a".repeat(192) }).fields["/merchant_id"] === "long" && c({ merchantId: "a".repeat(191) }).ok);
  ok("credentials: a hash longer than 64 is refused", c({ merchantId: "1", hashKey: "a".repeat(65) }).fields["/hash_key"] === "long" && c({ merchantId: "1", hashKey: "a".repeat(64) }).ok);
  ok("credentials: control characters are refused in every field", ["merchantId", "hashKey", "hashIv"].every((f) => Object.values(c({ merchantId: "1", [f]: "a" + cc(0) + "b" }).fields || {})[0] === "control"));
  ok("credentials: unchanged choose_payment is omitted, a change is sent, clearing sends null", !("choose_payment" in c({ merchantId: "1", choosePayment: "Credit" }, { currentChoose: "Credit" }).value) && c({ merchantId: "1", choosePayment: "ALL" }, { currentChoose: "Credit" }).value.choose_payment === "ALL" && c({ merchantId: "1", choosePayment: "" }, { currentChoose: "Credit" }).value.choose_payment === null);
  ok("credentials: the refusal never carries the value", !JSON.stringify(c({ merchantId: "1", hashKey: K + cc(0) }).fields).includes(K));

  const hv = hook.validateHookUrl;
  ok("hook url: https accepted and trimmed", hv("  https://api.cloudflare.com/client/v4/x  ").value === "https://api.cloudflare.com/client/v4/x");
  ok("hook url: http refused", hv("http://a.example/x").code === "scheme");
  ok("hook url: empty, spaces inside, control, too long", hv("").code === "required" && hv("https://a b").code === "control" && hv("https://a.example/" + cc(7)).code === "control" && hv("https://a.example/" + "a".repeat(600)).code === "long");

  ok("timezone: names, null and the empty string", lib.validateTimezone("Asia/Taipei").value === "Asia/Taipei" && lib.validateTimezone("").value === null && lib.validateTimezone(null).value === null);
  ok("timezone: a fixed offset, Local and junk are refused", ["+08:00", "UTC+8", "Local", "asia taipei", "../x", 5, "a".repeat(70)].every((x) => !lib.validateTimezone(x).ok));
  const b = lib.validateBranding;
  ok("branding: lower-cases colours and trims", JSON.stringify(b({ logo_url: " https://img.example.com/l.png ", primary_color: "#1A73E8", accent_color: "" }).value) === JSON.stringify({ logo_url: "https://img.example.com/l.png", primary_color: "#1a73e8", accent_color: "" }));
  ok("branding: bad colour, javascript: logo, a logo with a password in the URL", b({ primary_color: "red" }).fields["/primary_color"] === "color" && b({ logo_url: "javascript:alert(1)" }).fields["/logo_url"] === "logo" && b({ logo_url: "https://u:p@x.example/l.png" }).fields["/logo_url"] === "logo");

  const f = lib.failure(new ApiError(422, { error: { code: "validation_failed", message: "hash_key abc is wrong", details: [{ pointer: "/hash_key", message: "RAW " + K }, { pointer: "x y" }, { code: "stage_merchant_id" }] } }, { get: () => null }));
  ok("failure(): only status, code, safe pointers and detail codes", f.status === 422 && f.code === "validation_failed" && JSON.stringify(f.pointers) === '["/hash_key"]' && JSON.stringify(f.detailCodes) === '["stage_merchant_id"]' && !JSON.stringify(f).includes(K) && !JSON.stringify(f).includes("RAW"));
  ok("failure(): a network error has status 0", lib.failure(new TypeError("Failed to fetch")).status === 0);
}

// ── 2. what the design layer did not get ──
{
  const api = JSON.parse(readFileSync(path.join(ROOT, "lib/public-api.json"), "utf8"));
  const actionsList = api["ctx.actions"];
  ok("public-api.json: ctx.actions gained adjustMemberPoints", actionsList.includes("adjustMemberPoints"));
  ok("public-api.json: no name for ECPay, hooks, secrets or shop settings anywhere", !JSON.stringify(api).match(/ecpay|hook|secret|hash|credential|shopSettings|timezone|branding/i));
  ok("public-api.json: ctx.data did not change for settings (no getSettings / listSettings)", !api["ctx.data"].some((n) => /setting/i.test(n)));
  ok("ROUTE_IDS has no settings route", !ROUTE_IDS.some((id) => /^settings/.test(id)));
  ok("ICON_NAMES has settings", ICON_NAMES.includes("settings"));
  const vr = validateRoutes({ settings: "views/settings.js", settingsPayments: "views/settings-payments.js", settingsPublishHook: "views/x.js", home: "views/home.js" });
  ok("design/routes.js cannot map a settings route (ignored with a warning)", Object.keys(vr.routes).join() === "home" && vr.warnings.length === 3 && vr.warnings.every((w) => /unknown route id/.test(w)));
  const keys = Object.keys(CORE_TEXT).filter((k) => /^st\./.test(k));
  const defaults = (await imp("design-defaults/copy.js")).default;
  ok("no st.* or settings confirm key exists in the copy (the wording is core-owned)", !Object.keys(defaults).some((k) => /^st\./.test(k) || /^confirm\.(changeTimezone|saveEcpayCredentials|setPublishHook|fireHook|deletePublishHook|rotateHookSecret)\./.test(k)) && keys.length > 50);
  ok("copy cannot define a fixed warning of the new ids", ["adjustPoints", "changeTimezone", "saveEcpayCredentials", "setPublishHook", "fireHook", "deletePublishHook", "rotateHookSecret"].every((id) => validateCopy({ [`confirm.${id}.warning`]: "x" }, defaults).warnings.some((w) => /FIXED/.test(w))));
  ok("seven new warned ids, all core-owned (title and buttons not in copy)", ["adjustPoints", "changeTimezone", "saveEcpayCredentials", "setPublishHook", "fireHook", "deletePublishHook", "rotateHookSecret"].every((id) => WARNED_CONFIRM_IDS.includes(id) && FIXED_WARNINGS[id])
    && ["adjustPoints", "changeTimezone", "saveEcpayCredentials", "setPublishHook", "fireHook", "deletePublishHook", "rotateHookSecret"].every((id) => CORE_CONFIRM_IDS.includes(id) && CORE_TEXT[`cf.${id}.title`] && CORE_TEXT[`cf.${id}.yes`]));
  ok("the fixed warnings carry the owner's wording", /無法刪除，只能再做一筆反向調整/.test(FIXED_WARNINGS.adjustPoints) && /日界線會改變/.test(FIXED_WARNINGS.changeTimezone) && /不會再顯示 HashKey／HashIV/.test(FIXED_WARNINGS.saveEcpayCredentials)
    && /網址等同授權/.test(FIXED_WARNINGS.setPublishHook) && /呼叫上限/.test(FIXED_WARNINGS.fireHook) && /舊的簽章會立刻失效/.test(FIXED_WARNINGS.rotateHookSecret));
}

// ── 3. the permission matrix of the routes and the navigation item ──
{
  const R = Object.fromEntries(ROUTES.map((r) => [r.id, r]));
  ok("three core routes with the owner's patterns and nodes", R.settings.pattern === "/settings" && R.settings.perm.join() === "site.view" && R.settingsPayments.pattern === "/settings/payments" && R.settingsPayments.perm.join() === "payment_credential.manage"
    && R.settingsPublishHook.pattern === "/settings/publish-hook" && R.settingsPublishHook.perm.join() === "content.manage" && ["settings", "settingsPayments", "settingsPublishHook"].every((id) => R[id].core === true && R[id].nav === "settings"));
  const expect = { owner: [true, true, true], editor: [true, false, false], staff: [false, false, false] };
  for (const who of Object.keys(expect)) {
    const got = ["settings", "settingsPayments", "settingsPublishHook"].map((id) => can(who, R[id].perm));
    ok(`${who}: /settings, /settings/payments, /settings/publish-hook = ${expect[who]}`, got.join() === expect[who].join(), got.join());
  }
  const nav = NAV.find((n) => n.key === "settings");
  ok("nav: settings item, icon settings, needs site.view, second to last (before profile)", nav && nav.icon === "settings" && nav.href === "#/settings" && nav.perm.join() === "site.view" && NAV[NAV.length - 2] === nav && NAV[NAV.length - 1].key === "profile");
  ok("nav: owner and editor see it, staff does not", can("owner", nav.perm) && can("editor", nav.perm) && !can("staff", nav.perm));
}

// ── 4. the point adjustment ──
const MEMBER = { id: 5, email: "buyer@example.com", points: 120, level: { name: "銀" }, status: 1, registered: true };
const member = (points = 120) => ({ ...MEMBER, points });
const adjustApi = (reply) => on("POST", "/members/5/points/adjust", reply);
{
  as("staff");
  reset();
  let e = await rejects(() => actions.adjustMemberPoints(5, { delta: 10, reason: "x" }));
  ok("adjust: staff is refused before anything is sent", (PREVIEW ? e && e.reason === "read_only" : e && e.kind === "permission") && calls.length === 0 && seenDialogs.length === 0, e && e.message);
  as("owner");
  reset();
  e = await rejects(() => actions.adjustMemberPoints(5, { delta: 10, reason: "x" }));
  if (PREVIEW) {
    ok("adjust: on a preview host it is read-only and nothing is sent", e && e.reason === "read_only" && calls.length === 0 && seenDialogs.length === 0);
  } else {
    on("GET", "/members/5", { body: member(120) });
    // invalid input: nothing is read, nothing is sent
    reset(); on("GET", "/members/5", { body: member(120) });
    e = await rejects(() => actions.adjustMemberPoints(5, { delta: 0, reason: "x" }));
    ok("adjust: invalid input (zero) -> invalid with a field text, no request at all", e && e.kind === "invalid" && e.fields["/points_delta"] && calls.length === 0);
    e = await rejects(() => actions.adjustMemberPoints(5, { delta: 100001, reason: "x" }));
    ok("adjust: over the cap -> invalid, no request", e && e.kind === "invalid" && /100,000/.test(e.fields["/points_delta"]) && calls.length === 0);
    e = await rejects(() => actions.adjustMemberPoints(5, { delta: 5, reason: " " }));
    ok("adjust: empty reason -> invalid, no request", e && e.kind === "invalid" && e.fields["/reason"] && calls.length === 0);
    e = await rejects(() => actions.adjustMemberPoints("abc", { delta: 5, reason: "x" }));
    ok("adjust: a bad member id -> gone, no request", e && e.reason === "gone" && calls.length === 0);

    // a negative balance is refused after a FRESH read, before any dialog or POST
    reset(); on("GET", "/members/5", { body: member(30) });
    e = await rejects(() => actions.adjustMemberPoints(5, { delta: -31, reason: "更正" }));
    ok("adjust: a balance below zero -> invalid on /points_delta, one fresh GET, no dialog, no POST", e && e.kind === "invalid" && e.fields["/points_delta"] && /30/.test(e.fields["/points_delta"]) && calls.length === 1 && calls[0].method === "GET" && seenDialogs.length === 0);

    // cancelled confirmation sends nothing
    reset(); auto = "no"; on("GET", "/members/5", { body: member(120) }); adjustApi({ body: { points: 130 } });
    let r = await actions.adjustMemberPoints(5, { delta: 10, reason: "活動贈點" });
    ok("adjust: declining the confirmation returns {cancelled} and sends no POST", r.cancelled === true && posts().length === 0 && seenDialogs.length === 1);

    // the confirmation shows the delta, the balance after, the reason and the FIXED warning
    reset(); on("GET", "/members/5", { body: member(120) }); adjustApi({ body: { points: 130, level: { name: "銀" } } });
    r = await actions.adjustMemberPoints(5, { delta: 10, reason: "  活動贈點  " });
    const d = seenDialogs[0];
    ok("adjust: the dialog shows who, +delta, balance before and after, the reason, and the fixed warning", d && /buyer@example.com/.test(d.detail) && /\+10/.test(d.detail) && /120/.test(d.detail) && /130/.test(d.detail) && /活動贈點/.test(d.detail) && d.warning === FIXED_WARNINGS.adjustPoints, JSON.stringify(d));
    ok("adjust: after confirmation exactly one POST with exactly the two fields (trimmed reason)", posts().length === 1 && JSON.stringify(posts()[0].body) === JSON.stringify({ points_delta: 10, reason: "活動贈點" }) && posts()[0].url.endsWith("/admin/sites/7/members/5/points/adjust"));
    ok("adjust: resolves to {ok, points, level}", r.ok === true && r.points === 130 && r.level.name === "銀");

    // the platform refuses (definite): mapped to fixed wording, the platform's message is not shown
    reset(); on("GET", "/members/5", { body: member(120) }); adjustApi({ status: 422, body: { error: { code: "validation_failed", message: "PLATFORM SAYS NO", details: [{ pointer: "/reason" }] } } });
    e = await rejects(() => actions.adjustMemberPoints(5, { delta: 10, reason: "x" }));
    ok("adjust: a 422 -> invalid on /reason with calm text, no platform message, one POST (never retried)", e && e.kind === "invalid" && e.fields["/reason"] && !/PLATFORM/.test(e.message + JSON.stringify(e.fields)) && posts().length === 1);
    reset(); on("GET", "/members/5", { body: member(120) }); adjustApi({ status: 403, body: { error: { code: "forbidden", message: "x" } } });
    e = await rejects(() => actions.adjustMemberPoints(5, { delta: 10, reason: "x" }));
    ok("adjust: a 403 from the platform -> permission", e && e.kind === "permission" && posts().length === 1);

    // unknown outcome: never re-sent; the balance decides
    for (const [label, fail] of [["a lost connection", new TypeError("Failed to fetch")], ["a 500", { status: 500, body: { error: { code: "boom", message: "x" } } }], ["a 504", { status: 504, body: null }]]) {
      reset(); let gets = 0;
      on("GET", "/members/5", () => ({ body: member(++gets === 1 ? 120 : 130) })); adjustApi(fail);
      r = await actions.adjustMemberPoints(5, { delta: 10, reason: "活動贈點" });
      ok(`adjust: ${label}, then the balance reads old + delta -> success (recovered), exactly ONE POST`, r.ok === true && r.recovered === true && r.points === 130 && posts().length === 1, JSON.stringify(r));
      reset(); gets = 0;
      on("GET", "/members/5", () => ({ body: member(120) })); adjustApi(fail);
      e = await rejects(() => actions.adjustMemberPoints(5, { delta: 10, reason: "活動贈點" }));
      ok(`adjust: ${label}, balance unchanged -> unknown_outcome (check the ledger), exactly ONE POST`, e && e.reason === "unknown_outcome" && /不要重複送出/.test(e.message) && posts().length === 1);
      reset();
      on("GET", "/members/5", () => (gets++ === 0 ? { body: member(120) } : new TypeError("down"))); adjustApi(fail); gets = 0;
      e = await rejects(() => actions.adjustMemberPoints(5, { delta: 10, reason: "活動贈點" }));
      ok(`adjust: ${label} and the re-read fails too -> unknown_outcome, ONE POST`, e && e.reason === "unknown_outcome" && posts().length === 1);
    }

    // Idempotency-Key: one per intent. Same values re-submitted after an unknown outcome reuse it; changed values, or a success, get a new one.
    const KEY_RE = /^[\x21-\x7e]{8,255}$/;
    reset(); on("GET", "/members/5", { body: member(120) }); adjustApi({ body: { points: 130 } });
    await actions.adjustMemberPoints(5, { delta: 10, reason: "k1" });
    const k1 = posts()[0].idem;
    ok("adjust: the POST carries a valid Idempotency-Key (8-255 visible ASCII)", KEY_RE.test(k1), k1);
    await actions.adjustMemberPoints(5, { delta: 10, reason: "k1" });
    ok("adjust: after a success the SAME values get a NEW key (a deliberate second adjustment)", posts().length === 2 && KEY_RE.test(posts()[1].idem) && posts()[1].idem !== k1);
    reset(); on("GET", "/members/5", { body: member(120) }); adjustApi(new TypeError("Failed to fetch"));
    await rejects(() => actions.adjustMemberPoints(5, { delta: 10, reason: "k2" }));
    await rejects(() => actions.adjustMemberPoints(5, { delta: 10, reason: "k2" }));
    ok("adjust: after an unknown outcome a re-submit of the same values REUSES the key", posts().length === 2 && posts()[0].idem && posts()[0].idem === posts()[1].idem);
    await rejects(() => actions.adjustMemberPoints(5, { delta: 11, reason: "k2" }));
    ok("adjust: a different amount gets a new key", posts().length === 3 && posts()[2].idem && posts()[2].idem !== posts()[1].idem);
    reset(); on("GET", "/members/5", { body: member(120) }); adjustApi({ status: 422, body: { error: { code: "idempotency_key_reused", message: "x" } } });
    e = await rejects(() => actions.adjustMemberPoints(5, { delta: 12, reason: "k3" }));
    const kr = posts()[0].idem;
    ok("adjust: 422 idempotency_key_reused -> the existing calm invalid error", e && e.kind === "invalid" && !/idempotency/i.test(e.message));
    await rejects(() => actions.adjustMemberPoints(5, { delta: 12, reason: "k3" }));
    ok("adjust: after a definite refusal the key is dropped (the next try gets a new one)", posts()[1].idem && posts()[1].idem !== kr);
    reset(); on("GET", "/members/5", { body: member(120) }); adjustApi({ status: 409, body: { error: { code: "idempotency_key_in_progress", message: "x" } } });
    e = await rejects(() => actions.adjustMemberPoints(5, { delta: 13, reason: "k4" }));
    await rejects(() => actions.adjustMemberPoints(5, { delta: 13, reason: "k4" }));
    ok("adjust: 409 idempotency_key_in_progress -> an error, and the key is KEPT for the re-submit", e && e.kind && posts().length === 2 && posts()[0].idem === posts()[1].idem);

    // the 409 in progress is an unknown outcome: the ledger text, key kept (above); not the generic error
    ok("adjust: 409 idempotency_key_in_progress shows the unknown-outcome (check the ledger) text, not the generic one", e && e.reason === "unknown_outcome" && /不要重複送出/.test(e.message));
    // GETs never carry the key
    ok("no GET (member read) carries an Idempotency-Key", calls.filter((c) => c.method === "GET").every((c) => c.idem === "") && calls.some((c) => c.method === "GET"));
    // interleaving: A (member 5) unknown, B (member 6) success, A re-submitted reuses A's key
    reset(); on("GET", "/members/5", { body: member(120) }); on("GET", "/members/6", { body: { ...member(50), id: 6 } });
    adjustApi(new TypeError("Failed to fetch")); on("POST", "/members/6/points/adjust", { body: { points: 60 } });
    await rejects(() => actions.adjustMemberPoints(5, { delta: 10, reason: "ia" }));
    await actions.adjustMemberPoints(6, { delta: 10, reason: "ib" });
    await rejects(() => actions.adjustMemberPoints(5, { delta: 10, reason: "ia" }));
    const pa = posts().filter((c) => c.url.includes("/members/5/"));
    ok("adjust: member A unknown, member B success, A re-submitted REUSES A's key (B's success does not wipe it)", pa.length === 2 && pa[0].idem && pa[0].idem === pa[1].idem && posts().find((c) => c.url.includes("/members/6/")).idem !== pa[0].idem);
    // concurrent A and B in flight keep both
    reset(); on("GET", "/members/5", { body: member(120) }); on("GET", "/members/6", { body: { ...member(50), id: 6 } });
    adjustApi(new TypeError("Failed to fetch")); on("POST", "/members/6/points/adjust", new TypeError("Failed to fetch"));
    await Promise.all([rejects(() => actions.adjustMemberPoints(5, { delta: 10, reason: "ca" })), rejects(() => actions.adjustMemberPoints(6, { delta: 10, reason: "cb" }))]);
    await Promise.all([rejects(() => actions.adjustMemberPoints(5, { delta: 10, reason: "ca" })), rejects(() => actions.adjustMemberPoints(6, { delta: 10, reason: "cb" }))]);
    const byM = (m) => posts().filter((c) => c.url.includes(`/members/${m}/`));
    ok("adjust: two concurrent unknown outcomes each keep their own key for the re-submit", byM(5).length === 2 && byM(6).length === 2 && byM(5)[0].idem === byM(5)[1].idem && byM(6)[0].idem === byM(6)[1].idem && byM(5)[0].idem !== byM(6)[0].idem);
    // the keeper itself: expiry with an injectable clock, signature isolation, size cap
    { let now = 1000; const kp = intentKeeper(() => now);
      const a = kp.pick("a"), b = kp.pick("b");
      ok("keeper: the same signature gets the same key, another signature a different one", kp.pick("a") === a && a && b && a !== b);
      kp.settle("a"); ok("keeper: settle(sig) forgets only that signature", kp.pick("b") === b && kp.pick("a") !== a);
      const b1 = kp.pick("b"); now += INTENT_MAX_AGE_MS - 1; ok("keeper: still reused just under 30 minutes", kp.pick("b") === b1);
      now += 2; ok("keeper: a new key after 30 minutes", kp.pick("b") !== b1);
      const kc = intentKeeper(() => now); const first = kc.pick("s0"); for (let i = 1; i <= INTENT_MAX_KEPT; i++) kc.pick(`s${i}`);
      ok("keeper: the number of kept intents is capped (the oldest is dropped)", kc.pick("s0") !== first); }
    // double submit: the second call is refused while the first is in flight
    reset(); let release; const gate = new Promise((res) => { release = res; });
    g.__slow = true;
    on("GET", "/members/5", { body: member(120) }); adjustApi({ body: { points: 130 } });
    const origFetch = g.fetch;
    g.fetch = async (u, i) => { if ((i?.method || "GET") === "POST") await gate; return origFetch(u, i); };
    const p1 = actions.adjustMemberPoints(5, { delta: 10, reason: "x" });
    await new Promise((res) => setTimeout(res, 20));
    e = await rejects(() => actions.adjustMemberPoints(5, { delta: 10, reason: "x" }));
    ok("adjust: a second call for the same member while one is in flight is refused (in_progress), no second request", e && e.reason === "in_progress" && calls.filter((c) => c.method === "GET").length === 1);
    release(); r = await p1; g.fetch = origFetch;
    ok("adjust: the first call still completes with ONE POST", r.ok === true && posts().length === 1);
    reset(); on("GET", "/members/5", { body: member(120) }); adjustApi({ body: { points: 130 } });
    r = await actions.adjustMemberPoints(5, { delta: 10, reason: "x" });
    ok("adjust: after it ended the flag is gone (a new adjustment works)", r.ok === true);

    // the ledger carries the actor
    reset(); on("GET", "/points/transactions", { body: { transactions: [{ id: 1, kind: 2, points_delta: 5, reason: "x", actor_label: "Mei", created_at: "2026-11-29T00:00:00Z" }, { id: 2, kind: 0, points_delta: 1, reason: "", order_id: 3, created_at: "2026-11-29T00:00:00Z" }], total: 2 } });
    const led = await members.listPointTransactions(7, 5);
    ok("ledger: items gain `actor` from actor_label (null when absent)", led.items[0].actor === "Mei" && led.items[1].actor === null && led.items[0].reason === "x");
  }
  as("editor");
  reset();
  e = await rejects(() => actions.adjustMemberPoints(5, { delta: 10, reason: "x" }));
  ok("adjust: an editor passes the permission check (platform grants point.adjust)", PREVIEW ? e && e.reason === "read_only" : e && e.kind !== "permission");
  as("owner");
}

// ── 5. the settings controllers against the fake platform ──
const ctl = settings.settingsControllers;
if (PREVIEW) {
  as("owner");
  reset();
  ok("preview: every controller says readOnly", ctl.shop(() => true).readOnly && ctl.payments(() => true).readOnly && ctl.hook(() => true).readOnly);
  const K = rnd(), I = rnd();
  for (const [name, fn] of [["saveTimezone", () => ctl.shop(() => true).saveTimezone("UTC", null)], ["saveBranding", () => ctl.shop(() => true).saveBranding({ logo_url: "", primary_color: "", accent_color: "" })],
    ["saveCancelPolicy", () => ctl.shop(() => true).saveCancelPolicy("off")],
    ["payments.save", () => ctl.payments(() => true).save({ merchantId: "2000132", hashKey: K, hashIv: I }, { hashKeySet: true, hashIvSet: true })], ["hook.setUrl", () => ctl.hook(() => true).setUrl("https://api.cloudflare.com/client/v4/x")],
    ["hook.rotate", () => ctl.hook(() => true).rotate()], ["hook.fire", () => ctl.hook(() => true).fire()], ["hook.remove", () => ctl.hook(() => true).remove()], ["hook.test", () => ctl.hook(() => true).test()], ["hook.setEnabled", () => ctl.hook(() => true).setEnabled(true)]]) {
    const e = await rejects(fn);
    ok(`preview: ${name} is refused with the read-only text and sends nothing`, e && e.reason === "read_only" && e.message === coreText("pv.readOnly") && calls.length === 0 && seenDialogs.length === 0);
  }
} else {
  const SECRET_KEY = rnd(), SECRET_IV = rnd(), HOOK_URL = `https://api.cloudflare.com/client/v4/workers/builds/deploy_hooks/${rnd(10)}`, SIGNING = rnd(20);
  const ALL_SECRETS = [SECRET_KEY, SECRET_IV, HOOK_URL, SIGNING];
  const settingsBody = (o = {}) => ({ body: { site_id: 7, timezone: null, effective_timezone: { name: "Asia/Taipei", source: "default" }, admin_branding: { logo_url: "", primary_color: "", accent_color: "" }, ...o } });
  const credBody = (o = {}) => ({ body: { site_id: 7, provider: "ecpay", configured: true, merchant_id: "2000132", hash_key_configured: true, hash_iv_configured: true, environment: "stage", checkout_host: "payment-stage.ecpay.com.tw", production_available: false, production_blockers: ["deployment_disabled", "bogus"], ...o } });
  const hookBody = (o = {}) => ({ body: { configured: true, enabled: true, host: "api.cloudflare.com", url_masked: "https://api.cloudflare.com/…ab12", last_status: "ok", last_http_status: 200, last_attempt_at: "2026-11-29T01:00:00Z", last_success_at: "2026-11-29T01:00:00Z", consecutive_failures: 0, disabled_reason: "", failed: false, pending: false, pending_count: 0, daily_count: 1, daily_cap: 20, ...o } });
  const noSecretIn = (label, ...texts) => ok(`${label}: no secret in the text`, texts.every((s) => !ALL_SECRETS.some((x) => String(s).includes(x))));

  // permissions: checked in the controller before anything else
  as("staff"); reset();
  let e = await rejects(() => ctl.payments(() => true).load());
  ok("payments.load: staff -> permission error, nothing requested", e && e.kind === "permission" && calls.length === 0);
  e = await rejects(() => ctl.hook(() => true).load());
  ok("hook.load: staff -> permission error, nothing requested", e && e.kind === "permission" && calls.length === 0);
  e = await rejects(() => ctl.shop(() => true).saveTimezone("UTC", null));
  ok("saveTimezone: staff -> permission error, nothing sent", e && e.kind === "permission" && calls.length === 0 && seenDialogs.length === 0);
  as("editor"); reset();
  const ed = ctl.shop(() => true);
  ok("editor: the shop controller is read-only for edits, has no cards", ed.canEdit === false && ed.cards.payments === false && ed.cards.hook === false);
  e = await rejects(() => ctl.payments(() => true).save({ merchantId: "1" }, {}));
  ok("payments.save: editor -> permission error", e && e.kind === "permission" && calls.length === 0);
  e = await rejects(() => ctl.hook(() => true).rotate());
  ok("hook.rotate: editor -> permission error, no dialog", e && e.kind === "permission" && calls.length === 0 && seenDialogs.length === 0);
  e = await rejects(() => ed.saveBranding({ logo_url: "", primary_color: "#112233", accent_color: "" }));
  ok("saveBranding: editor (no site.update) -> permission error", e && e.kind === "permission" && calls.length === 0);
  e = await rejects(() => ed.saveCancelPolicy("off"));
  ok("saveCancelPolicy: editor (no site.update) -> permission error, nothing sent", e && e.kind === "permission" && calls.length === 0);
  as("staff"); reset();
  e = await rejects(() => ctl.shop(() => true).saveCancelPolicy("off"));
  ok("saveCancelPolicy: staff -> permission error, nothing sent", e && e.kind === "permission" && calls.length === 0);
  as("owner");

  // shop settings: two saves, each sends only its own part
  reset(); on("GET", "/settings", settingsBody({ timezone: "Asia/Tokyo" })); on("PUT", "/settings", (c) => settingsBody({ timezone: c.body.timezone ?? "Asia/Tokyo" }));
  const so = ctl.shop(() => true);
  ok("shop: owner may edit and sees both cards", so.canEdit && so.cards.payments && so.cards.hook);
  let cur = await so.load();
  ok("shop.load: GET /settings, a plain frozen object", calls[0].url === "/admin/sites/7/settings" && cur.timezone === "Asia/Tokyo" && Object.isFrozen(cur));
  let r = await so.saveTimezone("UTC", cur.timezone);
  ok("saveTimezone: the fixed warning with from -> to, then ONE PUT with only {timezone}", seenDialogs[0].warning === FIXED_WARNINGS.changeTimezone && /Asia\/Tokyo → UTC/.test(seenDialogs[0].detail) && calls.filter((c) => c.method === "PUT").length === 1 && JSON.stringify(calls.at(-1).body) === '{"timezone":"UTC"}' && r.timezone === "UTC");
  reset(); on("PUT", "/settings", (c) => settingsBody({ timezone: null })); r = await so.saveTimezone("", "UTC");
  ok("saveTimezone: the platform default is sent as null (not the name)", JSON.stringify(calls.at(-1).body) === '{"timezone":null}');
  reset(); auto = "no"; r = await so.saveTimezone("UTC", null);
  ok("saveTimezone: declined -> null and nothing sent", r === null && calls.length === 0);
  reset(); e = await rejects(() => so.saveTimezone("+08:00", null));
  ok("saveTimezone: a fixed offset is refused locally (invalid_input), no dialog", e && e.reason === "invalid_input" && calls.length === 0 && seenDialogs.length === 0);
  reset(); on("PUT", "/settings", (c) => settingsBody({ admin_branding: c.body.admin_branding }));
  r = await so.saveBranding({ logo_url: "https://img.example.com/a.png", primary_color: "#ABCDEF", accent_color: "" });
  ok("saveBranding: ONE PUT with only {admin_branding} (colours lower-cased), no confirmation", JSON.stringify(calls.at(-1).body) === '{"admin_branding":{"logo_url":"https://img.example.com/a.png","primary_color":"#abcdef","accent_color":""}}' && seenDialogs.length === 0 && r.branding.primary_color === "#abcdef");
  reset(); e = await rejects(() => so.saveBranding({ logo_url: "", primary_color: "blue", accent_color: "" }));
  ok("saveBranding: a bad colour -> invalid_input on /primary_color, nothing sent", e && e.reason === "invalid_input" && e.fields["/primary_color"] && calls.length === 0);
  reset(); on("PUT", "/settings", { status: 422, body: { error: { code: "validation_failed", message: "PLATFORM RAW", details: [{ pointer: "/logo_url", message: "RAW2" }] } } });
  e = await rejects(() => so.saveBranding({ logo_url: "https://evil.example/l.png", primary_color: "", accent_color: "" }));
  ok("saveBranding: a 422 on the logo -> the fixed logo text, never the platform's", e && e.fields["/logo_url"] === coreText("st.err.logo") && !/RAW/.test(e.message + JSON.stringify(e.fields)));

  // customer order cancel policy: only {customer_cancel_policy} is sent; the stored cutoff survives; every refusal is fixed text
  {
    const policyBody = (o = {}) => settingsBody({ timezone: "Asia/Tokyo", admin_branding: { logo_url: "https://img.example.com/a.png", primary_color: "#112233", accent_color: "" }, customer_cancel_policy: { mode: "unpaid_only" }, ...o });
    reset(); on("GET", "/settings", policyBody()); on("PUT", "/settings", (c) => policyBody({ customer_cancel_policy: c.body.customer_cancel_policy }));
    cur = await so.load();
    ok("cancel policy: load exposes {mode, cutoffHours:null} (frozen), none when the platform sends no policy", cur.cancelPolicy.mode === "unpaid_only" && cur.cancelPolicy.cutoffHours === null && Object.isFrozen(cur.cancelPolicy) && so.cancelModes.join() === "off,unpaid_only,unpaid_and_unshipped");
    reset(); on("GET", "/settings", settingsBody()); cur = await so.load();
    ok("cancel policy: an older platform (no customer_cancel_policy) -> cancelPolicy is null", cur.cancelPolicy === null);
    reset(); on("GET", "/settings", policyBody()); on("PUT", "/settings", (c) => policyBody({ customer_cancel_policy: c.body.customer_cancel_policy }));
    r = await so.saveCancelPolicy("unpaid_and_unshipped");
    const put = calls.filter((c) => c.method === "PUT");
    ok("saveCancelPolicy: ONE PUT whose body is only {customer_cancel_policy:{mode}} (no timezone, no branding), no confirmation", put.length === 1 && put[0].raw === '{"customer_cancel_policy":{"mode":"unpaid_and_unshipped"}}' && seenDialogs.length === 0 && r.cancelPolicy.mode === "unpaid_and_unshipped");
    ok("saveCancelPolicy: the answer does not touch the other settings", r.timezone === "Asia/Tokyo" && r.branding.primary_color === "#112233");
    reset(); on("GET", "/settings", policyBody({ customer_cancel_policy: { mode: "unpaid_only", cutoff_hours_before_delivery: 48 } })); on("PUT", "/settings", (c) => policyBody({ customer_cancel_policy: c.body.customer_cancel_policy }));
    r = await so.saveCancelPolicy("off");
    ok("saveCancelPolicy: the stored cutoff is read again and carried over (not wiped)", calls.at(-1).raw === '{"customer_cancel_policy":{"mode":"off","cutoff_hours_before_delivery":48}}' && r.cancelPolicy.cutoffHours === 48);
    for (const bad of ["", "unpaid", "OFF", null, undefined, 1, {}, ["off"]]) {
      reset(); e = await rejects(() => so.saveCancelPolicy(bad));
      ok(`saveCancelPolicy: ${JSON.stringify(bad)} is refused locally (invalid_input), nothing sent`, e && e.reason === "invalid_input" && e.fields["/customer_cancel_policy/mode"] === coreText("st.v.cancel") && calls.length === 0);
    }
    reset(); on("GET", "/settings", policyBody()); on("PUT", "/settings", { status: 422, body: { error: { code: "validation_failed", message: "PLATFORM RAW", details: [{ pointer: "/customer_cancel_policy/mode", message: "RAW2" }] } } });
    e = await rejects(() => so.saveCancelPolicy("off"));
    ok("saveCancelPolicy: a 422 on the mode -> the fixed text on that field, never the platform's", e && e.fields["/customer_cancel_policy/mode"] === coreText("st.err.cancel") && !/RAW/.test(e.message + JSON.stringify(e.fields)));
    for (const [status, key] of [[0, "st.err.network"], [401, "st.err.auth"], [403, "st.err.forbidden"], [429, "st.err.rate"], [500, "st.err.server"]]) {
      reset(); on("GET", "/settings", policyBody()); on("PUT", "/settings", status === 0 ? new TypeError("Failed to fetch") : { status, body: { error: { code: "x_y", message: "PLATFORM RAW" } } });
      e = await rejects(() => so.saveCancelPolicy("off"));
      ok(`saveCancelPolicy: status ${status} -> ${key}`, e && e.message === coreText(key, { minutes: 1 }) && !e.message.includes("PLATFORM"));
    }
    reset(); on("GET", "/settings", { status: 500, body: { error: { code: "x_y", message: "PLATFORM RAW" } } });
    e = await rejects(() => so.saveCancelPolicy("off"));
    ok("saveCancelPolicy: if the re-read fails nothing is sent (no PUT)", e && e.message === coreText("st.err.server") && calls.every((c) => c.method === "GET"));
    ok("cancel policy texts exist for every mode", ["off", "unpaid_only", "unpaid_and_unshipped"].every((m) => coreText(`st.cancel.mode.${m}`).length > 2));
  }

  // the fixed answers for every status, on every screen: never the platform's text, never an input
  const answers = [[0, "st.err.network"], [401, "st.err.auth"], [403, "st.err.forbidden"], [422, "st.err.rejected"], [429, "st.err.rate"], [500, "st.err.server"], [503, "st.err.server"], [418, "st.err.generic"]];
  for (const [status, key] of answers) {
    reset(); on("PUT", "/settings", status === 0 ? new TypeError("Failed to fetch") : { status, body: { error: { code: "x_y", message: `PLATFORM ${SECRET_KEY}` } } });
    e = await rejects(() => so.saveBranding({ logo_url: "", primary_color: "", accent_color: "" }));
    const want = coreText(key, { minutes: 1 });
    ok(`failure map: status ${status} -> ${key}`, e && e.message === want && !e.message.includes("PLATFORM") && !e.message.includes(SECRET_KEY), e && e.message);
  }
  reset(); on("GET", "/settings", { status: 404, body: { error: { code: "not_found", message: "no" } } });
  e = await rejects(() => so.load());
  ok("shop.load: an older platform (404) -> the fixed 'not provided yet' text", e && e.message === coreText("st.unavailable"));

  // ECPay
  const pc = ctl.payments(() => true);
  reset(); on("GET", "/ecpay-credentials", credBody());
  const st = await pc.load();
  ok("payments.load: only booleans and the merchant id; blockers are filtered to the known codes; no hash anywhere", st.merchantId === "2000132" && st.hashKeySet === true && st.hashIvSet === true && st.environment === "stage" && JSON.stringify(st.blockers) === '["deployment_disabled"]' && !("hashKey" in st) && !("hash_key" in st));
  reset(); on("GET", "/ecpay-credentials", { body: { site_id: 7, provider: "ecpay", configured: true, merchant_id: "1", hash_key: SECRET_KEY, hash_iv: SECRET_IV, hash_key_configured: true, hash_iv_configured: true } });
  const leaky = await pc.load();
  noSecretIn("payments.load with a platform that wrongly returned the hashes", JSON.stringify(leaky));
  ok("payments.load: an older platform without the environment fields -> environment is empty (the screen hides the block)", leaky.environment === "" && leaky.blockers.length === 0);

  reset(); on("PUT", "/ecpay-credentials", (c) => credBody({ merchant_id: c.body.merchant_id }));
  r = await pc.save({ merchantId: " 3002607 ", hashKey: SECRET_KEY, hashIv: SECRET_IV, choosePayment: "" }, { hashKeySet: false, hashIvSet: false, choosePayment: "" });
  const put = calls.filter((c) => c.method === "PUT");
  ok("payments.save (first time): the fixed warning, one PUT, the secrets only in that body", seenDialogs[0].warning === FIXED_WARNINGS.saveEcpayCredentials && put.length === 1 && put[0].body.hash_key === SECRET_KEY && put[0].body.hash_iv === SECRET_IV && put[0].body.merchant_id === "3002607");
  noSecretIn("the confirmation dialog (title, detail, warning)", seenDialogs[0].text, seenDialogs[0].detail, seenDialogs[0].warning);
  ok("payments.save: the dialog says the hashes will not be shown", /將更新（不顯示）/.test(seenDialogs[0].detail));
  noSecretIn("the result of save", JSON.stringify(r));
  reset(); on("PUT", "/ecpay-credentials", (c) => credBody());
  await pc.save({ merchantId: "3002607", hashKey: "", hashIv: "" }, { hashKeySet: true, hashIvSet: true, choosePayment: "" });
  ok("payments.save (update, blank hashes): the PUT carries only merchant_id", JSON.stringify(calls.at(-1).body) === '{"merchant_id":"3002607"}' && /沿用現有值/.test(seenDialogs[0].detail));
  reset(); auto = "no"; r = await pc.save({ merchantId: "3002607", hashKey: SECRET_KEY, hashIv: SECRET_IV }, { hashKeySet: true, hashIvSet: true });
  ok("payments.save: declined -> null, nothing sent", r === null && calls.length === 0);
  reset(); e = await rejects(() => pc.save({ merchantId: "3002607", hashKey: SECRET_KEY, hashIv: "" }, { hashKeySet: false, hashIvSet: false }));
  ok("payments.save (first time): a missing HashIV is refused locally with the fixed text, nothing sent, no echo", e && e.reason === "invalid_input" && e.fields["/hash_iv"] === coreText("st.v.hash.required") && calls.length === 0 && seenDialogs.length === 0);
  noSecretIn("the local refusal", e.message, JSON.stringify(e.fields));
  for (const [status, body, pointer, want] of [
    [422, { error: { code: "validation_failed", message: `bad ${SECRET_KEY}`, details: [{ pointer: "/hash_key", message: SECRET_KEY }] } }, "/hash_key", "st.err.hash_key"],
    [422, { error: { code: "validation_failed", message: `bad ${SECRET_IV}`, details: [{ pointer: "/hash_iv", message: SECRET_IV }] } }, "/hash_iv", "st.err.hash_iv"],
    [422, { error: { code: "validation_failed", message: "x", details: [{ pointer: "/merchant_id", message: "stage", code: "stage_merchant_id" }] } }, "/merchant_id", "st.err.stage_merchant_id"],
    [422, { error: { code: "validation_failed", message: "x", details: [{ pointer: "/merchant_id", message: "bad" }] } }, "/merchant_id", "st.err.merchant_id"],
  ]) {
    reset(); on("PUT", "/ecpay-credentials", { status, body });
    e = await rejects(() => pc.save({ merchantId: "3002607", hashKey: SECRET_KEY, hashIv: SECRET_IV }, { hashKeySet: true, hashIvSet: true }));
    ok(`payments.save: platform 422 on ${pointer} -> ${want}`, e && e.kind === "invalid" && e.reason === "invalid" && e.fields[pointer] === coreText(want), JSON.stringify(e && e.fields));
    noSecretIn("a platform error that echoed a secret", e.message, JSON.stringify(e.fields), e.stack || "");
  }
  for (const [status, key] of answers) {
    reset(); on("PUT", "/ecpay-credentials", status === 0 ? new TypeError(`Failed to fetch ${SECRET_KEY}`) : { status, body: { error: { code: "x_y", message: `PLATFORM ${SECRET_KEY} ${SECRET_IV}` } } });
    e = await rejects(() => pc.save({ merchantId: "3002607", hashKey: SECRET_KEY, hashIv: SECRET_IV }, { hashKeySet: true, hashIvSet: true }));
    ok(`payments.save failure map: status ${status} -> ${key}`, e && e.message === coreText(key, { minutes: 1 }) && e.reason !== "invalid_input", e && e.message);
    noSecretIn(`payments.save status ${status}`, e.message, e.stack || "");
  }

  // keys that are replaced while customers are paying (409 production_payments_pending: nothing was stored)
  {
    const CRED = "/ecpay-credentials", shown = await (async () => { reset(); on("GET", CRED, credBody({ updated_at: "2026-12-01T00:00:00Z" })); return pc.load(); })();
    const typed = { merchantId: "2000132", hashKey: SECRET_KEY, hashIv: SECRET_IV, choosePayment: "" }, puts = () => calls.filter((c) => c.method === "PUT").map((c) => c.body);
    const busy = (details = { count: 2, confirm: "confirm_pending_payments" }) => (c) => (c.body.confirm_pending_payments === true ? credBody({ updated_at: "2026-12-02T00:00:00Z" }) : { status: 409, body: { error: { code: "production_payments_pending", message: `PLATFORM ${SECRET_KEY}`, details } } });
    const start = (now = {}, d) => { reset(); on("GET", CRED, credBody({ updated_at: "2026-12-01T00:00:00Z", ...now })); on("PUT", CRED, busy(d)); };
    start(); const done = await pc.save(typed, shown);
    ok("ECPay pending: a second question with its own fixed warning and the number, then the same keys once more with the confirmation", seenDialogs.length === 2 && seenDialogs[1].warning === FIXED_WARNINGS.replaceEcpayKeys && seenDialogs[1].detail.includes("2 筆付款正在進行") && seenDialogs[1].buttons.includes("仍要更換")
      && puts().length === 2 && !("confirm_pending_payments" in puts()[0]) && JSON.stringify(puts()[1]) === JSON.stringify({ ...puts()[0], confirm_pending_payments: true }) && done.updatedAt === "2026-12-02T00:00:00Z", JSON.stringify(seenDialogs.map((d) => d.detail)));
    ok("ECPay pending: the warning says what becomes of the payments", /認不出來/.test(FIXED_WARNINGS.replaceEcpayKeys) && /訂單卻一直顯示未付款/.test(FIXED_WARNINGS.replaceEcpayKeys));
    noSecretIn("the second question", seenDialogs[1].text, seenDialogs[1].detail);
    start(); auto = () => (seenDialogs.length === 1 ? "yes" : "no"); r = await pc.save(typed, shown);
    ok("ECPay pending: no: null, nothing more is sent", r === null && puts().length === 1 && calls.length === 1);
    start({}, {}); await pc.save(typed, shown); ok("ECPay pending: no number told: none is made up", seenDialogs[1].detail === "");
    for (const [name, now] of [["the ECPay id", { merchant_id: "9" }], ["the keys (only the time tells)", { updated_at: "2026-12-01T09:00:00Z" }], ["the environment", { environment: "production" }]]) {
      start(now); e = await rejects(() => pc.save(typed, shown)); ok(`ECPay pending: somebody else changed ${name}: not sent, reason changed`, e && e.reason === "changed" && e.message === coreText("st.err.changed") && puts().length === 1, e && e.message);
    }
    start(); on("GET", CRED, { status: 500, body: {} }); e = await rejects(() => pc.save(typed, shown)); ok("ECPay pending: the settings can not be read again: not sent", e && e.reason === "unread" && e.message === coreText("st.err.unread") && puts().length === 1);
    reset(); on("PUT", CRED, { status: 409, body: { error: { code: "conflict", message: "x" } } }); e = await rejects(() => pc.save(typed, shown)); ok("ECPay: another 409 is no question", seenDialogs.length === 1 && e && e.message === coreText("st.err.generic") && puts().length === 1);
    start(); on("PUT", CRED, (c) => credBody()); await pc.save(typed, shown); ok("ECPay: nobody is paying, or an older platform: one PUT without the new field", puts().length === 1 && !("confirm_pending_payments" in puts()[0]) && seenDialogs.length === 1);
    ok("ECPay pending: the confirmation has no copy key", CORE_CONFIRM_IDS.includes("replaceEcpayKeys") && WARNED_CONFIRM_IDS.includes("replaceEcpayKeys"));
    reset();
  }

  // publish hook
  const hc = ctl.hook(() => true);
  reset(); on("GET", "/publish-hook", hookBody());
  const hs = await hc.load();
  ok("hook.load: status fields only", hs.host === "api.cloudflare.com" && hs.urlMasked.includes("…ab12") && hs.enabled && !JSON.stringify(hs).includes("deploy_hooks"));
  reset(); on("PUT", "/publish-hook?dry_run=true", { body: { host: "api.cloudflare.com", url_masked: "x" } }); on("PUT", "/publish-hook", (c) => hookBody());
  r = await hc.setUrl(`  ${HOOK_URL}  `);
  ok("hook.setUrl: a dry run FIRST, then the confirmation with the host and the fixed warning, then ONE real PUT", calls[0].url.includes("dry_run=true") && calls.length === 2 && !calls[1].url.includes("dry_run") && calls[1].body.url === HOOK_URL && seenDialogs[0].warning === FIXED_WARNINGS.setPublishHook && /api\.cloudflare\.com/.test(seenDialogs[0].detail));
  noSecretIn("the hook confirmation", seenDialogs[0].text, seenDialogs[0].detail, seenDialogs[0].warning, JSON.stringify(r));
  reset(); auto = "no"; on("PUT", "/publish-hook?dry_run=true", { body: { host: "api.cloudflare.com" } });
  r = await hc.setUrl(HOOK_URL);
  ok("hook.setUrl: declined -> null; the dry run was the only request", r === null && calls.length === 1 && calls[0].url.includes("dry_run=true"));
  reset(); e = await rejects(() => hc.setUrl("http://a.example/x"));
  ok("hook.setUrl: a non-https URL is refused locally, nothing sent, no echo", e && e.reason === "invalid_input" && calls.length === 0 && !JSON.stringify(e.fields).includes("a.example"));
  reset(); on("PUT", "/publish-hook?dry_run=true", { status: 422, body: { error: { code: "validation_failed", message: `host not allowed: ${HOOK_URL}`, details: [{ pointer: "/url", message: HOOK_URL }] } } });
  e = await rejects(() => hc.setUrl(HOOK_URL));
  ok("hook.setUrl: a platform 422 on the dry run -> the fixed URL text, no real PUT, the URL is not in the message", e && e.fields["/url"] === coreText("st.err.hookUrl") && calls.length === 1);
  noSecretIn("hook.setUrl 422", e.message, JSON.stringify(e.fields), e.stack || "");
  reset(); on("POST", "/publish-hook/test", { body: { ok: true, result: "ok", http_status: 200 } });
  ok("hook.test: no confirmation, one POST", (await hc.test()).ok === true && posts().length === 1 && seenDialogs.length === 0);
  reset(); on("POST", "/publish-hook/test", { status: 429, body: { error: { code: "rate_limited", message: "x" } } });
  e = await rejects(() => hc.test());
  ok("hook.test: 429 -> 'at most 3 a minute'", e && e.message === coreText("st.err.hookRate"));
  reset(); on("POST", "/publish-hook/fire", { body: { ok: true, result: "ok", http_status: 200 } });
  r = await hc.fire();
  ok("hook.fire: the fixed warning first, then one POST", seenDialogs[0].warning === FIXED_WARNINGS.fireHook && r.ok && posts().length === 1);
  reset(); auto = "no"; on("POST", "/publish-hook/fire", { body: { ok: true } });
  ok("hook.fire: declined -> null, nothing sent", (await hc.fire()) === null && calls.length === 0);
  reset(); on("POST", "/publish-hook/fire", { status: 429, body: { error: { code: "hook_daily_cap_reached", message: "x" } } });
  e = await rejects(() => hc.fire());
  ok("hook.fire: the daily cap -> its own text", e && e.message === coreText("st.err.hookCap"));
  reset(); on("POST", "/publish-hook/fire", { status: 409, body: { error: { code: "conflict", message: "x" } } });
  e = await rejects(() => hc.fire());
  ok("hook.fire: 409 -> 'the hook is disabled'", e && e.message === coreText("st.err.hookDisabled"));
  reset(); on("DELETE", "/publish-hook", { status: 204 });
  ok("hook.remove: the fixed warning, then one DELETE", (await hc.remove()) === true && seenDialogs[0].warning === FIXED_WARNINGS.deletePublishHook && calls.filter((c) => c.method === "DELETE").length === 1);
  reset(); auto = "no"; on("DELETE", "/publish-hook", { status: 204 });
  ok("hook.remove: declined -> false, nothing sent", (await hc.remove()) === false && calls.length === 0);
  reset(); on("POST", "/publish-hook/signing-secret", { body: { signing_secret: SIGNING, note: "once" } });
  const secret = await hc.rotate();
  ok("hook.rotate: the fixed warning, one POST, the secret comes back once", secret === SIGNING && seenDialogs[0].warning === FIXED_WARNINGS.rotateHookSecret && posts().length === 1);
  noSecretIn("the rotate confirmation", seenDialogs[0].text, seenDialogs[0].detail, seenDialogs[0].warning);
  ok("hook.rotate: the POST carries a valid Idempotency-Key", /^[\x21-\x7e]{8,255}$/.test(posts()[0].idem), "");
  const rk = posts()[0].idem;
  reset(); on("POST", "/publish-hook/signing-secret", { body: { signing_secret: SIGNING } });
  await hc.rotate();
  ok("hook.rotate: after a success the next rotation gets a NEW key", posts()[0].idem && posts()[0].idem !== rk);
  reset(); on("POST", "/publish-hook/signing-secret", new TypeError("Failed to fetch"));
  await rejects(() => hc.rotate()); await rejects(() => hc.rotate());
  const lostKey = posts()[0].idem;
  ok("hook.rotate: after a lost answer the confirm-again REUSES the key", posts().length === 2 && lostKey && posts()[1].idem === lostKey);
  reset(); on("POST", "/publish-hook/signing-secret", { body: { signing_secret_issued: true, note: "already issued" } });
  e = await rejects(() => hc.rotate());
  ok("hook.rotate: a replay (no secret, signing_secret_issued) -> its own fixed text, no secret, same key", e && e.message === coreText("st.hook.secret.issued") && posts()[0].idem === lostKey);
  reset(); on("POST", "/publish-hook/signing-secret", { body: { signing_secret: SIGNING } });
  await hc.rotate();
  ok("hook.rotate: after a replay the key is dropped (a new rotation gets a new key)", posts()[0].idem && posts()[0].idem !== lostKey);
  reset(); on("POST", "/publish-hook/signing-secret", { status: 422, body: { error: { code: "idempotency_key_reused", message: "x" } } });
  e = await rejects(() => hc.rotate());
  ok("hook.rotate: 422 idempotency_key_reused -> the calm fixed rejection", e && e.message === coreText("st.err.rejected"));
  reset(); on("POST", "/publish-hook/signing-secret", { status: 408, body: { error: { code: "timeout", message: "x" } } });
  await rejects(() => hc.rotate()); await rejects(() => hc.rotate());
  ok("hook.rotate: a 408 is an unknown outcome, the key is KEPT (consistent with the adjustment)", posts().length === 2 && posts()[0].idem && posts()[0].idem === posts()[1].idem);
  reset(); auto = "no"; on("POST", "/publish-hook/signing-secret", { body: { signing_secret: SIGNING } });
  ok("hook.rotate: declined -> null, nothing sent", (await hc.rotate()) === null && calls.length === 0);
  reset(); on("POST", "/publish-hook/signing-secret", { body: { note: "no secret" } });
  e = await rejects(() => hc.rotate());
  ok("hook.rotate: a reply without a secret -> a fixed error, never undefined text", e && e.message === coreText("st.hook.secret.empty"));
  reset(); on("PUT", "/publish-hook", hookBody({ enabled: false }));
  ok("hook.setEnabled: one PUT with only {enabled}, no confirmation", (await hc.setEnabled(false)).enabled === false && JSON.stringify(calls.at(-1).body) === '{"enabled":false}' && seenDialogs.length === 0);

  // the logs: nothing the settings code did put a secret anywhere
  ok("no log line ever contained a secret", logs.every((l) => !ALL_SECRETS.some((x) => l.includes(x))), logs.filter((l) => ALL_SECRETS.some((x) => l.includes(x))).join("|").slice(0, 120));
  ok("no log line at all from the settings code", !logs.some((l) => /settings|ecpay|hook|hash/i.test(l)), logs.join("|").slice(0, 160));
}

// ── 6. the seal ──
{
  apiMod.sealApi();
  for (const [name, fn] of [["takeShopSettingsApi", lib.takeShopSettingsApi], ["takeEcpayApi", ecpay.takeEcpayApi], ["takeHookApi", hook.takeHookApi]]) {
    const e = await rejects(async () => fn());
    ok(`${name} throws after sealApi() (a design module cannot take the capability)`, e && /sealed/.test(e.message));
  }
  ok("the libs export no API call by name", ["get", "put", "saveTimezone", "saveBranding", "dryRun", "setUrl", "rotate", "fire", "remove"].every((n) => !(n in lib) && !(n in ecpay) && !(n in hook)));
}

process.stdout.write(`[${MODE}] test-settings: ${pass} passed, ${fail} failed
`);
process.exit(fail ? 1 : 0);
void t;
