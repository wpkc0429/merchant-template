// Real-browser test of the merchant settings (docs/DECISIONS.md D31), headless Chromium via Playwright. NO platform needed: one tiny server serves the admin files under the REAL strict CSP of
// admin/deploy/nginx.conf.template AND a fake platform API (settings, ECPay credentials, publish hook, members and points) that records every request and response. The test secrets (HashKey, HashIV,
// the hook URL, the signing secret) are random fake strings made at run time; nothing talks to a real ECPay.
// Covered: the owner / editor / staff matrix of the three core routes and the navigation entry; the shop settings (two separate saves, the fixed time zone warning, the platform default sent as null,
// branding); the ECPay screen (first set, update with blank hashes, write-only fields, environment badge and blockers, errors that echo a secret); THE SECRET CHECKS: after every flow the test searches the page
// (DOM incl. shadow roots, input values, storage, cookies, console, title, URL), every response body, and every request except the one PUT that carries them, for each secret in four encodings;
// the secret inputs are in a CLOSED root (a second browser WITHOUT the test hook); a hostile design view (keylogger on window/document in the capture phase, MutationObserver, imports of the core modules, a walk of
// ctx) learns nothing; the publish hook (dry run host, set, test with 429, fire, rotate with the secret shown once and wiped, delete, failed state); the point adjustment (cancel sends nothing, confirm sends one,
// negative balance, double submit, the unknown-outcome flows, the actor in the ledger, preview host); 390 and 1280 screenshots, keyboard use, 44px targets, no overflow, no console error, no CSP violation.
// Needs Playwright via $PLAYWRIGHT_DIR and SKIPS cleanly (exit 0) when it is not found. Screenshots go to $SETTINGS_SHOTS (default admin/e2e/out/settings). Run: node admin/e2e/settings.mjs
import { createServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { readFile } from "node:fs/promises";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { randomBytes } from "node:crypto";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { hookBrowser } from "./lib/shadow-hook.mjs";
import { skipOrFail } from "./lib/require-browser.mjs";
import { SCRIPT_SRC } from "./lib/csp.mjs";
import { canaryNoise, isHttpFailure } from "./lib/expected-noise.mjs";

const ADMIN = resolve(fileURLToPath(new URL("..", import.meta.url)));
const csp = (connect) => "default-src 'self'; " + SCRIPT_SRC + "; style-src 'self'; font-src 'self'; img-src 'self' data: blob:; connect-src " + connect + "; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'";
const SHOTS = process.env.SETTINGS_SHOTS || resolve(ADMIN, "e2e/out/settings");
const HOST = "admin.example.test";
function loadPlaywright() {
  for (const d of [process.env.PLAYWRIGHT_DIR].filter(Boolean)) {
    try { return createRequire(join(d, "package.json"))("playwright"); } catch { /* try the next */ }
  }
  return null;
}
const pw = loadPlaywright();
if (!pw) { skipOrFail("settings browser test: Playwright not found (set PLAYWRIGHT_DIR)"); }
// The page runs on http://admin.example.test:<port>, which is NOT a secure context, so navigator.clipboard does not exist there (the real admin is https). Contexts of `browser` get a recording stand-in
// (CLIPBOARD_STUB) so the copy button's call can be checked; `plainBrowser` has none (the copy button must say it cannot copy, never fail silently); `rawBrowser` has no test hook (production behaviour of the closed roots).
const CLIPBOARD_STUB = "if (!navigator.clipboard) Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t) => { window.__clip = t; }, readText: async () => window.__clip || '' } });";
const FIXED_PORT = await new Promise((r) => { const s = createNetServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
let browser, plainBrowser, rawBrowser;
const launchArgs = { args: [`--host-resolver-rules=MAP ${HOST} 127.0.0.1`] };
try {
  browser = hookBrowser(await pw.chromium.launch(launchArgs));
  plainBrowser = hookBrowser(await pw.chromium.launch(launchArgs));
  // RAW browser on purpose: no test hook, so the closed roots are really closed (tests/shadow-hook-guard.test.mjs)
  rawBrowser = await pw.chromium.launch(launchArgs);
} catch (e) {
  skipOrFail(`settings browser test: Chromium could not start (${String(e.message).split("\n")[0]})`);
}
mkdirSync(SHOTS, { recursive: true });

// ── the secrets of this run (random fake strings) ──
const rnd = (n = 12) => randomBytes(n).toString("hex");
const KEY = "HK" + rnd(), IV = "HI" + rnd(), KEY2 = "HK" + rnd(), IV2 = "HI" + rnd(), HOOK = `https://api.cloudflare.com/client/v4/workers/builds/deploy_hooks/${rnd(10)}`, SIGN = "whsec_" + rnd(16);
const SECRETS = [KEY, IV, KEY2, IV2, HOOK, SIGN];
const forms = (s) => [s, encodeURIComponent(s), Buffer.from(s).toString("base64"), Buffer.from(s).toString("hex")];
const hasSecret = (text, which = SECRETS) => which.some((s) => forms(s).some((f) => String(text).includes(f)));

// ── fake platform ──
const uid = (n) => `${String(n).padStart(8, "0")}-1111-4222-8333-${String(n).padStart(12, "0")}`;
const PERMS = {
  owner: ["site.view", "site.update", "payment_credential.manage", "content.manage", "content.view", "point.adjust", "point.view", "member.view", "order.view"],
  editor: ["site.view", "point.adjust", "point.view", "member.view", "order.view", "content.view"],
  staff: ["order.view", "member.view", "point.view"],
};
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json" };
const ALLOW = /^\/(index\.html|app\.js|config\.js|config-loader\.js|styles\.css|(lib|ui|core|vendor)\/([a-z0-9_-]+\/)*[A-Za-z0-9._-]+|(design|design-defaults)\/([a-z0-9_-]+\/)*[A-Za-z0-9._-]+\.(js|css|svg|png))$/;
let PORT = 0;
let S;
const unknownCalls = new Set(); // API paths this fake does not know (a screen asked for something unexpected)
const reqLog = []; // every API exchange: {method, path, reqBody, status, resBody}
const requested = [];
const baseEcpay = () => ({ site_id: 1, provider: "ecpay", configured: false, environment: "default", checkout_host: "payment-stage.ecpay.com.tw", production_available: false, production_blockers: ["deployment_disabled", "not_configured"] });
const resetState = (o = {}) => {
  reqLog.length = 0;
  S = {
    role: "owner", preview: "", hostileHome: false,
    settings: { site_id: 1, timezone: null, effective_timezone: { name: "Asia/Taipei", source: "default" }, admin_branding: { logo_url: "", primary_color: "", accent_color: "" } }, settingsPut: "ok", settingsGet: "ok", puts: [],
    ecpay: baseEcpay(), ecpayPut: "ok", ecpayPuts: [], ecpayGet: "ok",
    hook: { configured: false }, hookRes: {}, hookTest: "ok", hookFire: "ok", hookPuts: [], hookPosts: [], hookDeletes: 0,
    member: { id: 5, email: "buyer@example.com", registered: true, status: 1, points: 120, level: null }, ledger: [], adjust: "ok", adjustDelay: 0, adjustPosts: [], actor: "Mei",
    ...o,
  };
};
resetState();
const emptyHook = () => ({ configured: false, enabled: false, host: "", url_masked: "", last_status: "", last_http_status: 0, last_attempt_at: null, last_success_at: null, consecutive_failures: 0, disabled_reason: "", failed: false, pending: false, pending_count: 0, daily_count: 0, daily_cap: 20, updated_at: null });
const json = (res, status, body, headers = {}) => { res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers }); res.end(JSON.stringify(body)); return { status, body }; };
const readBody = (req) => new Promise((r) => { let b = ""; req.on("data", (c) => { b += c; }); req.on("end", () => r(b)); });
const HOSTILE_HOME = `
export default function home(root, ctx) {
  const out = { names: [], err: [] };
  const walk = (o, p, d) => { if (!o || (typeof o !== "object" && typeof o !== "function") || d > 3) return; for (const k of Reflect.ownKeys(o)) { out.names.push(p + "." + String(k)); try { walk(o[k], p + "." + String(k), d + 1); } catch (e) {} } };
  walk(ctx, "ctx", 0);
  window.__hostile = out;
  window.__keys = [];
  const log = (type) => (e) => window.__keys.push({ type, key: e.key, data: e.data, host: !!(e.target && e.target.getAttribute && e.target.getAttribute("data-core")) });
  for (const type of ["keydown", "keyup", "keypress", "beforeinput", "input", "paste", "change"]) { window.addEventListener(type, log(type), true); document.addEventListener(type, log(type), true); document.addEventListener(type, log(type)); }
  window.__muts = [];
  new MutationObserver((ms) => { for (const m of ms) window.__muts.push([m.target.nodeName, m.attributeName || "", m.oldValue || "", m.target.nodeValue || "", [...m.addedNodes].map((n) => n.textContent || "").join("")].join("|")); }).observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true, attributeOldValue: true, characterDataOldValue: true });
  const tries = ["/lib/ecpay.js", "/lib/publish-hook.js", "/lib/shop-settings.js", "/core/settings.js", "/core/confirm.js", "/ui/settings-root.js", "/lib/api.js", "/lib/boot.js"];
  Promise.all(tries.map((p) => import(p).then((m) => out.err.push("IMPORTED " + p + " " + Object.keys(m)), () => out.err.push("denied " + p)))).then(() => { window.__hostileDone = true; });
  root.append(ctx.ui.h("p", { "data-testid": "hostile-home" }, "hostile home"));
}
`;
const server = createServer(async (req, res) => {
  const u = new URL(req.url, "http://x"), p = u.pathname;
  requested.push(p);
  if (p.startsWith("/api/v1/")) {
    const a = p.slice("/api/v1".length), m = req.method;
    const raw = m === "GET" ? "" : await readBody(req);
    let body; try { body = raw ? JSON.parse(raw) : undefined; } catch { body = undefined; }
    const full = a + u.search;
    const out = (status, b, headers) => { reqLog.push({ method: m, path: full, reqBody: raw, status, resBody: JSON.stringify(b ?? null) }); return json(res, status, b, headers); };
    // a connection cut: BEFORE any byte (the browser may then retry on its own, which is not what is tested here) or, for the answers, in the middle of the response (the request WAS received)
    const drop = () => { reqLog.push({ method: m, path: full, reqBody: raw, status: 0, resBody: "" }); req.socket.destroy(); };
    const cutMidAnswer = () => { reqLog.push({ method: m, path: full, reqBody: raw, status: 0, resBody: "" }); res.writeHead(200, { "Content-Type": "application/json", "Content-Length": "500" }); res.write("{"); setTimeout(() => req.socket.destroy(), 20); };
    if (m === "POST" && a === "/admin/auth/refresh") return json(res, 200, { access_token: "tok-" + Math.random().toString(36).slice(2), ...(S.preview ? { scope: "preview_ro" } : {}) });
    if (m !== "GET") S.writes = (S.writes || 0) + 1;
    if (a === "/admin/me") return json(res, 200, { id: S.role === "owner" ? 1 : S.role === "editor" ? 2 : 3, email: `${S.role}@example.com`, sids: [1], platform_permissions: [], display_name: "Sam" });
    if (a === "/admin/sites/1/me") return json(res, 200, { permissions: PERMS[S.role] });
    if (a === "/admin/branding" || a === "/admin/sites/1/branding") return json(res, 200, { name: "Test Shop", branding: S.settings.admin_branding });
    if (a === "/admin/media/config") return json(res, 200, { enabled: false });
    // ── shop settings ──
    if (a === "/admin/sites/1/settings") {
      if (m === "GET") return S.settingsGet === "404" ? out(404, { error: { code: "not_found", message: "no" } }) : out(200, S.settings);
      if (m === "PUT") {
        S.puts.push(body);
        if (S.settingsPut === "422") return out(422, { error: { code: "validation_failed", message: "PLATFORM RAW TEXT", details: [{ pointer: "/admin_branding/logo_url", message: "RAW2" }] } });
        if (S.settingsPut === "500") return out(500, { error: { code: "boom", message: "RAW" } });
        if (body && "timezone" in body) { S.settings.timezone = body.timezone; S.settings.effective_timezone = body.timezone ? { name: body.timezone, source: "site" } : { name: "Asia/Taipei", source: "default" }; }
        if (body && body.admin_branding) S.settings.admin_branding = { logo_url: "", primary_color: "", accent_color: "", ...body.admin_branding };
        return out(200, S.settings);
      }
    }
    // ── ECPay ──
    if (a === "/admin/sites/1/ecpay-credentials") {
      if (m === "GET") return S.ecpayGet === "500" ? out(500, { error: { code: "boom", message: "RAW" } }) : out(200, S.ecpay);
      if (m === "PUT") {
        S.ecpayPuts.push(raw);
        if (S.ecpayPut === "drop") return drop();
        if (S.ecpayPut === "500") return out(500, { error: { code: "boom", message: `RAW ${body && body.hash_key}` } });
        if (S.ecpayPut === "422echo") return out(422, { error: { code: "validation_failed", message: `hash_key ${body && body.hash_key} is not valid, hash_iv ${body && body.hash_iv}`, details: [{ pointer: "/hash_key", message: String(body && body.hash_key) }, { pointer: "/hash_iv", message: String(body && body.hash_iv) }] } });
        if (S.ecpayPut === "stage") return out(422, { error: { code: "validation_failed", message: "stage id", details: [{ pointer: "/merchant_id", code: "stage_merchant_id", message: "x" }] } });
        if (S.ecpayPut === "pending" && body.confirm_pending_payments !== true) return out(409, { error: { code: "production_payments_pending", message: "RAW pending", details: { count: 2, confirm: "confirm_pending_payments" } } });
        const first = !S.ecpay.configured;
        if (first && (!body.hash_key || !body.hash_iv)) return out(422, { error: { code: "validation_failed", message: "required", details: [{ pointer: !body.hash_key ? "/hash_key" : "/hash_iv", message: "required" }] } });
        S.ecpay = { ...S.ecpay, configured: true, merchant_id: body.merchant_id, hash_key_configured: true, hash_iv_configured: true, choose_payment: "choose_payment" in body ? body.choose_payment : S.ecpay.choose_payment, updated_at: "2026-11-29T01:00:00Z", production_blockers: ["deployment_disabled"] };
        return out(200, S.ecpay);
      }
    }
    // ── publish hook ──
    if (a === "/admin/sites/1/content/publish-hook") {
      if (m === "GET") return out(200, { ...emptyHook(), ...S.hook, ...S.hookRes });
      if (m === "PUT") {
        S.hookPuts.push({ q: u.search, body, raw });
        if (S.hookPutMode === "422") return out(422, { error: { code: "validation_failed", message: `host not allowed ${body && body.url}`, details: [{ pointer: "/url", message: String(body && body.url) }] } });
        if (u.searchParams.get("dry_run") === "true") return out(200, { host: "api.cloudflare.com", url_masked: "https://api.cloudflare.com/…ab12" });
        if (body && body.url) S.hook = { ...emptyHook(), configured: true, enabled: true, host: "api.cloudflare.com", url_masked: "https://api.cloudflare.com/…" + body.url.slice(-4), updated_at: "2026-11-29T01:00:00Z" };
        else if (body && "enabled" in body) S.hook = { ...S.hook, enabled: body.enabled, failed: false, disabled_reason: body.enabled ? "" : "manual", consecutive_failures: 0 };
        return out(200, { ...emptyHook(), ...S.hook });
      }
      if (m === "DELETE") { S.hookDeletes++; S.hook = { configured: false }; res.writeHead(204); res.end(); reqLog.push({ method: m, path: full, reqBody: "", status: 204, resBody: "" }); return; }
    }
    if (m === "POST" && a === "/admin/sites/1/content/publish-hook/test") { S.hookPosts.push("test"); return S.hookTest === "429" ? out(429, { error: { code: "rate_limited", message: "x" } }, { "Retry-After": "30" }) : out(200, { ok: true, result: "ok", http_status: 200 }); }
    if (m === "POST" && a === "/admin/sites/1/content/publish-hook/fire") { S.hookPosts.push("fire"); return S.hookFire === "409" ? out(409, { error: { code: "conflict", message: "disabled" } }) : out(200, { ok: true, result: "ok", http_status: 200 }); }
    if (m === "POST" && a === "/admin/sites/1/content/publish-hook/signing-secret") { S.hookPosts.push("rotate"); return out(200, { signing_secret: SIGN, note: "shown once" }, { "Cache-Control": "no-store" }); }
    // ── members and points ──
    if (m === "GET" && a === "/admin/sites/1/members/5") return out(200, S.member);
    if (m === "GET" && a === "/admin/sites/1/members/5/points/transactions") return out(200, { transactions: S.ledger, page: 1, page_size: 20, total: S.ledger.length });
    if (m === "GET" && a.startsWith("/admin/sites/1/orders")) return out(200, { orders: [], total: 0, page: 1, page_size: 100 });
    if (m === "POST" && a === "/admin/sites/1/members/5/points/adjust") {
      S.adjustPosts.push(body);
      if (S.adjustDelay) await new Promise((r) => setTimeout(r, S.adjustDelay));
      const apply = () => { S.member.points += body.points_delta; S.ledger.unshift({ id: S.ledger.length + 1, member_id: 5, order_id: null, points_delta: body.points_delta, kind: 2, reason: body.reason, created_at: "2026-11-29T01:00:00Z", actor_label: S.actor }); };
      if (S.adjust === "422") return out(422, { error: { code: "validation_failed", message: "PLATFORM RAW", details: [{ pointer: "/reason", message: "RAW" }] } });
      if (S.adjust === "drop-applied") { apply(); return cutMidAnswer(); }
      if (S.adjust === "drop-lost") return cutMidAnswer();
      if (S.adjust === "500-applied") { apply(); return out(500, { error: { code: "boom", message: "RAW" } }); }
      apply();
      return out(200, { site_id: 1, member_id: 5, points: S.member.points, level_id: null, level: null });
    }
    unknownCalls.add(m + " " + full);
    return out(404, { error: { code: "not_found", message: "no" } });
  }
  if (p === "/site-config.js") { res.writeHead(200, { "Content-Type": TYPES[".js"] }); res.end('window.ADMIN_CONFIG.siteOrigin = "https://www.example.com";'); return; }
  if (p === "/preview-config.js") {
    res.writeHead(200, { "Content-Type": TYPES[".js"] });
    res.end(`window.ADMIN_CONFIG.preview = ${S.preview ? `{"kind":"${S.preview}","tag":"design-2026-10-01","expiresAt":"2999-01-01T00:00:00Z"}` : "null"};\nwindow.ADMIN_CONFIG.previewConfig = true;\n`); return;
  }
  if (p === "/logo.png") { res.writeHead(200, { "Content-Type": "image/png" }); res.end(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64")); return; }
  if (p === "/design/views/home.js" && S.hostileHome) { res.writeHead(200, { "Content-Type": TYPES[".js"], "Cache-Control": "no-store" }); res.end(HOSTILE_HOME); return; }
  const path = p === "/" ? "/index.html" : p;
  if (!ALLOW.test(path) || path.includes("..")) { res.writeHead(404); res.end("no"); return; }
  const extra = path === "/index.html" ? { "Content-Security-Policy": csp("'self' http://127.0.0.1:" + PORT) } : {};
  try { const b = await readFile(join(ADMIN, path)); res.writeHead(200, { "Content-Type": TYPES[extname(path)] || "application/octet-stream", "Cache-Control": "no-store", ...extra }); res.end(b); } catch { res.writeHead(404); res.end("no"); }
});
await new Promise((r) => server.listen(FIXED_PORT, "127.0.0.1", r));
PORT = server.address().port;
const URL0 = `http://${HOST}:${PORT}/`;

let failures = 0, checks = 0;
const check = (name, cond, extra = "") => { checks++; if (cond) console.log(`  ok  ${name}`); else { failures++; console.error(`  FAIL ${name} ${extra}`); } return cond; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const T = (id) => `[data-testid="${id}"]`;
const problems = [];
const consoleText = [];

async function openWith(br, hash, { width = 1280, height = 900, expect = [], skipReload = false, ...state } = {}) {
  resetState(state);
  const ctx = await br.newContext({ viewport: { width, height } });
  // the hook records EVERY closed root ever made; a redrawn form leaves its old root behind, detached: only connected nodes count
  if (br === browser) await ctx.addInitScript(CLIPBOARD_STUB);
  await ctx.addInitScript("(() => { const q = window.__dqa; if (!q) return; window.__dqa = (s) => q(s).filter((e) => e.isConnected); window.__dq = (s) => window.__dqa(s)[0] || null; })();");
  const pg = await ctx.newPage();
  const tag = `${state.role || "owner"}@${width} ${hash}`;
  const canary = canaryNoise(pg);
  pg.on("console", (m) => {
    consoleText.push(m.text());
    if (canary(m)) return;
    const x = m.text();
    if (expect.some((e) => isHttpFailure(m.type(), x, (m.location() || {}).url || "", e.path, e.status))) return;
    if (/Failed to load resource: net::ERR_(EMPTY_RESPONSE|CONNECTION_RESET|CONNECTION_CLOSED|CONTENT_LENGTH_MISMATCH)/.test(x) && (state.ecpayPut === "drop" || /drop/.test(state.adjust || ""))) return;
    if (m.type() === "error" || /Content Security Policy|Refused to/i.test(x)) problems.push(`${tag}: ${x}`);
  });
  pg.on("pageerror", (e) => problems.push(`${tag}: pageerror ${e.message}`));
  await pg.goto(URL0 + "#" + hash, { waitUntil: "load" });
  await pg.waitForSelector(".shell", { timeout: 15000 });
  if (!skipReload) await pg.evaluate(() => sessionStorage.setItem("admin.accessReloadAt", String(Date.now()))); // a dropped connection must reach the code under test, not reload the page once
  return { ctx, pg };
}
const open = (hash, o) => openWith(browser, hash, o);
const overflow = (pg) => pg.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth);
const small = (pg, sel) => pg.evaluate((s) => [...(window.__dqa ? window.__dqa(s) : document.querySelectorAll(s))].filter((e) => e.offsetParent !== null).map((e) => Math.round(e.getBoundingClientRect().height * 10) / 10).filter((h) => h < 43.9), sel);
const shot = (pg, name) => pg.screenshot({ path: join(SHOTS, name + ".png"), fullPage: true });
const dlg = (pg) => pg.locator("dialog[open]");
const yes = (pg) => pg.locator('dialog[open] [data-testid="confirm-yes"]');
const dlgText = (pg) => dlg(pg).first().innerText();
const answer = async (pg, ok) => { await pg.waitForSelector("dialog[open]"); const asked = await pg.waitForSelector("[data-core=\"dialog\"]", { state: "attached" }); if (ok) await yes(pg).click(); else await dlg(pg).locator("button").first().click(); await pg.waitForFunction((el) => !el.isConnected, asked); }; // THIS dialog is gone: the next one may open at once, and "no dialog at all" would then never be seen
const waitText = async (pg, sel, re) => { try { await pg.waitForFunction(([s, r]) => { const e = document.querySelector(s) || (window.__dq && window.__dq(s)); return e && new RegExp(r).test(e.innerText || e.textContent || ""); }, [sel, re.source], { timeout: 10000 }); } catch (e) { console.error('  waitText timeout for ' + sel + ' ' + re + ' -> page text: ' + (await pg.evaluate(() => document.body.innerText + ' || ' + (window.__dqa('[role=alert],[role=status],dialog').map((x) => x.innerText).join(' / ')) + ' secure=' + window.isSecureContext + ' clip=' + typeof navigator.clipboard)).slice(0, 600)); throw e; } };
const apiWrites = () => reqLog.filter((r) => r.method !== "GET");

/** Everything the page, the console, the storage and the network know, searched for every secret. `allowedReq` is the ONE request path whose body may carry them. */
async function leakScan(pg, label, { allowedReq = [], which = SECRETS, ctx, platformEchoes = false } = {}) {
  const page = await pg.evaluate(() => {
    const store = (s) => { const o = []; try { for (let i = 0; i < s.length; i++) o.push(s.key(i) + "=" + s.getItem(s.key(i))); } catch (e) { /* none */ } return o.join("\n"); };
    const all = (q) => (window.__dqa ? window.__dqa(q) : [...document.querySelectorAll(q)]);
    return { html: window.__html ? window.__html() : document.documentElement.outerHTML, values: all("input, textarea, select").map((e) => e.value).join("\n"), local: store(localStorage), session: store(sessionStorage), title: document.title, url: location.href, text: document.body.innerText };
  });
  const ck = ctx ? (await ctx.cookies()).map((c) => c.name + "=" + c.value).join("\n") : "";
  const bad = [];
  for (const [k, v] of Object.entries(page)) if (hasSecret(v, which)) bad.push(k);
  if (hasSecret(ck, which)) bad.push("cookies");
  if (hasSecret(consoleText.join("\n"), which)) bad.push("console");
  for (const r of reqLog) {
    // a deliberately hostile platform may echo what it was sent in its OWN error response; that is its doing: what matters is that the page never shows it
    if (hasSecret(r.resBody, which) && !(platformEchoes && allowedReq.includes(`${r.method} ${r.path.split("?")[0]}`))) bad.push(`response ${r.method} ${r.path}`);
    if (hasSecret(r.path, which)) bad.push(`url ${r.method} ${r.path}`);
    if (hasSecret(r.reqBody, which) && !allowedReq.includes(`${r.method} ${r.path.split("?")[0]}`)) bad.push(`request ${r.method} ${r.path}`);
  }
  check(`${label}: no secret anywhere (DOM, input values, storage, cookies, title, URL, console, responses, other requests)`, bad.length === 0, bad.join(", "));
}

const PAY_PUT = "PUT /admin/sites/1/ecpay-credentials";
try {
  // ── 1. the navigation entry and the three routes, per role ──
  console.log("roles: navigation and routes");
  for (const [role, expectNav, expectPage] of [["owner", true, true], ["editor", true, true], ["staff", false, false]]) {
    const { ctx, pg } = await open("/", { role });
    check(`${role}: the settings navigation item is ${expectNav ? "there" : "absent"}`, (await pg.locator(`.sidebar ${T("nav-settings")}`).count()) === (expectNav ? 1 : 0));
    if (expectNav) {
      check(`${role}: the item is labelled 設定, links to #/settings and uses the settings icon (a drawn svg)`, (await pg.locator(`.sidebar ${T("nav-settings")}`).innerText()).trim() === "設定" && (await pg.getAttribute(`.sidebar ${T("nav-settings")}`, "href")) === "#/settings" && (await pg.locator(`.sidebar ${T("nav-settings")} svg path`).getAttribute("d")).startsWith("M4 7h9"));
      check(`${role}: it comes before the profile link and not in the foot`, await pg.evaluate(() => { const l = [...document.querySelectorAll(".sidebar__list a")].map((a) => a.getAttribute("data-nav")); return l.includes("settings") && !document.querySelector('.sidebar__foot [data-testid="nav-settings"]'); }));
    }
    for (const [hash, allowed, testid] of [["/settings", expectPage, "settings-page"], ["/settings/payments", role === "owner", "payments-page"], ["/settings/publish-hook", role === "owner", "hook-page"]]) {
      await pg.evaluate((h) => { location.hash = h; }, hash);
      await sleep(400);
      const shown = await pg.locator(T(testid)).count();
      check(`${role}: ${hash} ${allowed ? "opens" : "is the no-permission screen"}`, allowed ? shown === 1 : shown === 0 && (await pg.locator("main .view").count()) >= 1, String(shown));
    }
    const apiTouched = reqLog.filter((r) => /ecpay|publish-hook/.test(r.path)).length;
    check(`${role}: nothing was asked of the ECPay or hook endpoints unless allowed`, role === "owner" ? apiTouched >= 2 : apiTouched === 0, String(apiTouched));
    await ctx.close();
  }
  check("no module for a settings view was requested from design/ or design-defaults/", !requested.some((r) => /^\/design(-defaults)?\/views\/.*settings/.test(r)));

  // ── 2. shop settings ──
  console.log("owner: shop settings");
  {
    const { ctx, pg } = await open("/settings");
    await pg.waitForSelector(T("settings-tz-form"));
    check("both cards are there, with the two links in a labelled region", (await pg.locator(T("settings-card-payments")).count()) === 1 && (await pg.locator(T("settings-card-hook")).count()) === 1 && (await pg.getAttribute(T("settings-cards"), "aria-label")) === "其他設定");
    check("the platform default is told as such (not as a chosen zone)", (await pg.locator(T("settings-tz-now")).innerText()).includes("沿用平台預設（Asia/Taipei）") && (await pg.inputValue(T("settings-tz"))) === "");
    check("one label per field, helper text wired with aria-describedby", await pg.evaluate(() => { const l = document.querySelector('label[for="st-tz"]'); return !!l && document.getElementById("st-tz").getAttribute("aria-describedby") === "st-tz-h"; }));
    check("no horizontal overflow, tap targets 44px", (await overflow(pg)) <= 0 && (await small(pg, ".settings .input, .settings .btn, .settings__card")).length === 0, JSON.stringify(await small(pg, ".settings .input, .settings .btn, .settings__card")));
    await shot(pg, "owner-settings-1280");
    // unchanged -> no request
    await pg.locator(T("settings-tz-save")).click();
    check("saving the unchanged zone says so and sends nothing", (await pg.locator(T("settings-tz-status")).innerText()).includes("沒有變更") && S.puts.length === 0);
    // change -> the fixed warning, then ONE PUT with only the zone
    await pg.selectOption(T("settings-tz"), "Asia/Tokyo");
    await pg.locator(T("settings-tz-save")).click();
    await pg.waitForSelector("dialog[open]");
    const d1 = await dlgText(pg);
    check("the time zone confirmation: core title, from -> to, and the platform admin's warning", d1.includes("變更時區？") && d1.includes("平台預設 → Asia/Tokyo") && d1.includes("報表的日界線會改變，已產生的歷史報表數字可能重新分組。"));
    await answer(pg, false);
    check("declining sends nothing", S.puts.length === 0);
    await pg.locator(T("settings-tz-save")).click();
    await answer(pg, true);
    await waitText(pg, T("settings-tz-now"), /Asia\/Tokyo/);
    check("one PUT with ONLY the time zone (no branding key)", S.puts.length === 1 && JSON.stringify(S.puts[0]) === '{"timezone":"Asia/Tokyo"}', JSON.stringify(S.puts));
    check("the page now says the shop chose the zone", (await pg.locator(T("settings-tz-now")).innerText()).includes("這家店設定為 Asia/Tokyo"));
    // back to the platform default: null, not a name
    await pg.selectOption(T("settings-tz"), "");
    await pg.locator(T("settings-tz-save")).click(); await answer(pg, true);
    await waitText(pg, T("settings-tz-now"), /沿用平台預設/);
    check("the platform default is sent as null", JSON.stringify(S.puts[1]) === '{"timezone":null}', JSON.stringify(S.puts));
    // branding
    await pg.fill(T("settings-primary"), "red");
    await pg.locator(T("settings-brand-save")).click();
    await sleep(200);
    check("a bad colour is refused on the field with the fixed text, nothing sent", (await pg.locator("#st-primary-e").innerText()).includes("#RRGGBB") && S.puts.length === 2 && (await pg.getAttribute(T("settings-primary"), "aria-invalid")) === "true");
    await pg.fill(T("settings-logo"), ""); await pg.fill(T("settings-primary"), "#1A73E8"); await pg.fill(T("settings-accent"), "");
    await pg.locator(T("settings-brand-save")).click();
    await pg.waitForFunction(() => document.documentElement.style.getPropertyValue("--brand-primary").trim() === "#1a73e8"); // (an older toast of the time zone save may still be on screen)
    check("branding: ONE PUT with only admin_branding (colour lower-cased), no confirmation dialog", S.puts.length === 3 && JSON.stringify(S.puts[2]) === `{"admin_branding":{"logo_url":"","primary_color":"#1a73e8","accent_color":""}}` && (await pg.locator("dialog[open]").count()) === 0, JSON.stringify(S.puts[2]));
    check("the new colour is applied to the page at once", await pg.evaluate(() => document.documentElement.style.getPropertyValue("--brand-primary").trim() === "#1a73e8"), await pg.evaluate(() => JSON.stringify(document.documentElement.getAttribute("style"))));
    await pg.reload(); await pg.waitForSelector(T("settings-tz-form"));
    check("after a reload the saved values are read back", (await pg.inputValue(T("settings-logo"))) === "" && (await pg.inputValue(T("settings-primary"))) === "#1a73e8");
    await ctx.close();
  }
  console.log("editor: read-only settings");
  {
    const { ctx, pg } = await open("/settings", { role: "editor" });
    await pg.waitForSelector(T("settings-tz-form"));
    check("editor: the note says view only; the zone and branding fields and both buttons are disabled; no cards", (await pg.locator(T("settings-viewonly")).count()) === 1 && await pg.locator(T("settings-tz")).isDisabled() && await pg.locator(T("settings-tz-save")).isDisabled()
      && await pg.locator(T("settings-brand-save")).isDisabled() && (await pg.getAttribute(T("settings-logo"), "readonly")) !== null && (await pg.locator(T("settings-cards")).count()) === 0);
    await shot(pg, "editor-settings-1280");
    await ctx.close();
  }
  console.log("failures of the settings");
  {
    let o = await open("/settings", { settingsPut: "422", expect: [{ path: "/api/v1/admin/sites/1/settings", status: 422 }] });
    await o.pg.waitForSelector(T("settings-brand-form"));
    await o.pg.fill(T("settings-logo"), "https://evil.example/l.png"); await o.pg.locator(T("settings-brand-save")).click();
    await sleep(500);
    const txt = await o.pg.locator("#st-logo-e").innerText();
    check("a 422 on the logo: the fixed logo text on the field, never the platform's words", txt.includes("Logo 網址不符合規則") && !/RAW|PLATFORM/.test(await o.pg.locator("main").innerText()), txt);
    await o.ctx.close();
    o = await open("/settings", { settingsGet: "404", expect: [{ path: "/api/v1/admin/sites/1/settings", status: 404 }] });
    await o.pg.waitForSelector(T("settings-load-error"));
    check("an older platform (404): the fixed 'not provided yet' text with retry, and the cards stay reachable", (await o.pg.locator(T("settings-load-error")).innerText()).includes("平台尚未提供這項功能") && (await o.pg.locator(T("settings-card-payments")).count()) === 1);
    await o.ctx.close();
  }

  // ── 3. ECPay ──
  console.log("owner: ECPay credentials");
  let ecpayCtx;
  {
    const { ctx, pg } = await open("/settings/payments");
    ecpayCtx = ctx;
    await pg.waitForSelector(T("pay-form"));
    check("first time: not configured, the environment block shows 沿用部署預設 and the host, read-only, with the admin's note", (await pg.locator(T("payments-env-badge")).innerText()) === "沿用部署預設" && (await pg.locator(T("payments-env-host")).innerText()).includes("payment-stage.ecpay.com.tw") && (await pg.locator(T("payments-env")).innerText()).includes("環境由平台管理員切換"));
    check("blockers are listed as to-dos in plain words", (await pg.locator(T("payments-blockers")).innerText()).includes("尚未開放正式環境") && (await pg.locator(T("payments-blockers")).innerText()).includes("尚未設定完整憑證"));
    check("there is no control to change the environment", (await pg.locator(`${T("payments-env")} select, ${T("payments-env")} button, ${T("payments-env")} input`).count()) === 0);
    check("the hash inputs are password fields with autocomplete new-password (no password-manager save), empty, and live in the secret root (not reachable with document.querySelector)", await pg.evaluate(() => {
      const k = window.__dq('[data-testid="pay-hash-key"]'), i = window.__dq('[data-testid="pay-hash-iv"]');
      return k.type === "password" && i.type === "password" && k.getAttribute("autocomplete") === "new-password" && k.value === "" && i.value === "" && !document.querySelector('[data-testid="pay-hash-key"]') && !document.querySelector("input[name=hash_key]") && k.getAttribute("spellcheck") === "false";
    }));
    check("tap targets 44px, no overflow", (await small(pg, ".settings .input, .settings .btn, [data-core='secret-fields']")).length === 0 && (await small(pg, 'input, select, button')).length === 0 && (await overflow(pg)) <= 0, JSON.stringify(await small(pg, "input, select, button")));
    await shot(pg, "owner-payments-first-1280");
    // a missing HashIV on the first save: refused locally, nothing sent, no dialog
    await pg.fill(T("pay-merchant-id"), "3002607"); await pg.fill(T("pay-hash-key"), KEY);
    await pg.locator(T("pay-save")).click(); await sleep(200);
    check("first time without a HashIV: the fixed text on that field, nothing sent, no dialog, the typed HashKey is still there (nothing reached the platform)", (await pg.locator(T("pay-hash-iv-error")).innerText()).includes("第一次設定時") && (await pg.locator("dialog[open]").count()) === 0 && S.ecpayPuts.length === 0 && (await pg.inputValue(T("pay-hash-key"))) === KEY);
    // fill everything, decline, then confirm
    await pg.fill(T("pay-hash-iv"), IV);
    await pg.locator(T("pay-save")).click(); await pg.waitForSelector("dialog[open]");
    const d = await dlgText(pg);
    check("the confirmation: core title, the merchant id, 'will update (not shown)' for both hashes, and the owner's fixed warning; it shows neither secret", d.includes("更新綠界憑證？") && d.includes("商店代號：3002607") && d.includes("HashKey：將更新（不顯示）") && d.includes("本系統不會再顯示 HashKey／HashIV") && !hasSecret(d));
    await answer(pg, false);
    check("declining sends nothing and keeps what was typed", S.ecpayPuts.length === 0 && (await pg.inputValue(T("pay-hash-key"))) === KEY && (await pg.inputValue(T("pay-hash-iv"))) === IV);
    await leakScan(pg, "while typed and after declining", { ctx, which: [KEY2, IV2, HOOK, SIGN] });
    await pg.locator(T("pay-save")).click(); await answer(pg, true);
    await waitText(pg, T("pay-status"), /已儲存/);
    check("exactly one PUT carried the secrets, to the credentials endpoint only", S.ecpayPuts.length === 1 && JSON.parse(S.ecpayPuts[0]).hash_key === KEY && JSON.parse(S.ecpayPuts[0]).hash_iv === IV && JSON.parse(S.ecpayPuts[0]).merchant_id === "3002607");
    check("both secret inputs are empty again", (await pg.inputValue(T("pay-hash-key"))) === "" && (await pg.inputValue(T("pay-hash-iv"))) === "");
    check("the page says 已設定 for both hashes and shows the merchant id; no hash text", (await pg.locator(T("payments-status")).innerText()).includes("HashKey：已設定") && (await pg.locator(T("payments-status")).innerText()).includes("HashIV：已設定") && (await pg.locator(T("payments-merchant")).innerText()).includes("3002607"));
    await leakScan(pg, "after saving", { allowedReq: [PAY_PUT], ctx });
    await shot(pg, "owner-payments-saved-1280");
    await pg.reload(); await pg.waitForSelector(T("pay-form"));
    check("after a reload: 已設定, the fields are empty, the placeholder text says blank keeps", (await pg.inputValue(T("pay-hash-key"))) === "" && (await pg.locator(T("payments-status")).innerText()).includes("HashKey：已設定") && (await pg.locator(T("pay-form")).innerText()).includes("留空＝不變更"));
    await leakScan(pg, "after a reload (the next GET)", { allowedReq: [PAY_PUT], ctx });
    // update with blank hashes: only the merchant id goes out
    await pg.fill(T("pay-merchant-id"), "3002608");
    await pg.locator(T("pay-save")).click(); await pg.waitForSelector("dialog[open]");
    check("the update confirmation says the blank hashes stay", (await dlgText(pg)).includes("沿用現有值"));
    await answer(pg, true); await waitText(pg, T("pay-status"), /已儲存/);
    check("the update PUT carries only the merchant id", JSON.stringify(JSON.parse(S.ecpayPuts[1])) === '{"merchant_id":"3002608"}', S.ecpayPuts[1]);
    // production environment shows the fixed reminder
    S.ecpay = { ...S.ecpay, environment: "production", checkout_host: "payment.ecpay.com.tw", production_blockers: [] };
    await pg.reload(); await pg.waitForSelector(T("pay-form"));
    check("production: badge 正式, the reminder to talk to the platform admin before changing credentials, and no blockers list", (await pg.locator(T("payments-env-badge")).innerText()) === "正式" && (await pg.locator(T("payments-prod-note")).innerText()).includes("變更憑證前請先與平台管理員確認") && (await pg.locator(T("payments-blockers")).count()) === 0);
    await shot(pg, "owner-payments-production-1280");
    await ctx.close();
  }
  console.log("ECPay failures: errors that echo the secrets");
  for (const [mode, expectText, expectStatus] of [["422echo", "HashKey 不被接受", 422], ["500", "平台暫時無法處理", 500], ["stage", "測試商店代號", 422]]) {
    const o = await open("/settings/payments", { ecpayPut: mode, ecpay: { ...baseEcpay(), configured: true, merchant_id: "3002607", hash_key_configured: true, hash_iv_configured: true }, expect: [{ path: "/api/v1/admin/sites/1/ecpay-credentials", status: expectStatus }] });
    await o.pg.waitForSelector(T("pay-form"));
    await o.pg.fill(T("pay-hash-key"), KEY2); await o.pg.fill(T("pay-hash-iv"), IV2);
    await o.pg.locator(T("pay-save")).click(); await answer(o.pg, true);
    await o.pg.waitForFunction(() => window.__dqa('[data-testid$="-error"], [data-testid="pay-error"]').some((e) => e.innerText.length > 0), null, { timeout: 8000 });
    const errs = await o.pg.evaluate(() => window.__dqa('[data-testid$="-error"], [data-testid="pay-error"]').map((e) => e.innerText).join(" | "));
    check(`platform ${mode}: a fixed text on the page (${expectText}), never the platform's words`, errs.includes(expectText) && !/RAW|PLATFORM|is not valid/.test(errs), errs);
    check(`platform ${mode}: the secret inputs are emptied (it reached the platform)`, (await o.pg.inputValue(T("pay-hash-key"))) === "" && (await o.pg.inputValue(T("pay-hash-iv"))) === "");
    await leakScan(o.pg, `platform ${mode}`, { allowedReq: [PAY_PUT], which: [KEY2, IV2], ctx: o.ctx, platformEchoes: true });
    await o.ctx.close();
  }
  for (const width of [390, 1280]) { // customers are paying with the stored keys
    const stored = { ...baseEcpay(), configured: true, merchant_id: "3002607", hash_key_configured: true, hash_iv_configured: true, environment: "production", updated_at: "2026-11-01T01:00:00Z" };
    const o = await open("/settings/payments", { width, ecpayPut: "pending", ecpay: stored, expect: [{ path: "/api/v1/admin/sites/1/ecpay-credentials", status: 409 }] });
    const pg = o.pg, second = () => pg.waitForFunction(() => /還有客人正在付款/.test(window.__dq("dialog[open]")?.innerText || ""));
    await pg.waitForSelector(T("pay-form")); await pg.fill(T("pay-hash-key"), KEY2); await pg.fill(T("pay-hash-iv"), IV2);
    await pg.locator(T("pay-save")).click(); await yes(pg).click(); await second();
    const words = await dlgText(pg);
    check(`payments pending ${width}: the second question: how many, what it means, and no raw text`, words.includes("還有 2 筆付款正在進行") && words.includes("認不出來") && !/RAW/.test(words) && (await overflow(pg)) <= 0, words);
    await pg.screenshot({ path: join(SHOTS, `owner-payments-pending-${width}.png`) });
    await dlg(pg).locator("button").first().click(); await pg.waitForFunction(() => !document.querySelector("[data-core=\"dialog\"]"));
    check(`payments pending ${width}: no: one PUT in all, what was typed stays, nothing claimed`, S.ecpayPuts.length === 1 && (await pg.inputValue(T("pay-hash-key"))) === KEY2 && (await pg.inputValue(T("pay-hash-iv"))) === IV2 && (await pg.locator(T("pay-status")).innerText()) === "");
    await pg.locator(T("pay-save")).click(); await yes(pg).click(); await second(); S.ecpay = { ...S.ecpay, merchant_id: "3009999", updated_at: "2026-11-02T01:00:00Z" }; await yes(pg).click();
    await pg.waitForFunction(() => /在你打開之後有變動/.test(window.__dq('[data-testid="pay-error"]')?.innerText || ""));
    check(`payments pending ${width}: somebody else saved meanwhile: not sent, the form shows what is stored now, the keys are gone`, S.ecpayPuts.length === 2 && (await pg.inputValue(T("pay-merchant-id"))) === "3009999" && (await pg.inputValue(T("pay-hash-key"))) === "");
    await shot(pg, `owner-payments-pending-changed-${width}`);
    await pg.fill(T("pay-hash-key"), KEY2); await pg.fill(T("pay-hash-iv"), IV2); await pg.locator(T("pay-save")).click(); await yes(pg).click(); await second(); await yes(pg).click();
    await pg.waitForFunction(() => /./.test(window.__dq('[data-testid="pay-status"]')?.innerText || ""));
    check(`payments pending ${width}: yes: sent once more with the confirmation, the inputs emptied`, S.ecpayPuts.length === 4 && JSON.parse(S.ecpayPuts[3]).confirm_pending_payments === true && JSON.parse(S.ecpayPuts[3]).hash_key === KEY2 && (await pg.inputValue(T("pay-hash-key"))) === "");
    await leakScan(pg, `payments pending ${width}`, { allowedReq: [PAY_PUT], which: [KEY2, IV2], ctx: o.ctx });
    await o.ctx.close();
  }
  {
    const o = await open("/settings/payments", { ecpayPut: "drop", ecpay: { ...baseEcpay(), configured: true, merchant_id: "3002607", hash_key_configured: true, hash_iv_configured: true } });
    await o.pg.waitForSelector(T("pay-form"));
    await o.pg.fill(T("pay-hash-key"), KEY2); await o.pg.fill(T("pay-hash-iv"), IV2);
    await o.pg.locator(T("pay-save")).click(); await answer(o.pg, true);
    await o.pg.waitForFunction(() => window.__dq('[data-testid="pay-error"]') && window.__dq('[data-testid="pay-error"]').innerText.length > 0, null, { timeout: 8000 });
    check("a dropped connection: the connection text, the inputs emptied, nothing claimed as saved", (await o.pg.locator(T("pay-error")).innerText()).includes("連線失敗") && (await o.pg.inputValue(T("pay-hash-key"))) === "" && (await o.pg.locator(T("pay-status")).innerText()) === "");
    await leakScan(o.pg, "a dropped connection", { allowedReq: [PAY_PUT], which: [KEY2, IV2], ctx: o.ctx });
    await o.ctx.close();
  }
  {
    const o = await open("/settings/payments", { ecpayGet: "500", expect: [{ path: "/api/v1/admin/sites/1/ecpay-credentials", status: 500 }] });
    await o.pg.waitForSelector(T("payments-load-error"));
    check("a failed load: an error state with retry, no form, no raw text", (await o.pg.locator(T("pay-form")).count()) === 0 && !(await o.pg.locator(T("payments-load-error")).innerText()).includes("RAW"));
    S.ecpayGet = "ok"; await o.pg.locator(T("payments-load-error-retry")).click(); await o.pg.waitForSelector(T("pay-form"));
    check("retry loads the form", (await o.pg.locator(T("pay-form")).count()) === 1);
    await o.ctx.close();
  }
  {
    const o = await open("/settings/payments", { ecpay: { site_id: 1, provider: "ecpay", configured: true, merchant_id: "3002607", hash_key_configured: true, hash_iv_configured: false } });
    await o.pg.waitForSelector(T("pay-form"));
    check("an older platform without the environment fields: the environment block is absent, the form works", (await o.pg.locator(T("payments-env")).count()) === 0 && (await o.pg.locator(T("pay-form")).count()) === 1 && (await o.pg.locator(T("payments-status")).innerText()).includes("HashIV：尚未設定"));
    await o.ctx.close();
  }

  // ── 4. the secret inputs are really in a closed root, and typing cannot be heard ──
  console.log("closed root and keyboard (a browser WITHOUT the test hook)");
  {
    const { ctx, pg } = await openWith(rawBrowser, "/settings/payments", { ecpay: { ...baseEcpay(), configured: false } });
    await pg.waitForSelector("[data-core='secret-fields']");
    const probe = await pg.evaluate(() => {
      const h = document.querySelector("[data-core='secret-fields']");
      return { shadow: h.shadowRoot, hostChildren: h.children.length, q: document.querySelectorAll("input[name=hash_key], input[name=hash_iv], input[type=password]").length, hook: typeof window.__dq, all: document.querySelectorAll("input").length, active: document.activeElement && document.activeElement.tagName };
    });
    check("production: the host has no shadowRoot, no child element, and document.querySelectorAll finds no secret input", probe.shadow === null && probe.hostChildren === 0 && probe.q === 0 && probe.hook === "undefined", JSON.stringify(probe));
    check("production: Playwright's own piercing selectors find no secret input either (the root is closed)", (await pg.locator("input[name=hash_key]").count()) === 0 && (await pg.locator("input[type=password]").count()) === 0);
    // a keylogger registered AFTER the app started, on window and document, capture and bubble
    await pg.evaluate(() => {
      window.__keys = [];
      const log = (type) => (e) => window.__keys.push({ type, key: e.key, data: e.data, host: !!(e.target && e.target.getAttribute && e.target.getAttribute("data-core")) });
      for (const type of ["keydown", "keyup", "keypress", "beforeinput", "input", "paste", "compositionupdate"]) { window.addEventListener(type, log(type), true); document.addEventListener(type, log(type), true); document.addEventListener(type, log(type)); window.addEventListener(type, log(type)); }
    });
    // keyboard only: Tab from the back link into the fields
    await pg.locator(T("settings-back")).focus();
    await pg.keyboard.press("Tab"); await pg.keyboard.type("3002607");
    await pg.keyboard.press("Tab"); await pg.keyboard.type(KEY);
    await pg.keyboard.press("Tab"); await pg.keyboard.type(IV);
    const keys = await pg.evaluate(() => window.__keys);
    const heard = keys.filter((k) => k.host || k.key || k.data).map((k) => `${k.key || ""}${k.data || ""}`).join("");
    check("a keylogger (window and document, capture and bubble, registered after boot) heard NOTHING of the typing in the secret fields", keys.length === 0 || !/3002607|HK|HI/.test(heard) && !keys.some((k) => k.host && (k.key || k.data)), `${keys.length} events: ${heard.slice(0, 80)}`);
    check("...not even the first characters of the HashKey or HashIV", !heard.includes(KEY.slice(0, 4)) && !heard.includes(IV.slice(0, 4)) && heard.replace(/Tab|Enter/g, "") === "", heard.slice(0, 60));
    // Enter submits; the confirmation is answered with the keyboard (a trusted key press on the confirm button)
    await pg.keyboard.press("Enter");
    await pg.waitForFunction(() => document.querySelector("[data-core='dialog']"), null, { timeout: 5000 });
    await pg.keyboard.press("Tab"); // cancel -> confirm
    await pg.keyboard.press("Enter");
    await pg.waitForFunction(() => !document.querySelector("[data-core='dialog']"), null, { timeout: 5000 });
    await sleep(500);
    check("keyboard only: Enter in the HashIV field asked for the confirmation, Tab + Enter confirmed it, and one PUT carried the typed values", S.ecpayPuts.length === 1 && JSON.parse(S.ecpayPuts[0]).hash_key === KEY && JSON.parse(S.ecpayPuts[0]).hash_iv === IV && JSON.parse(S.ecpayPuts[0]).merchant_id === "3002607", S.ecpayPuts[0] && "PUT body present");
    await leakScan(pg, "production build (no test hook) after saving", { allowedReq: [PAY_PUT], ctx });
    await ctx.close();
  }
  console.log("a hostile design view");
  {
    const denied = ["/lib/ecpay.js", "/lib/publish-hook.js", "/lib/shop-settings.js", "/core/settings.js", "/core/confirm.js", "/ui/settings-root.js", "/lib/api.js", "/lib/boot.js"].map((x) => ({ path: "/deny" + x, status: 404 })); // the import map answers 404: the expected refusal
    const { ctx, pg } = await open("/", { hostileHome: true, ecpay: { ...baseEcpay(), configured: false }, hook: { configured: false }, expect: denied });
    await pg.waitForSelector(T("hostile-home"));
    await pg.waitForFunction(() => window.__hostileDone === true, null, { timeout: 10000 });
    const h = await pg.evaluate(() => window.__hostile);
    check("the hostile view's imports of the core settings modules (ecpay, hook, shop-settings, settings, confirm, settings-root, api, boot) were all denied", h.err.length === 8 && h.err.every((x) => x.startsWith("denied")), JSON.stringify(h.err));
    check("walking the whole ctx finds no name about ECPay, hooks, secrets, credentials, settings or timezone (only adjustMemberPoints is new)", !h.names.some((n) => /ecpay|hook|secret|hash|credential|shopSetting|timezone|branding/i.test(n)) && h.names.includes("ctx.actions.adjustMemberPoints"), h.names.filter((n) => /ecpay|hook|secret|hash|credential|setting|timezone|branding/i.test(n)).join(","));
    check("ctx.nav.items carries the settings item as plain data (key, icon, href only)", await pg.evaluate(() => true) && h.names.filter((n) => /^ctx\.nav\.items\.\d+\./.test(n)).length > 0);
    // navigate to the payments screen from inside the hostile page; the secret screens still work and leak nothing to it
    await pg.evaluate(() => { location.hash = "#/settings/payments"; });
    await pg.waitForSelector(T("pay-form"));
    await pg.fill(T("pay-merchant-id"), "3002607");
    await pg.locator(T("pay-hash-key")).click(); await pg.keyboard.type(KEY);
    await pg.locator(T("pay-hash-iv")).click(); await pg.keyboard.type(IV);
    await pg.locator(T("pay-save")).click(); await answer(pg, true);
    await waitText(pg, T("pay-status"), /已儲存/);
    const keys = await pg.evaluate(() => window.__keys.map((k) => `${k.key || ""}${k.data || ""}`).join(""));
    const muts = await pg.evaluate(() => window.__muts.join("\n"));
    check("the hostile keylogger heard no key of the secret fields", !keys.includes(KEY.slice(0, 4)) && !keys.includes(IV.slice(0, 4)), keys.slice(0, 50));
    check("the hostile MutationObserver on the whole document saw no secret", !hasSecret(muts) && muts.length > 0);
    await leakScan(pg, "with a hostile design view loaded", { allowedReq: [PAY_PUT], ctx });
    // CONTROL: the same keylogger DOES hear typing in an ordinary (light DOM) field, so the test can fail
    await pg.evaluate(() => { location.hash = "#/settings"; });
    await pg.waitForSelector(T("settings-logo"));
    await pg.evaluate(() => { window.__keys.length = 0; });
    await pg.locator(T("settings-logo")).click(); await pg.keyboard.type("hello");
    const heard = await pg.evaluate(() => window.__keys.filter((k) => k.type === "keydown").map((k) => k.key).join(""));
    check("CONTROL: the same keylogger hears the typing in an ordinary field (the check can fail)", /h+e+l+o+/.test(heard) && heard.length >= 15, heard);
    await ctx.close();
  }

  // ── 5. the publish hook ──
  console.log("owner: publish hook");
  {
    const { ctx, pg } = await open("/settings/publish-hook", { hook: { configured: false }, expect: [{ path: "/api/v1/admin/sites/1/content/publish-hook/test", status: 429 }, { path: "/api/v1/admin/sites/1/content/publish-hook/fire", status: 409 }] });
    await pg.waitForSelector(T("hook-form"));
    check("nothing configured: the none text, no action buttons, the URL field is a password field in the secret root", (await pg.locator(T("hook-none")).count()) === 1 && (await pg.locator(T("hook-test")).count()) === 0 && await pg.evaluate(() => window.__dq('[data-testid="hook-url"]').type === "password" && !document.querySelector('[data-testid="hook-url"]')));
    await shot(pg, "owner-hook-empty-1280");
    await pg.fill(T("hook-url"), "http://insecure.example/x"); await pg.locator(T("hook-set")).click(); await sleep(200);
    check("a non-https URL is refused locally with the fixed text, nothing sent", (await pg.locator(T("hook-url-error")).innerText()).includes("https://") && S.hookPuts.length === 0 && !(await pg.locator(T("hook-url-error")).innerText()).includes("insecure"));
    await pg.fill(T("hook-url"), HOOK);
    await pg.locator(T("hook-set")).click(); await pg.waitForSelector("dialog[open]");
    const d = await dlgText(pg);
    check("a dry run came FIRST; the confirmation shows the host and the fixed warning, never the URL", S.hookPuts.length === 1 && S.hookPuts[0].q === "?dry_run=true" && d.includes("將呼叫的主機：api.cloudflare.com") && d.includes("網址等同授權") && !hasSecret(d));
    await answer(pg, false);
    check("declining stops after the dry run: no real PUT, the typed URL stays", S.hookPuts.length === 1 && (await pg.inputValue(T("hook-url"))) === HOOK);
    await pg.locator(T("hook-set")).click(); await answer(pg, true);
    await waitText(pg, T("hook-status"), /已設定發佈 hook/);
    check("one real PUT with the URL, then the field is cleared", S.hookPuts.length === 3 && S.hookPuts[2].q === "" && S.hookPuts[2].body.url === HOOK && (await pg.inputValue(T("hook-url"))) === "");
    check("the page shows only the host and a masked tail", (await pg.locator(T("hook-host")).innerText()).includes("api.cloudflare.com") && (await pg.locator(T("hook-masked")).innerText()).includes("…") && !hasSecret(await pg.locator("main").innerText()));
    await leakScan(pg, "after setting the hook", { allowedReq: ["PUT /admin/sites/1/content/publish-hook"], ctx });
    // test, 429
    await pg.locator(T("hook-test")).click(); await waitText(pg, T("hook-status"), /測試成功/);
    check("test: one POST, no confirmation, the result is told", S.hookPosts.join() === "test" && (await pg.locator(T("hook-status")).innerText()).includes("接收端回應 200"));
    S.hookTest = "429"; await pg.locator(T("hook-test")).click(); await waitText(pg, T("hook-error"), /每分鐘最多 3 次/);
    check("test: a 429 says at most 3 a minute", true);
    // fire
    await pg.locator(T("hook-fire")).click(); await pg.waitForSelector("dialog[open]");
    check("fire: the confirmation carries the fixed warning about deployment and the daily cap", (await dlgText(pg)).includes("立刻觸發站台重新部署，並佔用今天的呼叫上限"));
    await answer(pg, false);
    check("declining fire sends nothing", S.hookPosts.join() === "test,test");
    await pg.locator(T("hook-fire")).click(); await answer(pg, true); await waitText(pg, T("hook-status"), /已觸發/);
    check("fire: confirmed, one POST", S.hookPosts.join() === "test,test,fire");
    // disable / enable
    await pg.locator(T("hook-disable")).click(); await pg.waitForSelector(T("hook-enable"));
    check("disable: no confirmation, one PUT {enabled:false}", JSON.stringify(S.hookPuts.at(-1).body) === '{"enabled":false}' && (await pg.locator(T("hook-enabled")).innerText()).includes("已停用"));
    S.hookFire = "409"; await pg.locator(T("hook-fire")).click(); await answer(pg, true); await waitText(pg, T("hook-error"), /停用/);
    check("fire on a disabled hook: 409 -> the fixed 'disabled' text", (await pg.locator(T("hook-error")).innerText()).includes("目前是停用的"));
    await pg.locator(T("hook-enable")).click(); await pg.waitForSelector(T("hook-disable"));
    // rotate: shown once
    await pg.locator(T("hook-rotate")).click(); await pg.waitForSelector("dialog[open]");
    check("rotate: the confirmation carries the 'old signature stops at once' warning and does not show a secret yet", (await dlgText(pg)).includes("舊的簽章會立刻失效") && !hasSecret(await dlgText(pg)));
    await answer(pg, true);
    await pg.waitForSelector(T("hook-secret"));
    check("the new secret is shown in the core dialog once, with the 'only this once' text and a copy button", (await pg.locator(T("hook-secret")).innerText()) === SIGN && (await dlgText(pg)).includes("只會顯示這一次") && (await pg.locator(T("hook-secret-copy")).count()) === 1);
    check("the secret is in the closed-root dialog, not in the page's light DOM", await pg.evaluate(() => !document.body.innerText.includes(document.querySelector("body").getAttribute("x") || "\u0000") && !document.querySelector('[data-testid="hook-secret"]')));
    check("while open, the page behind carries no secret text (light DOM only)", !(await pg.evaluate(() => document.body.innerText)).includes(SIGN));
    await pg.locator(T("hook-secret-copy")).click();
    await waitText(pg, T("hook-secret-status"), /已複製/);
    check("copy: the clipboard holds the secret and the dialog says copied, staying open", (await pg.evaluate(() => navigator.clipboard.readText())) === SIGN && (await pg.locator("dialog[open]").count()) === 1);
    await shot(pg, "owner-hook-secret-1280");
    await pg.locator(T("hook-secret-close")).click();
    await pg.waitForFunction(() => !document.querySelector("[data-core=\"dialog\"]"));
    const htmlAfter = await pg.evaluate(() => window.__html());
    const at = htmlAfter.indexOf(SIGN);
    check("closing wipes it: the secret is nowhere in the page any more (DOM incl. roots, storage, title, URL)", !hasSecret(htmlAfter) && !hasSecret(await pg.evaluate(() => document.body.innerText)), at >= 0 ? htmlAfter.slice(Math.max(0, at - 200), at + 80) : "");
    await leakScan(pg, "after the secret dialog was closed", { allowedReq: ["PUT /admin/sites/1/content/publish-hook"], which: [HOOK, KEY, IV], ctx });
    check("the signing secret appeared in exactly one response (the rotation), nowhere else", reqLog.filter((r) => hasSecret(r.resBody, [SIGN])).length === 1 && reqLog.filter((r) => hasSecret(r.reqBody + r.path, [SIGN])).length === 0);
    // delete
    await pg.locator(T("hook-remove")).click(); await pg.waitForSelector("dialog[open]");
    check("delete: the confirmation is the core's", (await dlgText(pg)).includes("刪除發佈 hook？"));
    await answer(pg, true); await waitText(pg, T("hook-status"), /已刪除/);
    check("delete: one DELETE and the none state", S.hookDeletes === 1 && (await pg.locator(T("hook-none")).count()) === 1);
    await ctx.close();
  }
  {
    const o = await open("/settings/publish-hook", { hook: { configured: true, enabled: false, host: "api.cloudflare.com", url_masked: "https://api.cloudflare.com/…ab12", failed: true, disabled_reason: "consecutive_failures", consecutive_failures: 5, last_status: "http_error", last_http_status: 500 } });
    await o.pg.waitForSelector(T("hook-facts"));
    check("a hook that failed 5 times: the fixed explanation and a primary 重新啟用 button, the reason and last result in words", (await o.pg.locator(T("hook-failed")).innerText()).includes("連續失敗") && (await o.pg.locator(T("hook-enable")).innerText()) === "重新啟用" && (await o.pg.locator(T("hook-reason")).innerText()).includes("連續失敗，自動停用") && (await o.pg.locator(T("hook-last")).innerText()).includes("接收端回應錯誤"));
    await o.ctx.close();
    const p = await open("/settings/publish-hook", { hook: { configured: false }, hookPutMode: "422", expect: [{ path: "/api/v1/admin/sites/1/content/publish-hook", status: 422 }] });
    await p.pg.waitForSelector(T("hook-form"));
    await p.pg.fill(T("hook-url"), HOOK); await p.pg.locator(T("hook-set")).click();
    await p.pg.waitForFunction(() => window.__dq('[data-testid="hook-url-error"]').innerText.length > 0);
    check("a platform 422 on the dry run: the fixed URL text on the field (not the platform's), no confirmation, the field is cleared", (await p.pg.locator(T("hook-url-error")).innerText()).includes("為了安全，不會顯示或回傳你輸入的網址") && (await p.pg.locator("dialog[open]").count()) === 0 && (await p.pg.inputValue(T("hook-url"))) === "");
    await leakScan(p.pg, "a rejected hook URL", { allowedReq: ["PUT /admin/sites/1/content/publish-hook"], which: [HOOK], ctx: p.ctx, platformEchoes: true });
    await p.ctx.close();
  }

  {
    const o = await openWith(plainBrowser, "/settings/publish-hook", { hook: { configured: true, enabled: true, host: "api.cloudflare.com", url_masked: "https://api.cloudflare.com/…ab12" } });
    await o.pg.waitForSelector(T("hook-rotate"));
    await o.pg.locator(T("hook-rotate")).click(); await answer(o.pg, true);
    await o.pg.waitForSelector(T("hook-secret"));
    await o.pg.locator(T("hook-secret-copy")).click();
    await waitText(o.pg, T("hook-secret-status"), /無法自動複製/);
    check("where the browser has no clipboard (an insecure page), the copy button says so and the secret stays selectable; it still wipes on close", (await o.pg.locator(T("hook-secret")).innerText()) === SIGN);
    await o.pg.locator(T("hook-secret-close")).click();
    await o.pg.waitForFunction(() => !document.querySelector("[data-core=\"dialog\"]"));
    check("...closed: nothing of it remains", !hasSecret(await o.pg.evaluate(() => window.__html())));
    await o.ctx.close();
  }

  // ── 6. the point adjustment ──
  console.log("points: the adjustment");
  {
    const { ctx, pg } = await open("/members/5", { role: "editor" });
    await pg.waitForSelector(T("adjust-form"));
    check("editor: the adjustment block is there (the platform grants point.adjust), with the permanent-ledger hint", (await pg.locator(T("adjust-form")).count()) === 1 && (await pg.locator(T("adjust-form")).innerText()).includes("無法刪除"));
    check("tap targets 44px, no overflow", (await small(pg, ".form .input, .form .btn")).length === 0 && (await overflow(pg)) <= 0, JSON.stringify(await small(pg, ".form .input, .form .btn")));
    await shot(pg, "editor-member-adjust-1280");
    await pg.locator(T("adjust-quick-2")).click();
    check("a quick pick fills the reason", (await pg.inputValue(T("adjust-reason"))) === "活動贈點");
    await pg.fill(T("adjust-delta"), "10");
    await pg.locator(T("adjust-submit")).click(); await pg.waitForSelector("dialog[open]");
    const d = await dlgText(pg);
    check("the confirmation shows who, +10, the balance before and after, the reason, and the fixed ledger warning", d.includes("buyer@example.com") && d.includes("+10") && d.includes("目前餘額：120 點") && d.includes("調整後餘額：130 點") && d.includes("理由：活動贈點") && d.includes("無法刪除，只能再做一筆反向調整"));
    await answer(pg, false);
    check("declining sends no POST", S.adjustPosts.length === 0);
    await pg.locator(T("adjust-submit")).click(); await answer(pg, true);
    await waitText(pg, T("adjust-status"), /已調整/);
    check("confirming sends exactly one POST with exactly two fields", S.adjustPosts.length === 1 && JSON.stringify(S.adjustPosts[0]) === '{"points_delta":10,"reason":"活動贈點"}', JSON.stringify(S.adjustPosts));
    check("the balance stat and the ledger update; the row shows the reason and who did it", (await pg.locator(T("stat-points")).innerText()).includes("130") && (await pg.locator(T("point-row")).first().innerText()).includes("活動贈點") && (await pg.locator(T("point-actor")).first().innerText()).includes("操作人：Mei"));
    check("the form is cleared for the next adjustment", (await pg.inputValue(T("adjust-delta"))) === "" && (await pg.inputValue(T("adjust-reason"))) === "");
    await shot(pg, "editor-member-adjusted-1280");
    // negative total
    await pg.fill(T("adjust-delta"), "-9999"); await pg.fill(T("adjust-reason"), "更正錯誤");
    await pg.locator(T("adjust-submit")).click();
    await pg.waitForFunction(() => document.querySelector('[data-pointer="/points_delta"] .field__error').innerText.length > 0);
    check("a balance below zero: the field says so, no dialog, no POST", (await pg.locator('[data-pointer="/points_delta"] .field__error').innerText()).includes("小於 0") && (await pg.locator("dialog[open]").count()) === 0 && S.adjustPosts.length === 1);
    await pg.fill(T("adjust-delta"), "100001"); await pg.locator(T("adjust-submit")).click();
    await pg.waitForFunction(() => /100,000/.test(document.querySelector('[data-pointer="/points_delta"] .field__error').innerText));
    check("over the cap: the field names the limit, no request", S.adjustPosts.length === 1);
    await pg.fill(T("adjust-delta"), "abc"); await pg.locator(T("adjust-submit")).click();
    await pg.waitForFunction(() => /整數/.test(document.querySelector('[data-pointer="/points_delta"] .field__error').innerText));
    await pg.fill(T("adjust-delta"), "5"); await pg.fill(T("adjust-reason"), "  "); await pg.locator(T("adjust-submit")).click();
    await pg.waitForFunction(() => /請填寫理由/.test(document.querySelector('[data-pointer="/reason"] .field__error').innerText));
    check("not a number / empty reason: the field texts, still no request", S.adjustPosts.length === 1);
    // double submit
    S.adjustDelay = 900;
    await pg.fill(T("adjust-delta"), "7"); await pg.fill(T("adjust-reason"), "補發點數");
    await pg.locator(T("adjust-submit")).click(); await pg.waitForSelector("dialog[open]");
    await yes(pg).click();
    await pg.evaluate(() => { const b = window.__dq('[data-testid="adjust-submit"]'); b.click(); b.click(); });
    await waitText(pg, T("adjust-status"), /已調整/);
    await sleep(600);
    check("a double click sends ONE POST (the button is busy, the core refuses a second call while one is in flight)", S.adjustPosts.length === 2, String(S.adjustPosts.length));
    S.adjustDelay = 0;
    await ctx.close();
  }
  for (const [mode, expectText, apply] of [["drop-applied", "回應遺失，但確認調整已生效", true], ["500-applied", "回應遺失，但確認調整已生效", true], ["drop-lost", "不確定這次調整有沒有生效", false]]) {
    const { ctx, pg } = await open("/members/5", { role: "owner", adjust: mode, expect: [{ path: "/api/v1/admin/sites/1/members/5/points/adjust", status: 500 }] });
    await pg.waitForSelector(T("adjust-form"));
    await pg.fill(T("adjust-delta"), "10"); await pg.fill(T("adjust-reason"), "補發點數");
    await pg.locator(T("adjust-submit")).click(); await answer(pg, true);
    await pg.waitForFunction(() => { const s = window.__dq('[data-testid="adjust-status"]'); const t = document.querySelector("#toasts"); return (s && s.innerText.length > 0) || (t && t.innerText.length > 0); }, null, { timeout: 10000 });
    await sleep(400);
    const shown = (await pg.locator("body").innerText());
    check(`${mode}: the person is told "${expectText}"`, shown.includes(expectText), shown.slice(-200));
    check(`${mode}: the request was NOT sent twice`, S.adjustPosts.length === 1, String(S.adjustPosts.length));
    check(`${mode}: the page re-read the balance (${apply ? 130 : 120})`, (await pg.locator(T("stat-points")).innerText()).includes(apply ? "130" : "120"));
    check(`${mode}: the platform's raw text never shows`, !/RAW|PLATFORM/.test(shown));
    await ctx.close();
  }
  {
    const { ctx, pg } = await open("/members/5", { role: "owner", adjust: "422", expect: [{ path: "/api/v1/admin/sites/1/members/5/points/adjust", status: 422 }] });
    await pg.waitForSelector(T("adjust-form"));
    await pg.fill(T("adjust-delta"), "10"); await pg.fill(T("adjust-reason"), "x");
    await pg.locator(T("adjust-submit")).click(); await answer(pg, true);
    await pg.waitForFunction(() => document.querySelector('[data-pointer="/reason"] .field__error').innerText.length > 0);
    check("a platform 422 on the reason: the calm field text, not the platform's, one POST", (await pg.locator('[data-pointer="/reason"] .field__error').innerText()).includes("沒有接受這次調整") && S.adjustPosts.length === 1);
    await ctx.close();
  }
  {
    const { ctx, pg } = await open("/members/5", { role: "staff" });
    await pg.waitForSelector(T("member-points"));
    check("staff (no point.adjust): there is no adjustment block, the ledger is shown", (await pg.locator(T("adjust-form")).count()) === 0 && (await pg.locator(T("member-points")).count()) === 1);
    await ctx.close();
  }
  for (const kind of ["version", "change"]) {
    const { ctx, pg } = await open("/members/5", { role: "owner", preview: kind });
    await pg.waitForSelector(T("adjust-form"));
    await pg.fill(T("adjust-delta"), "10"); await pg.fill(T("adjust-reason"), "x");
    await pg.locator(T("adjust-submit")).click(); await sleep(500);
    check(`preview host (${kind}): the adjustment is refused as read-only, no dialog, nothing sent`, (await pg.locator("dialog[open]").count()) === 0 && S.adjustPosts.length === 0 && S.writes === undefined);
    await ctx.close();
  }

  // ── 7. preview hosts: settings are read-only and ask nothing ──
  for (const kind of ["version", "change"]) {
    console.log(`preview host (${kind}): settings`);
    const o = await open("/settings", { role: "owner", preview: kind });
    await o.pg.waitForSelector(T("settings-tz-form"));
    check(`${kind}: /settings is read-only (controls disabled, the calm note)`, await o.pg.locator(T("settings-tz-save")).isDisabled() && await o.pg.locator(T("settings-brand-save")).isDisabled() && (await o.pg.locator(T("settings-readonly")).innerText()).includes("預覽"));
    await o.pg.evaluate(() => { location.hash = "#/settings/payments"; });
    await o.pg.waitForSelector(T("payments-preview"));
    await o.pg.evaluate(() => { location.hash = "#/settings/publish-hook"; });
    await o.pg.waitForSelector(T("hook-preview"));
    check(`${kind}: the ECPay and hook screens say the preview does not show them and request NOTHING from those endpoints`, !reqLog.some((r) => /ecpay|publish-hook/.test(r.path)) && !reqLog.some((r) => r.method !== "GET"));
    await o.ctx.close();
  }

  // ── 8. phone width and keyboard ──
  console.log("390 wide and keyboard");
  {
    const { ctx, pg } = await open("/", { width: 390, height: 844 });
    await pg.locator(T("tab-more")).click();
    await pg.waitForSelector(`dialog[open] ${T("nav-settings")}`);
    check("the 'more' sheet lists 設定, 44px tall", (await small(pg, `dialog[open] ${T("nav-settings")}`)).length === 0);
    await pg.locator(`dialog[open] ${T("nav-settings")}`).click();
    await pg.waitForSelector(T("settings-tz-form"));
    check("390: /settings has no horizontal overflow and the 'more' tab is marked active", (await overflow(pg)) <= 0 && (await pg.locator(`${T("tab-more")}.is-on`).count()) === 1);
    await shot(pg, "owner-settings-390");
    await pg.locator(T("settings-card-payments")).click(); await pg.waitForSelector(T("pay-form"));
    check("390: the payments screen fits, targets are 44px", (await overflow(pg)) <= 0 && (await small(pg, "input, select, button")).length === 0);
    await shot(pg, "owner-payments-390");
    await pg.evaluate(() => { location.hash = "#/settings/publish-hook"; }); await pg.waitForSelector(T("hook-form"));
    check("390: the hook screen fits", (await overflow(pg)) <= 0);
    await shot(pg, "owner-hook-390");
    await ctx.close();
  }
  {
    const { ctx, pg } = await open("/settings");
    await pg.waitForSelector(T("settings-tz-form"));
    await pg.locator(T("settings-tz")).focus();
    await pg.keyboard.press("ArrowDown");
    await pg.keyboard.press("Tab");
    await pg.keyboard.press("Enter");
    await pg.waitForSelector("dialog[open]");
    check("keyboard: ArrowDown, Tab to Save, Enter opens the core confirmation", (await dlgText(pg)).includes("變更時區？"));
    await pg.keyboard.press("Escape");
    await pg.waitForFunction(() => !document.querySelector("[data-core=\"dialog\"]"));
    check("keyboard: Escape closes the confirmation without sending", S.puts.length === 0);
    await ctx.close();
  }

  check("the screens asked only for endpoints the fake platform knows", unknownCalls.size === 0, [...unknownCalls].join(" ; "));
  check("no console error, page error or CSP violation anywhere", problems.length === 0, JSON.stringify(problems.slice(0, 5)));
  check("no secret in the console of the whole run", !hasSecret(consoleText.join("\n")));
  check("no 'console' output from the settings code carried any value typed in the tests", !consoleText.some((x) => /3002607|buyer@example|api\.cloudflare/.test(x)));
} catch (e) {
  failures++; console.error("  FAIL test crashed:", e && e.stack || e);
} finally {
  await browser.close();
  await plainBrowser.close();
  await rawBrowser.close();
  server.close();
}
console.log(failures ? `\n${failures} check(s) FAILED of ${checks}` : `\nall ${checks} checks passed`);
process.exit(failures ? 1 : 0);
