#!/usr/bin/env node
// Offline tests of the AI edit UI core (v0.12.0, docs/DECISIONS.md D36): the confirm action ctx.actions.openEscalationConfirm, the submit controller of the core-owned page
// #/design/new (core/design-compose.js + lib/design-intake.js), the polling schedule (lib/design-poll.js) and ctx.data.watchDesignRequest. No network, no browser, no dependencies.
// Run: node scripts/test-design-ai-edit.mjs   (scripts/test-guard.mjs runs it too). It runs itself twice: as a normal page and as a PREVIEW host (AE_MODE=change).
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { signIn } from "./lib/test-signin.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MODE = process.env.AE_MODE || "";
const g = globalThis;
if (!MODE) {
  let bad = 0;
  for (const m of ["normal", "change"]) {
    const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url)], { env: { ...process.env, AE_MODE: m }, encoding: "utf8" });
    process.stdout.write(r.stdout); process.stderr.write(r.stderr);
    if (r.status !== 0) bad++;
  }
  process.exit(bad ? 1 : 0);
}
const PREVIEW = MODE === "normal" ? "" : MODE;

const store = new Map();
const listeners = [];
g.window = { ADMIN_CONFIG: PREVIEW ? { preview: { kind: PREVIEW, tag: "design-2026-11-01", expiresAt: "2999-01-01T00:00:00Z" } } : {}, scrollTo() {}, addEventListener() {}, open: () => null };
g.location = { hostname: "localhost", origin: "http://localhost:3001", hash: "", href: "http://localhost:3001/", reload() {} };
g.sessionStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
g.document = { createElement: () => ({ setAttribute() {}, style: { setProperty() {} } }), createComment: () => ({}), body: {}, head: {}, documentElement: {}, getElementById: () => null, visibilityState: "visible",
  addEventListener: (t, f) => listeners.push([t, f]), removeEventListener: (t, f) => { const i = listeners.findIndex((x) => x[0] === t && x[1] === f); if (i >= 0) listeners.splice(i, 1); } };
g.history = { replaceState() {} };
const imp = (p) => import(pathToFileURL(path.join(ROOT, p)).href);

let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => { if (cond) pass++; else { fail++; console.error(`  FAIL [${MODE}] ${name} ${extra}`); } };
const rejects = async (fn) => { try { await fn(); return null; } catch (e) { return e; } };

const calls = [];
let routes = [];
g.fetch = async (url, init = {}) => {
  const u = String(url), method = init.method || "GET";
  calls.push({ method, url: u, init, body: init.body ? JSON.parse(init.body) : undefined, headers: init.headers || {} });
  const r = routes.find((x) => method === x.method && u.includes(x.match));
  if (!r) return new Response(JSON.stringify({ error: { code: "not_found", message: "no stub" } }), { status: 404, headers: { "content-type": "application/json" } });
  const reply = typeof r.reply === "function" ? r.reply({ url: u, init, n: r.n = (r.n || 0) + 1 }) : r.reply;
  if (reply.throw) throw new TypeError("network down");
  if (reply.status === 304) return new Response(null, { status: 304, headers: reply.headers || {} });
  return new Response(reply.html ? "<html>502</html>" : JSON.stringify(reply.body ?? null), { status: reply.status || 200, headers: { "content-type": reply.html ? "text/html" : "application/json", ...(reply.headers || {}) } });
};
const on = (method, match, reply) => routes.unshift({ method, match, reply });
const reset = () => { calls.length = 0; routes = []; };
const posts = () => calls.filter((c) => c.method === "POST");

const logs = [];
for (const k of ["log", "warn", "error", "info", "debug"]) { const o = console[k]; console[k] = (...a) => { logs.push(a.map(String).join(" ")); if (k === "error") o(...a); }; }

const { takeApi, ApiError } = await imp("lib/api.js");
const net = takeApi();
const sessionCap = (await imp("lib/session.js")).takeSession();
const session = sessionCap.state;
const { setPermissions } = (await imp("lib/perm.js")).takePermissions();
const { loadDesign } = await imp("lib/design.js");
const { actions } = await imp("core/actions.js");
const { takeDesignActions } = await imp("core/design-actions.js");
const createDesignActions = takeDesignActions();
const { ActionError } = await imp("core/errors.js");
const { watchDesignRequest } = await imp("core/design-history.js");
const compose = await imp("core/design-compose.js");
const intake = await imp("lib/design-intake.js");
const poll = await imp("lib/design-poll.js");
const dh = await imp("lib/design-history.js");
const { coreText, CORE_TEXT } = await imp("lib/fixed-text.js");
await loadDesign();
await signIn(net, "secret-access-token-123");
session.shopID = 7; session.shopName = "Test Shop"; session.user = { id: 11, email: "owner@example.com" };

const RID = "11111111-2222-4333-8444-555555555555";
const SHA = "a".repeat(40);
const perms = { staff: ["order.view"], editor: ["design.view"], owner: ["design.view", "design.request", "design.approve", "design.revert"] };
const as = (who) => setPermissions(perms[who]);
const detail = (o = {}) => ({
  id: RID, site: "admin", kind: "change", status: "escalated", escalation_reason: "needs_confirmation", escalation_explanation: "我想把品牌色改成綠色。\n<b>x</b> <script>1</script>", base_sha: SHA, head_sha: SHA, candidate_sha: null,
  core_version: "0.4.2", design_floor_version: "0.3.0", rev: 5, created_at: "2026-11-27T09:00:00Z", updated_at: "2026-11-27T10:00:00Z", prompt_excerpt: "green", prompt_text: "make it green", proposed_by_name: "Owner", ...o,
});
const onGet = (o = {}, etag = '"5"') => on("GET", `/requests/${RID}`, { body: detail(o), headers: { ETag: etag } });

// ───────────────────────── openEscalationConfirm ─────────────────────────
function fakeDialog() {
  const seen = { model: null, handlers: null, count: 0 };
  const escalate = async (model, handlers) => { seen.model = model; seen.handlers = handlers; seen.count++; if (seen.script) await seen.script(model, handlers); };
  return { seen, escalate };
}
const toasts = [];
const mk = () => { const f = fakeDialog(); return { ...f, api: createDesignActions({ ask: async () => true, review: async () => {}, escalate: f.escalate, notify: (m) => toasts.push(m) }) }; };

ok("openEscalationConfirm is in the real actions table (so readOnlyGuarded wraps it) and takes only the id", typeof actions.openEscalationConfirm === "function" && mk().api.openEscalationConfirm.length === 1);

if (PREVIEW) {
  as("owner"); reset();
  const e = await rejects(() => actions.openEscalationConfirm(RID));
  ok("preview host: openEscalationConfirm throws read_only before any request", e instanceof ActionError && e.reason === "read_only" && calls.length === 0);
  reset(); onGet();
  const f = mk(); await f.api.openEscalationConfirm(RID);
  ok("preview host: even the core's own dialog offers no confirm", f.seen.model.canConfirm === false && /預覽/.test(f.seen.model.cannotReason));
  const r = await f.seen.handlers.confirm({ note: "x" });
  ok("preview host: the confirm handler refuses and sends nothing", r.kind === "error" && posts().length === 0);
  reset(); as("owner");
  const c = compose.controller(() => true, {});
  const e2 = await rejects(() => c.submit("把按鈕改大"));
  ok("preview host: the submit controller refuses (read_only) and sends nothing", e2 instanceof ActionError && e2.reason === "read_only" && calls.length === 0);
  process.stdout.write(`test-design-ai-edit [${MODE}]: ${pass} passed, ${fail} failed\n`);
  process.exit(fail ? 1 : 0);
}

{ // permission matrix and shape checks, all before any request
  const f = mk();
  for (const who of ["staff", "editor"]) {
    as(who); reset();
    const e = await rejects(() => f.api.openEscalationConfirm(RID));
    ok(`${who}: refused with a permission ActionError (design.approve), no request`, e instanceof ActionError && e.kind === "permission" && calls.length === 0);
  }
  as("owner");
  for (const bad of ["", "abc", "../x", `${RID}/confirm`, 5, null, undefined, {}, [RID]]) {
    reset(); const e = await rejects(() => f.api.openEscalationConfirm(bad));
    ok(`bad id ${JSON.stringify(bad)} refused before any request`, e instanceof ActionError && calls.length === 0);
  }
}

as("owner");
{ // only escalated + needs_confirmation can be confirmed; nothing is drawn otherwise
  for (const o of [{ status: "drafting", escalation_reason: null }, { status: "awaiting_approval", escalation_reason: null }, { status: "escalated", escalation_reason: "locked_change" }, { status: "escalated", escalation_reason: null }, { status: "failed", escalation_reason: null }, { status: "published", escalation_reason: null }]) {
    reset(); onGet(o); const f = mk();
    const e = await rejects(() => f.api.openEscalationConfirm(RID));
    ok(`${o.status}/${o.escalation_reason}: refused (invalid_state), no dialog, one read and no write`, e instanceof ActionError && e.reason === "invalid_state" && f.seen.count === 0 && posts().length === 0);
  }
}
{ // the happy path: the dialog gets the AI text as DATA, the handler sends ONE POST with the note, nothing from the design layer
  reset(); onGet(); on("POST", `/requests/${RID}/confirm`, { body: detail({ status: "drafting", escalation_reason: null, escalation_explanation: null, rev: 6 }), headers: { ETag: '"6"' } });
  const f = mk();
  f.seen.script = async (m, h) => {
    ok("the model carries the explanation (cleaned text), canConfirm, and nothing else the design could use", m.explanation.includes("我想把品牌色改成綠色。") && m.canConfirm === true && Object.keys(m).sort().join() === "canConfirm,cannotReason,explanation");
    const r = await h.confirm({ note: "請用深綠色", etag: '"9"', head_sha: "b".repeat(40), url: "https://evil.example" });
    ok("confirm: done with the core's own sentence", r.kind === "done" && r.message === coreText("ec.done"), JSON.stringify(r));
  };
  const out = await f.api.openEscalationConfirm(RID, { note: "from the design", head_sha: "x" }, "extra");
  const p = posts();
  ok("exactly ONE POST, to the confirm route of the bound shop, body is only the person's note", p.length === 1 && p[0].url.endsWith(`/admin/sites/7/design/requests/${RID}/confirm`) && JSON.stringify(p[0].body) === JSON.stringify({ note: "請用深綠色" }), JSON.stringify(p.map((c) => [c.url, c.body])));
  ok("nothing from the design layer's arguments was sent (no note, sha, ETag or URL of the caller)", !calls.some((c) => /from the design|evil|bbbb|"9"/.test(JSON.stringify(c.body || "") + JSON.stringify(c.headers))));
  ok("outcome confirmed with a plain request object, and a toast", out.outcome === "confirmed" && out.request.status === "drafting" && out.request.escalationExplanation === null && toasts.includes(coreText("ec.done")) && !/etag/i.test(JSON.stringify(out)));
}
{ // a close without confirming sends nothing and says closed
  reset(); onGet(); const f = mk();
  const out = await f.api.openEscalationConfirm(RID);
  ok("closing the dialog without confirming: outcome closed, no write", out.outcome === "closed" && posts().length === 0);
}
{ // empty note -> {} body; a long note is refused before any request; a double press sends one POST
  reset(); onGet(); on("POST", "/confirm", { body: detail({ status: "drafting", escalation_reason: null }) });
  const f = mk();
  f.seen.script = async (m, h) => {
    const long = await h.confirm({ note: "x".repeat(501) });
    ok("a note over 500 characters is refused by the core, nothing sent", long.kind === "error" && posts().length === 0);
    const both = await Promise.all([h.confirm({ note: "" }), h.confirm({ note: "" })]);
    ok("a double press sends ONE POST (one write at a time); the second answer is busy", posts().length === 1 && both.filter((r) => r.kind === "done").length === 1 && both.filter((r) => r.kind === "error").length === 1);
    ok("an empty note sends {} (the platform writes its own fixed note)", JSON.stringify(posts()[0].body) === "{}");
  };
  await f.api.openEscalationConfirm(RID);
}
{ // platform answers: site_busy, invalid_state, 429, 403, 500, network: calm core wording, never the raw message
  const cases = [
    [409, "site_busy", "error", /已有另一筆進行中的改版/],
    [409, "invalid_state", "reload", /重新載入/],
    [429, "rate_limited", "error", /分鐘/],
    [403, "forbidden", "error", /權限|沒有/],
    [500, "boom", "error", /.+/],
  ];
  for (const [status, code, kind, re] of cases) {
    reset(); onGet(); on("POST", "/confirm", { status, body: { error: { code, message: "RAW english text" } }, headers: status === 429 ? { "Retry-After": "120" } : {} });
    const f = mk();
    let res;
    f.seen.script = async (m, h) => { res = await h.confirm({ note: "" }); };
    await f.api.openEscalationConfirm(RID);
    ok(`${status} ${code}: ${kind} with calm wording and no raw text`, res && res.kind === kind && re.test(res.message) && !/RAW|english/.test(res.message), JSON.stringify(res));
    ok(`${status} ${code}: not retried (one POST)`, posts().length === 1);
  }
  reset(); onGet(); on("POST", "/confirm", { throw: true });
  const f = mk(); let res;
  f.seen.script = async (m, h) => { res = await h.confirm({}); };
  await f.api.openEscalationConfirm(RID);
  ok("network failure: error, no raw text, one attempt", res.kind === "error" && !/network down/.test(res.message) && posts().length === 1);
}
{ // one core dialog at a time
  reset(); onGet(); const f = mk(); let inner;
  f.seen.script = async () => { inner = await Promise.all([f.api.openEscalationConfirm(RID), f.api.openEscalationConfirm(RID)]); };
  await f.api.openEscalationConfirm(RID);
  ok("calls while the dialog is open answer busy at once (no second dialog, no request)", inner.every((r) => r.outcome === "closed" && r.busy === true) && f.seen.count === 1);
}

// ───────────────────────── the submit controller ─────────────────────────
const created = { request_id: RID, status: "drafting", prompt_flags: ["email", "phone", "bogus"], queued: true };
const stateBody = (enabled = true) => ({ sites: [], pending_approval_count: 0, design_enabled: enabled });
const intakeOn = (reply) => on("POST", "/v1/sites/7/design-requests", reply);
const asOwner = () => { as("owner"); reset(); };

ok("validateText: trims, drops control and bidi characters, keeps line breaks, counts code points", (() => {
  const v = intake.validateText("  把按鈕改大\r\n第二行‮\u0007  ");
  return v.ok && v.value === "把按鈕改大\n第二行" && v.length === 9;
})());
ok("validateText: empty, blank, only invisible characters -> required; 4001 -> too_long; a non-string -> type", intake.validateText("").code === "required" && intake.validateText(" \n\t ").code === "required" && intake.validateText("​‮").code === "required"
  && intake.validateText("字".repeat(4001)).code === "too_long" && intake.validateText("字".repeat(4000)).ok && intake.validateText("😀".repeat(4000)).ok && intake.validateText(null).code === "type" && intake.validateText({}).code === "type");
ok("normalizeCreated keeps only the contract's fields and known flags; a bad id is refused", (() => {
  const n = intake.normalizeCreated(created);
  return n && n.requestId === RID && n.flags.join() === "email,phone" && n.queued === true && intake.normalizeCreated({ ...created, request_id: "../x" }) === null && intake.normalizeCreated(null) === null;
})());

{ // permission matrix: the page needs design.request AND design.approve; nothing is sent otherwise
  for (const who of ["staff", "editor"]) {
    as(who); reset();
    const c = compose.controller(() => true, {});
    const e = await rejects(() => c.submit("把按鈕改大"));
    ok(`${who}: canSubmit() is false and submit refuses (owner only), no request`, c.canSubmit() === false && e instanceof ActionError && e.reason === "requester_not_permitted" && calls.length === 0);
  }
  as("owner");
  ok("owner: canSubmit() is true", compose.controller(() => true, {}).canSubmit() === true);
  setPermissions(["design.view", "design.request"]); reset();
  const c = compose.controller(() => true, {});
  const e = await rejects(() => c.submit("把按鈕改大"));
  ok("design.request without design.approve is refused too (the intake needs both)", c.canSubmit() === false && e instanceof ActionError && calls.length === 0);
}
{ // the happy path
  asOwner(); intakeOn({ status: 201, body: created });
  const c = compose.controller(() => true, {});
  const r = await c.submit("  把訂單頁的按鈕改大一點  ");
  const p = posts();
  ok("submit: ONE POST to the intake of the bound shop, body exactly {site: admin, text}, the bearer token, an Idempotency-Key of 8-255 visible ASCII", p.length === 1 && p[0].url === "http://localhost:8787/v1/sites/7/design-requests"
    && JSON.stringify(p[0].body) === JSON.stringify({ site: "admin", text: "把訂單頁的按鈕改大一點" }) && p[0].headers.Authorization === "Bearer secret-access-token-123" && /^[\x21-\x7e]{8,255}$/.test(p[0].headers["Idempotency-Key"]), JSON.stringify(p[0].headers));
  ok("submit: resolves to {requestId, flags} only", r.requestId === RID && r.flags.join() === "email,phone" && Object.keys(r).sort().join() === "flags,requestId");
  ok("no cookie, no credentials mode, no shop id or token in the body", !p[0].init.credentials && !JSON.stringify(p[0].body).includes("secret"));
}
{ // validation before any request
  asOwner(); intakeOn({ status: 201, body: created });
  const c = compose.controller(() => true, {});
  for (const [raw, code] of [["", "required"], ["   ", "required"], ["字".repeat(4001), "too_long"], [42, "type"]]) {
    reset(); intakeOn({ status: 201, body: created });
    const e = await rejects(() => c.submit(raw));
    ok(`validation ${code}: refused with its own sentence, nothing sent`, e instanceof ActionError && e.reason === "invalid_input" && calls.length === 0 && e.message.length > 3);
  }
  ok("the controller's own validate() gives the same sentences", c.validate("").message === coreText("dc.v.required") && c.validate("字".repeat(4001)).message.includes("4001") && c.validate("好").ok);
}
{ // every error code of the intake has a plain zh-TW sentence, never the service's text
  const E = [
    [400, "invalid_json", "dc.err.format"], [400, "invalid_idempotency_key", "dc.err.format"], [401, "unauthenticated", "dc.err.auth"], [403, "requester_not_permitted", "dc.err.owner"], [403, "ai_edit_not_enabled", "dc.err.notEnabled"],
    [409, "request_in_progress", "dc.err.inProgress"], [413, "body_too_large", "dc.err.tooLarge"], [415, "unsupported_media_type", "dc.err.format"], [422, "invalid_site", "dc.err.format"], [422, "text_too_long", "dc.err.tooLarge"],
    [422, "text_required", "dc.v.required"], [422, "idempotency_key_reused", "dc.err.reused"], [422, "validation_failed", "dc.err.rejected"], [429, "daily_cap_reached", "dc.err.daily"], [502, "platform_unavailable", "dc.err.platform"],
    [503, "ai_edit_disabled", "dc.err.disabled"], [503, "queue_full", "dc.err.queue"], [503, "base_unavailable", "dc.err.base"], [404, "not_found", "dc.err.unavailable", "unavailable"], [405, "method_not_allowed", "dc.err.unavailable", "unavailable"], [500, "internal", "dc.err.generic", "error"],
    [418, "teapot", "dc.err.generic", "error"],
  ];
  for (const [status, code, key, why] of E) {
    asOwner(); intakeOn({ status, body: { error: { code, message: "RAW english message" } } });
    const c = compose.controller(() => true, {});
    const e = await rejects(() => c.submit("把按鈕改大"));
    const want = status === 401 ? null : coreText(key);
    ok(`${status} ${code}: ActionError with the fixed sentence (${key}) and reason ${code}, no raw text`, e instanceof ActionError && e.reason === (why || code) && !/RAW|english/.test(e.message) && (want === null || e.message === want), e && e.message);
  }
  for (const [code, retry, expect] of [["rate_limited", 90, "2 分鐘"], ["rate_limited", 30, "30 秒"], ["platform_busy", 20, "20 秒"], ["rate_limited", 0, "1 分鐘"]]) {
    asOwner(); intakeOn({ status: code === "rate_limited" ? 429 : 503, body: { error: { code, message: "RAW" } }, headers: retry ? { "Retry-After": String(retry) } : {} });
    const e = await rejects(() => compose.controller(() => true, {}).submit("把按鈕改大"));
    ok(`${code} Retry-After ${retry}: the wait is said in the person's units (${expect})`, e instanceof ActionError && e.message.includes(expect) && e.retryAfter === retry, e && e.message);
  }
  asOwner(); intakeOn({ status: 502, html: true });
  const e1 = await rejects(() => compose.controller(() => true, {}).submit("把按鈕改大"));
  ok("an HTML error page from the proxy (no JSON code): 'service unavailable', nothing of the page shown", e1 instanceof ActionError && e1.message === coreText("dc.err.unavailable") && !/html|502/.test(e1.message));
  asOwner(); intakeOn({ throw: true });
  const e2 = await rejects(() => compose.controller(() => true, {}).submit("把按鈕改大"));
  ok("a network failure: the 'text is still there' sentence, reason network", e2 instanceof ActionError && e2.reason === "network" && e2.message === coreText("dc.err.network"));
  asOwner(); intakeOn({ status: 201, body: { request_id: "../x", status: "drafting" } });
  const e3 = await rejects(() => compose.controller(() => true, {}).submit("把按鈕改大"));
  ok("a 201 that is not the contract's (bad id): treated as an unknown outcome, never navigated to", e3 instanceof ActionError && e3.reason === "network");
}
{ // Idempotency-Key: kept after an unknown outcome, new after a definite refusal or success
  const key = () => posts().map((c) => c.headers["Idempotency-Key"]);
  const T1 = "把首頁數字放大 (key test)";
  asOwner(); intakeOn({ throw: true });
  const c = compose.controller(() => true, {});
  await rejects(() => c.submit(T1)); await rejects(() => c.submit(T1));
  ok("network failure twice: the SAME key both times", key().length === 2 && key()[0] === key()[1]);
  reset(); intakeOn({ status: 500, body: { error: { code: "internal", message: "x" } } });
  await rejects(() => c.submit(T1));
  ok("... and a 500 after them still uses that key (the first outcome is unknown)", key().length === 1 && key()[0] !== undefined);
  const kept = key()[0];
  reset(); intakeOn({ status: 201, body: created });
  await c.submit(T1);
  ok("the retry that succeeds sends the kept key (the intake can replay with 200)", key()[0] === kept);
  reset(); intakeOn({ status: 201, body: created });
  await c.submit(T1);
  ok("after a success the key is forgotten: the next send is a NEW key", key()[0] !== kept);
  reset(); intakeOn({ status: 403, body: { error: { code: "requester_not_permitted", message: "x" } } });
  await rejects(() => c.submit(T1)); await rejects(() => c.submit(T1));
  ok("a definite refusal (403) forgets the key: the next press is a new decision", key().length === 2 && key()[0] !== key()[1]);
  reset(); intakeOn({ status: 201, body: created });
  await c.submit("another text"); await c.submit(T1);
  ok("different texts never share a key", key()[0] !== key()[1]);
}
{ // the draft survives a page change, for this shop only, until a request was created
  asOwner(); intakeOn({ status: 403, body: { error: { code: "requester_not_permitted", message: "x" } } });
  const c = compose.controller(() => true, {});
  c.setDraft("一半的內容");
  ok("the draft is kept in memory for this shop", compose.controller(() => true, {}).draft() === "一半的內容");
  await rejects(() => c.submit("一半的內容"));
  ok("a failed send keeps the draft", compose.controller(() => true, {}).draft() === "一半的內容");
  session.shopID = 8;
  ok("another shop does not see it", compose.controller(() => true, {}).draft() === "");
  session.shopID = 7;
  reset(); intakeOn({ status: 201, body: created });
  await c.submit("一半的內容");
  ok("a created request clears the draft", compose.controller(() => true, {}).draft() === "");
  // keyed by person, and cleared with the session (another owner of the same shop must not see it)
  const c2 = compose.controller(() => true, {});
  c2.setDraft("店主 A 寫了一半");
  session.user = { id: 12, email: "other@example.com" };
  ok("another person in the SAME shop does not see the draft", compose.controller(() => true, {}).draft() === "");
  session.user = { id: 11, email: "owner@example.com" };
  ok("... the first person still does", compose.controller(() => true, {}).draft() === "店主 A 寫了一半");
  sessionCap.clearSession();
  session.shopID = 7; session.user = { id: 11, email: "owner@example.com" }; as("owner");
  ok("sign-out / session loss clears it: even the same person and shop (restored) start empty", compose.controller(() => true, {}).draft() === "");
  c2.setDraft("again");
  const keysBefore = (() => { reset(); intakeOn({ throw: true }); return null; })();
  void keysBefore;
  sessionCap.clearSession(); session.shopID = 7; session.user = { id: 11, email: "owner@example.com" }; as("owner");
  ok("the kept Idempotency-Keys go with the session too", await (async () => {
    reset(); intakeOn({ throw: true });
    const cc = compose.controller(() => true, {});
    await rejects(() => cc.submit("same text twice")); const k1 = posts()[0].headers["Idempotency-Key"];
    sessionCap.clearSession(); session.shopID = 7; session.user = { id: 11, email: "owner@example.com" }; as("owner");
    reset(); intakeOn({ throw: true });
    await rejects(() => compose.controller(() => true, {}).submit("same text twice"));
    return posts()[0].headers["Idempotency-Key"] !== k1;
  })());
  ok("the draft is not stored anywhere (no sessionStorage / localStorage write)", ![...store.keys()].some((k) => /draft|compose|design/i.test(k)));
}
{ // load(): state, the running request, and "start from this request"
  asOwner();
  on("GET", "/design/state", { body: stateBody(true) });
  on("GET", "/design/requests?", { body: { requests: [{ id: RID, site: "admin", status: "awaiting_approval" }, { id: "99999999-2222-4333-8444-555555555555", site: "admin", status: "published" }], page: 1, page_size: 20, total: 2 } });
  const s = await compose.controller(() => true, {}).load();
  ok("load: enabled, and the running (awaiting_approval) admin request is found", s.enabled === true && s.active && s.active.id === RID);
  ok("load: asks the platform for the admin site only", calls.some((c) => c.url.includes("/design/requests?") && c.url.includes("site=admin")));
  reset(); on("GET", "/design/state", { body: stateBody(false) }); on("GET", "/design/requests?", { body: { requests: [], page: 1, page_size: 20, total: 0 } });
  const s2 = await compose.controller(() => true, {}).load();
  ok("load: AI edit off for the shop -> enabled false", s2.enabled === false && s2.active === null);
  for (const st of ["escalated", "rejected", "cancelled", "failed", "published", "reverted"]) {
    reset(); on("GET", "/design/state", { body: stateBody(true) }); on("GET", "/design/requests?", { body: { requests: [{ id: RID, site: "admin", status: st }], page: 1, page_size: 20, total: 1 } });
    ok(`load: a ${st} request is history, it does not block the form`, (await compose.controller(() => true, {}).load()).active === null);
  }
  reset(); on("GET", "/design/state", { body: stateBody(true) }); on("GET", "/design/requests?", { status: 500, body: { error: { code: "boom" } } });
  ok("load: a failing list is not fatal (the intake says 409 if there is one)", (await compose.controller(() => true, {}).load()).enabled === true);
  reset(); on("GET", "/design/state", { status: 500, body: { error: { code: "boom", message: "RAW" } } });
  const e = await rejects(() => compose.controller(() => true, {}).load());
  ok("load: a failing state read is an error with calm wording", e instanceof ActionError && !/RAW/.test(e.message));
  reset(); on("GET", "/design/state", { body: stateBody(true) }); on("GET", "/design/requests?", { body: { requests: [], page: 1, page_size: 20, total: 0 } }); onGet({ status: "rejected", escalation_reason: null, prompt_text: "x".repeat(5000) });
  const s3 = await compose.controller(() => true, { from: RID }).load();
  ok("load with ?from=<id>: the old text (cut to 4000) starts the box", typeof s3.from === "string" && s3.from.length === 4000);
  reset(); on("GET", "/design/state", { body: stateBody(true) }); on("GET", "/design/requests?", { body: { requests: [], page: 1, page_size: 20, total: 0 } });
  const s4 = await compose.controller(() => true, { from: "../etc" }).load();
  ok("load with a bad ?from: ignored, nothing requested for it", s4.from === null && !calls.some((c) => c.url.includes("etc")));
}

// ───────────────────────── polling ─────────────────────────
{
  ok("delayFor: 10 s drafting and previewing, 30 s awaiting_approval and approved, never for the rest, doubling with failures up to 2 minutes", poll.delayFor("drafting") === 10000 && poll.delayFor("previewing") === 10000 && poll.delayFor("awaiting_approval") === 30000
    && poll.delayFor("approved") === 30000 && ["published", "rejected", "failed", "cancelled", "reverted", "escalated", "x", undefined].every((s) => poll.delayFor(s) === 0) && poll.delayFor("drafting", 1) === 20000 && poll.delayFor("drafting", 3) === 80000 && poll.delayFor("drafting", 9) === 120000);
  const clock = () => {
    let t = 0, id = 0, vis = null, hidden = false; const timers = new Map();
    const env = { now: () => t, setTimer: (fn, ms) => { timers.set(++id, { fn, at: t + ms }); return id; }, clearTimer: (i) => timers.delete(i), hidden: () => hidden, onVisible: (fn) => { vis = fn; return () => { vis = null; }; } };
    const advance = async (ms) => {
      const end = t + ms;
      for (;;) {
        const next = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0];
        if (!next || next[1].at > end) break;
        timers.delete(next[0]); t = next[1].at; await next[1].fn(); await Promise.resolve(); await Promise.resolve();
      }
      t = end;
    };
    return { env, advance, setHidden: (h) => { hidden = h; }, show: () => vis && vis(), count: () => timers.size, hasVisible: () => vis !== null };
  };
  { // unchanged requests cost a check each interval and call nothing; a change calls onChange and follows the new status
    const k = clock(); let checks = 0; const seen = [];
    const stop = poll.startWatch({ status: "drafting", env: k.env, onChange: (r) => seen.push(r.status), check: async () => { checks++; return checks === 3 ? { changed: true, request: { status: "awaiting_approval" } } : { changed: false }; } });
    await k.advance(9999); ok("nothing before 10 s", checks === 0);
    await k.advance(1); ok("first check at 10 s", checks === 1);
    await k.advance(20000); ok("then every 10 s while drafting (3 checks at 30 s)", checks === 3 && seen.join() === "awaiting_approval");
    await k.advance(29000); ok("after the change the rhythm is 30 s (no check yet at 59 s)", checks === 3);
    await k.advance(1000); ok("... the next check comes at 60 s", checks === 4);
    stop(); stop(); await k.advance(120000);
    ok("stop() is idempotent and ends everything (no timer, no listener, no more checks)", checks === 4 && k.count() === 0 && !k.hasVisible());
  }
  { // a terminal status ends the watch by itself; a status that is not polled never starts one
    const k = clock(); let checks = 0; const seen = [];
    poll.startWatch({ status: "previewing", env: k.env, onChange: (r) => seen.push(r.status), check: async () => { checks++; return { changed: true, request: { status: "published" } }; } });
    await k.advance(10000); await k.advance(600000);
    ok("published: onChange once, then no more checks, no timer left", checks === 1 && seen.join() === "published" && k.count() === 0 && !k.hasVisible());
    const k2 = clock(); let c2 = 0;
    poll.startWatch({ status: "escalated", env: k2.env, onChange() {}, check: async () => { c2++; return { changed: false }; } });
    await k2.advance(600000);
    ok("an escalated request is not polled at all", c2 === 0 && k2.count() === 0);
  }
  { // a hidden tab sleeps and wakes with one check, not a burst
    const k = clock(); let checks = 0;
    poll.startWatch({ status: "drafting", env: k.env, onChange() {}, check: async () => { checks++; return { changed: false }; } });
    await k.advance(10000); ok("visible: checks", checks === 1);
    k.setHidden(true); await k.advance(60000);
    ok("hidden: the schedule makes no check (and no timer is left running)", checks === 1 && k.count() === 0);
    k.setHidden(false); k.show(); await k.advance(2100);
    ok("shown again: ONE check soon after (at least the minimum gap), and the rhythm resumes", checks === 2 && k.count() === 1);
    await k.advance(10000); ok("... then every 10 s", checks === 3);
  }
  { // failures back off and give up
    const k = clock(); let checks = 0;
    poll.startWatch({ status: "drafting", env: k.env, onChange() {}, check: async () => { checks++; throw Object.assign(new Error("x"), { status: 503 }); } });
    await k.advance(10000); await k.advance(20000); await k.advance(40000);
    ok("failures double the wait: checks at 10 s, 30 s, 70 s", checks === 3);
    await k.advance(24 * 3600 * 1000);
    ok("it gives up after 8 failures in a row", checks === poll.MAX_FAILS && k.count() === 0);
    for (const status of [401, 403, 404]) {
      const k2 = clock(); let c2 = 0;
      poll.startWatch({ status: "drafting", env: k2.env, onChange() {}, check: async () => { c2++; throw Object.assign(new Error("x"), { status }); } });
      await k2.advance(10 * 60000);
      ok(`a ${status} ends the watch at once`, c2 === 1 && k2.count() === 0);
    }
    const k3 = clock(); let c3 = 0, alive = true;
    poll.startWatch({ status: "drafting", env: k3.env, alive: () => alive, onChange() {}, check: async () => { c3++; return { changed: false }; } });
    await k3.advance(10000); alive = false; await k3.advance(60000);
    ok("alive() false (the screen was left) ends it", c3 === 1 && k3.count() === 0);
    const k4 = clock(); let c4 = 0;
    poll.startWatch({ status: "drafting", env: k4.env, onChange() {}, check: async () => { c4++; return { changed: false }; } });
    await k4.advance(poll.MAX_WATCH_MS + 60000);
    ok("it stops after one hour", c4 > 300 && c4 <= 361 && k4.count() === 0, String(c4));
    const k5 = clock(); let c5 = 0;
    poll.startWatch({ status: "drafting", env: k5.env, onChange() { throw new Error("screen bug"); }, check: async () => { c5++; return { changed: true, request: { status: "drafting" } }; } });
    await k5.advance(35000);
    ok("a throwing onChange does not stop the schedule", c5 === 3);
  }
  { // the real ctx.data.watchDesignRequest
    as("staff"); reset();
    ok("watchDesignRequest: needs design.view (refused before any request)", await rejects(async () => watchDesignRequest(RID, { onChange() {} })) instanceof ActionError && calls.length === 0);
    as("owner");
    ok("watchDesignRequest: a bad id, or no onChange, is refused", (await rejects(async () => watchDesignRequest("../x", { onChange() {} }))) instanceof ActionError && (await rejects(async () => watchDesignRequest(RID, {}))) instanceof ActionError && (await rejects(async () => watchDesignRequest(RID))) instanceof ActionError);
    reset(); onGet({ status: "drafting", escalation_reason: null });
    on("GET", `/requests/${RID}/events`, { body: { events: [] } });
    await dh.fetchRequest(7, RID); // a first read: the ETag and the status are remembered inside the core
    ok("the core remembers the status of the last read (where polling starts) and exposes no ETag", dh.knownStatus(7, RID) === "drafting");
    const timers = []; const origSet = g.setTimeout, origClear = g.clearTimeout;
    g.setTimeout = (fn, ms) => { timers.push({ fn, ms }); return timers.length; }; g.clearTimeout = () => {};
    let stop;
    try { stop = watchDesignRequest(RID, { onChange() {}, alive: () => true }); } finally { g.setTimeout = origSet; g.clearTimeout = origClear; }
    ok("it returns a stop function, schedules the first check 10 s away (drafting) and listens for visibility", typeof stop === "function" && timers.length === 1 && timers[0].ms === 10000 && listeners.some((l) => l[0] === "visibilitychange"));
    reset(); on("GET", `/requests/${RID}`, { status: 304, headers: { ETag: '"5"' } });
    await timers[0].fn();
    const get = calls.find((c) => c.method === "GET" && c.url.endsWith(`/requests/${RID}`));
    ok("the check is a conditional GET (If-None-Match = the remembered ETag), a 304 costs no second request and calls nobody", get && get.headers["If-None-Match"] === '"5"' && calls.length === 1);
    // polling never moves the review basis: a newer version seen by a poll while the review dialog is open must not change what the review pinned
    const before = dh.reviewBasis(7, RID);
    reset(); on("GET", `/requests/${RID}`, { body: detail({ status: "awaiting_approval", escalation_reason: null, rev: 9, head_sha: "b".repeat(40), candidate_sha: "b".repeat(40) }), headers: { ETag: '"9"' } });
    on("GET", `/requests/${RID}/events`, { body: { events: [] } });
    const got = await dh.fetchRequestIfChanged(7, RID);
    ok("a poll that sees a NEWER version returns it but leaves the review basis exactly as it was (no spurious head_moved)", got && got.rev === 9 && dh.reviewBasis(7, RID).etag === before.etag && dh.reviewBasis(7, RID).headSha === before.headSha && dh.reviewBasis(7, RID).candidateSha === before.candidateSha);
    reset(); on("GET", `/requests/${RID}`, { status: 304, headers: { ETag: '"9"' } });
    await dh.fetchRequestIfChanged(7, RID);
    ok("the next poll sends the ETag the POLL saw (own bookkeeping), not the review's", calls[0].headers["If-None-Match"] === '"9"');
    stop(); stop();
    ok("stop() removes the visibility listener", !listeners.some((l) => l[0] === "visibilitychange"));
    ok("the sealed boot-phase capabilities are not exported by name (intake, confirm)", typeof intake.submit === "undefined" && typeof compose.intake === "undefined");
  }
}

ok("every core text the new code uses exists (a missing key would throw in the browser)", ["dc.title", "dc.lead", "dc.privacy", "dc.flow", "dc.submit", "dc.submitting", "dc.sent", "ec.title", "ec.result", "ec.yes", "ec.no", "ec.done", "ec.err.siteBusy", "ec.err.notConfirmable"].every((k) => typeof CORE_TEXT[k] === "string" && CORE_TEXT[k].length > 2));
ok("the consequence sentence says nothing goes live and the owner still approves", /不會直接上線/.test(CORE_TEXT["ec.result"]) && /核准/.test(CORE_TEXT["ec.result"]) && /維持現狀/.test(CORE_TEXT["ec.result"]));
ok("the privacy notice names the four kinds of customer data", ["姓名", "電話", "Email", "卡號"].every((w) => CORE_TEXT["dc.privacy"].includes(w)));
ok("no log line during the whole run held a token or the person's text", !logs.some((l) => /secret-access-token|把訂單頁的按鈕改大一點|把首頁數字放大/.test(l)), logs.join("|").slice(0, 200));
void ApiError;
process.stdout.write(`test-design-ai-edit [${MODE}]: ${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);
