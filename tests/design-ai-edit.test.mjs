// v0.12.0, D36: the merchant AI edit UI (submit page, confirm dialog, polling, same-origin proxy). Pins: the decision is recorded, the two new ctx names (and ONLY those) exist in
// public-api.json and the docs, the submit page is core-owned (no route id, no copy key), the confirm has no fixed warning, the nginx location `^~ /ai-edit/` proxies exactly one
// path and one method without changing the CSP, the new start-up check, the default and mirrored design files, the changelog and the e2e coverage. Template-only.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { TEMPLATE } from './helpers.mjs';

const f = (p) => readFileSync(path.join(TEMPLATE, p), 'utf8').replace(/\r\n/g, '\n');
const DEPLOY = path.join(TEMPLATE, 'admin', 'deploy');
const tpl = f('admin/deploy/nginx.conf.template');
const ENV = { ADMIN_IMG_ORIGIN: 'https://img.example.com', ADMIN_UPLOAD_ORIGIN: 'https://u.example.com', ADMIN_SITE_ORIGIN: 'https://www.example.com', ADMIN_RESOLVER: '10.0.0.2', ADMIN_AI_EDIT_ORIGIN: 'http://ai-edit:8787' };
const render = (env = ENV) => tpl.replace(/\$\{([A-Z_]+)\}/g, (m, n) => (n in env ? env[n] : m));
const strip = (t) => t.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
function location(conf, head) {
  const i = conf.indexOf(`location ${head} {`);
  assert.ok(i >= 0, `location ${head} missing`);
  let depth = 0, j = conf.indexOf('{', i);
  const start = j;
  for (; j < conf.length; j++) { if (conf[j] === '{') depth++; else if (conf[j] === '}' && --depth === 0) break; }
  return conf.slice(start + 1, j);
}
const sh = spawnSync('sh', ['-c', 'true']);
const skip = sh.error ? 'no sh on this machine' : false;

describe('the same-origin AI edit proxy (nginx.conf.template, deploy/)', () => {
  const conf = strip(render());
  const b = location(conf, '^~ /ai-edit/');
  test('ONE method and ONE path: POST /ai-edit/v1/shops/<number>/design-requests, anything else is refused here', () => {
    assert.match(b, /limit_except POST \{\s*deny all;\s*\}/);
    assert.match(b, /if \(\$uri !~ "\^\/ai-edit\/v1\/shops\/\[0-9\]\+\/design-requests\$"\) \{ return 404; \}/);
    assert.match(b, /client_max_body_size 40k;/);
  });
  test('the bearer token and the Idempotency-Key go through; cookies and the Cloudflare Access identity do not', () => {
    for (const h of ['Cookie', 'Cf-Access-Jwt-Assertion', 'Cf-Access-Authenticated-User-Email', 'CF_Authorization', 'X-Preview-Token']) assert.match(b, new RegExp(`proxy_set_header ${h} "";`), h);
    assert.doesNotMatch(b, /proxy_set_header Authorization|proxy_set_header Idempotency-Key|proxy_pass_request_headers off/, 'forwarded by default; blanking them would break the intake');
    assert.doesNotMatch(b, /proxy_pass_header|proxy_set_header Cookie \$/);
  });
  test('nothing of the upstream leaks back (cookies, its own CSP, HSTS, caching, CORS); no redirects; short timeouts; all security headers repeated', () => {
    for (const h of ['Set-Cookie', 'Content-Security-Policy', 'Strict-Transport-Security', 'Cache-Control', 'Access-Control-Allow-Origin']) assert.match(b, new RegExp(`proxy_hide_header ${h};`), h);
    assert.match(b, /proxy_redirect off;/);
    assert.match(b, /proxy_connect_timeout 3s;/);
    assert.match(b, /proxy_read_timeout 20s;/);
    const names = [...b.matchAll(/add_header\s+([A-Za-z-]+)\s/g)].map((m) => m[1]);
    for (const h of ['Content-Security-Policy', 'Referrer-Policy', 'X-Robots-Tag', 'X-Content-Type-Options', 'X-Frame-Options', 'Strict-Transport-Security', 'Permissions-Policy', 'Cross-Origin-Opener-Policy', 'Cross-Origin-Resource-Policy', 'Cache-Control']) assert.ok(names.includes(h), h);
    assert.match(b, /add_header Cache-Control "no-store" always;/);
  });
  test('the upstream is a variable (resolved per request: the admin starts without it), the /ai-edit prefix is stripped, and it is a ^~ prefix location the dot-file regex cannot take', () => {
    assert.match(b, /resolver 10\.0\.0\.2 valid=30s ipv6=off;/);
    assert.match(b, /set \$ai_edit_upstream "http:\/\/ai-edit:8787";/);
    assert.match(b, /rewrite \^\/ai-edit\/\(\.\*\)\$ \/\$1 break;/);
    assert.match(b, /proxy_pass \$ai_edit_upstream;/);
    assert.equal((conf.match(/location [^{]*ai-edit[^{]*\{/g) || []).length, 1, 'exactly one ai-edit location');
    assert.ok(conf.indexOf('location ^~ /ai-edit/') < conf.indexOf('location / {'), 'before the catch-all');
  });
  test('the client address is OVERWRITTEN with what nginx sees (X-Forwarded-For and X-Real-IP = $remote_addr), never appended, so a client cannot spoof it', () => {
    assert.ok(b.includes('proxy_set_header X-Forwarded-For $remote_addr;'));
    assert.ok(b.includes('proxy_set_header X-Real-IP $remote_addr;'));
    assert.ok(!b.includes('proxy_add_x_forwarded_for'));
    assert.ok(/AIEDIT_TRUST_PROXY/.test(tpl) && /X-Real-IP/.test(f('admin/README.md')), 'documented');
  });
  test('the draft of the submit page is keyed by shop AND person and cleared with the session; the privacy notice says the text goes to an AI service', async () => {
    assert.ok(f('admin/lib/design-intake.js').includes('export function clearDraft()'));
    const s = f('admin/lib/session.js');
    assert.equal(s.split('clearDraft();').length - 1, 2, 'sign-in / session load AND clearSession');
    assert.ok(f('admin/core/design-compose.js').includes('draftGet(S(), U())'));
    const { CORE_TEXT } = await import('../admin/lib/fixed-text.js');
    assert.match(CORE_TEXT['dc.privacy'], /交給 AI 服務處理/);
  });
  test('NO CSP change: connect-src stays self + the upload origin in every header, and the orchestrator origin is nowhere in a header', () => {
    const csps = [...conf.matchAll(/Content-Security-Policy "([^"]+)"/g)].map((m) => m[1]).filter((c) => c.includes('connect-src'));
    assert.equal(csps.length, 2);
    for (const c of csps) { assert.match(c, /connect-src 'self' https:\/\/u\.example\.com;/); assert.ok(!c.includes('ai-edit'), c); }
    assert.ok(!/ai-edit/.test(f('scripts/headers.core.txt')) && !/ai-edit/.test(f('public/_headers')), 'the storefront CSP is untouched');
  });
  test('every variable is substituted; the template needs ADMIN_AI_EDIT_ORIGIN only through its default (deploy/ai-edit-origin.envsh)', () => {
    assert.doesNotMatch(conf, /\$\{ADMIN_/);
    assert.match(tpl, /\$\{ADMIN_AI_EDIT_ORIGIN\}/);
  });
});

describe('start-up checks for ADMIN_AI_EDIT_ORIGIN', () => {
  const run = (env) => spawnSync('sh', [path.join(DEPLOY, 'require-origins.sh')], { env: { PATH: process.env.PATH, ...env }, encoding: 'utf8' });
  const base = { ADMIN_IMG_ORIGIN: ENV.ADMIN_IMG_ORIGIN, ADMIN_UPLOAD_ORIGIN: ENV.ADMIN_UPLOAD_ORIGIN, ADMIN_SITE_ORIGIN: ENV.ADMIN_SITE_ORIGIN };
  test('optional, and when set a plain http origin (https is refused: no TLS settings in the location; it is written into nginx.conf)', { skip }, () => {
    assert.equal(run(base).status, 0, 'unset is fine');
    assert.equal(run({ ...base, ADMIN_AI_EDIT_ORIGIN: 'http://ai-edit:8787' }).status, 0);
    for (const v of ['https://ai-edit.internal.example.com', 'http://a.b/', 'http://a.b/x', 'ftp://a.b', 'http://a.b; return 200', 'http://a.b"', "http://a.b'", 'http://a.b\nx', 'http://a b', 'a.b:8787', 'http://a.b:80:90', 'http://$x', 'http://a.b{x}']) {
      const r = run({ ...base, ADMIN_AI_EDIT_ORIGIN: v });
      assert.notEqual(r.status, 0, `accepted ${JSON.stringify(v)}`);
      assert.match(r.stderr, /ADMIN_AI_EDIT_ORIGIN/);
    }
  });
  test('deploy/ai-edit-origin.envsh gives an unset (or empty) origin a name that never resolves and keeps a set one', { skip }, () => {
    const go = (env) => spawnSync('sh', ['-c', '. "$F"; printf %s "$ADMIN_AI_EDIT_ORIGIN"'], { env: { PATH: process.env.PATH, F: path.join(DEPLOY, 'ai-edit-origin.envsh'), ...env }, encoding: 'utf8' });
    assert.equal(go({}).stdout, 'http://ai-edit.invalid');
    assert.equal(go({ ADMIN_AI_EDIT_ORIGIN: '' }).stdout, 'http://ai-edit.invalid');
    assert.equal(go({ ADMIN_AI_EDIT_ORIGIN: 'http://ai-edit:8787' }).stdout, 'http://ai-edit:8787');
  });
  test('the Dockerfile installs it, and makes the .envsh files executable (the entrypoint sources a .envsh only then)', () => {
    const d = f('admin/deploy/Dockerfile');
    assert.match(d, /COPY deploy\/ai-edit-origin\.envsh \/docker-entrypoint\.d\/08-ai-edit-origin\.envsh/);
    assert.match(d, /RUN chmod \+x [^\n]*05-require-origins\.sh[^\n]*06-resolver\.envsh[^\n]*07-preview-config\.sh[^\n]*08-ai-edit-origin\.envsh/);
  });
});

describe('D36 and the surface', () => {
  test('D36 is recorded first, with the owner approval, the two ctx names, the proxy, the no-warning rule and the core-owned page', () => {
    const lines = f('docs/DECISIONS.md').split('\n');
    const ids = lines.map((l) => /^### (D\d+)\./.exec(l)).filter(Boolean).map((m) => m[1]);
    assert.equal(ids[0], 'D40'); assert.equal(ids[1], 'D39'); assert.equal(ids[2], 'D38'); assert.equal(ids[3], 'D37'); assert.equal(ids[4], 'D36'); assert.equal(ids[5], 'D35');
    const start = lines.findIndex((l) => l.startsWith('### D36.'));
    let end = lines.findIndex((l, i) => i > start && /^##/.test(l)); if (end < 0) end = lines.length;
    const body = lines.slice(start + 1, end).join('\n');
    for (const n of ['2026-12-03', 'owner only', 'design.request', 'design.approve', 'kept as history', '#/design/new', 'core: true', 'ctx.actions.openEscalationConfirm', 'ctx.data.watchDesignRequest', 'location ^~ /ai-edit/', 'ADMIN_AI_EDIT_ORIGIN', 'no CSP change', 'WARNED_CONFIRM_IDS', 'Idempotency-Key', 'admin** site only']) assert.ok(body.includes(n), n);
    assert.match(body.trim(), /\.$/, 'ends with a full stop');
  });
  test('D37 is recorded first and keeps the AI notes rules: shown before approval, read-only, outside the review basis, fixed hint, loopback preview only in the core dialog', () => {
    const lines = f('docs/DECISIONS.md').split('\n');
    const start = lines.findIndex((l) => l.startsWith('### D37.'));
    assert.ok(start > 0);
    let end = lines.findIndex((l, i) => i > start && /^##/.test(l)); if (end < 0) end = lines.length;
    const body = lines.slice(start + 1, end).join('\n');
    for (const n of ['2026-12-04', 'ai_notes', 'core-drawn approval dialog', 'before they can approve', 'plain text', 'never alter the review basis', 'ETag, head, candidate', 'default request detail page also shows', 'same pinned panel as the approve button', 'fixed warning and the acknowledgement checkbox', 'dh.notes.hint', 'rv.notes.hint', 'admin/lib/fixed-text.js', 'fails closed', 'dropped with a warning', 'not design-editable', 'loopback preview link', 'only in the core dialog', 'itself is served from a loopback host']) assert.ok(body.includes(n), n);
    assert.match(body.trim(), /\.$/, 'ends with a full stop');
  });
  test('public-api.json: exactly openEscalationConfirm and watchDesignRequest were added; nothing in ctx.ui, ctx.auth or ctx itself; the docs name both', () => {
    const api = JSON.parse(f('admin/lib/public-api.json'));
    assert.ok(api['ctx.actions'].includes('openEscalationConfirm') && api['ctx.data'].includes('watchDesignRequest'));
    assert.ok(!Object.values(api).flat().some((n) => /submitDesignRequest|compose|intake|aiEdit/i.test(n)), 'the submit page is core-owned: no ctx name for it');
    assert.equal(api.ctx.length, 20);
    const doc = f('admin/docs/DESIGN-LAYER.md');
    for (const n of ['openEscalationConfirm(requestId)', 'watchDesignRequest(requestId, {onChange, alive?})', '#/design/new']) assert.ok(doc.includes(n), n);
  });
  test('the submit page is core-owned: route designNew (core, design.request, before /design/:id), not in ROUTE_IDS, no copy key anywhere, drawn only from core files', async () => {
    const { ROUTES } = await import('../admin/core/routes.js');
    const { ROUTE_IDS, WARNED_CONFIRM_IDS } = await import('../admin/lib/design-schema.js');
    const i = ROUTES.findIndex((r) => r.id === 'designNew'), j = ROUTES.findIndex((r) => r.id === 'designRequest');
    assert.ok(i >= 0 && i < j, 'registered, and before /design/:id');
    assert.deepEqual({ p: ROUTES[i].pattern, perm: ROUTES[i].perm, core: ROUTES[i].core }, { p: '/design/new', perm: ['design.request'], core: true });
    assert.ok(!ROUTE_IDS.includes('designNew'));
    for (const file of ['admin/design/copy.js', 'admin/design-defaults/copy.js']) { assert.ok(!/"dc\.|"ec\./.test(f(file)), `${file} has no dc.* / ec.* key (core text)`); assert.ok(!/designNew/.test(f(file.replace('copy.js', 'routes.js')))); }
    assert.ok(/CORE_SCREENS = Object\.freeze\(\{[^}]*designNew: mountDesignCompose/.test(f('admin/app.js')));
    assert.equal(WARNED_CONFIRM_IDS.length, 27, 'confirming an escalation publishes nothing: NO fixed warning was added');
    assert.ok(!WARNED_CONFIRM_IDS.some((n) => /escalat/i.test(n)));
    const w = f('admin/core/warnings.js'); assert.ok(!/escalat/i.test(w));
  });
  test('only core files talk to the intake: lib/design-intake.js is imported by core/design-compose.js alone, the design layer never mentions the proxy path, and api.js exposes aiEdit only through the sealed client', () => {
    const ls = (dir) => readdirSync(path.join(TEMPLATE, dir), { recursive: true }).map((x) => `${dir}/${String(x).replace(/\\/g, '/')}`).filter((x) => /\.(js|css)$/.test(x));
    const users = ['admin/app.js', ...ls('admin/core'), ...ls('admin/lib'), ...ls('admin/ui')].filter((p) => /from "[./]+(?:lib\/)?design-intake\.js"/.test(f(p)));
    assert.deepEqual(users.sort(), ['admin/core/design-compose.js', 'admin/lib/session.js'], 'the page, and the session (it only clears the draft)');
    assert.ok(!/design-intake\.js"[^\n]*submit|\{[^}]*submit[^}]*\} from "\.\/design-intake/.test(f('admin/lib/session.js')), 'session.js imports only clearDraft');
    for (const p of [...ls('admin/design'), ...ls('admin/design-defaults')]) assert.ok(!/ai-edit|aiEdit|design-requests|Idempotency/.test(f(p)), p);
    const api = f('admin/lib/api.js');
    assert.ok(/const client = Object\.freeze\(\{ api, apiRaw, aiEdit,/.test(api) && !/export (async )?function aiEdit|export const aiEdit/.test(api));
    assert.ok(/location\.origin\}\/ai-edit/.test(api), 'same-origin in production');
  });
  test('the confirm dialog is core text with the consequence sentence, and the compose texts are core text with the privacy notice', async () => {
    const { CORE_TEXT } = await import('../admin/lib/fixed-text.js');
    assert.match(CORE_TEXT['ec.result'], /不會直接上線/); assert.match(CORE_TEXT['ec.result'], /之後仍要由你預覽並核准/);
    for (const w of ['姓名', '電話', 'Email', '卡號']) assert.ok(CORE_TEXT['dc.privacy'].includes(w), w);
    assert.match(CORE_TEXT['dc.flow'], /核准之前，網站不會有任何改變/);
    for (const code of ['invalid_json', 'invalid_idempotency_key', 'unauthenticated', 'requester_not_permitted', 'ai_edit_not_enabled', 'request_in_progress', 'body_too_large', 'unsupported_media_type', 'invalid_site', 'text_too_long', 'text_required', 'idempotency_key_reused', 'validation_failed', 'rate_limited', 'daily_cap_reached', 'platform_unavailable', 'ai_edit_disabled', 'queue_full', 'base_unavailable', 'platform_busy']) assert.ok(f('admin/core/design-compose.js').includes(`"${code}"`), `the controller maps ${code}`);
  });
  test('design/ and design-defaults/ stay identical for the views, the parts and theme.css; the new dh.* keys are in BOTH copy files; the fixed key is only in the defaults', () => {
    for (const p of ['views/design-history.js', 'views/design-request.js', 'parts/design-history-parts.js', 'theme.css']) assert.equal(f(`admin/design/${p}`), f(`admin/design-defaults/${p}`), p);
    const a = f('admin/design/copy.js'), b = f('admin/design-defaults/copy.js');
    for (const k of ['dh.escalated.confirm.act', 'dh.escalated.redo', 'dh.act.redo', 'dh.compose', 'dh.compose.ownerOnly', 'dh.progress.drafting', 'dh.progress.previewing', 'dh.progress.approved', 'dh.flags.hint', 'dh.flag.email', 'dh.flag.phone', 'dh.flag.card_like', 'dh.flag.sep']) {
      const line = (s) => s.split('\n').find((l) => l.startsWith(`  "${k}":`));
      assert.ok(line(a) && line(a) === line(b), k);
    }
    assert.ok(!a.includes('"dh.escalated.noChange"') && b.includes('"dh.escalated.noChange"'));
  });
  test('v0.12.1 AI notes: dh.notes.title in BOTH copy files, the hint is FIXED core text (only in the defaults), the dialog shows the notes above the approve button, views identical', async () => {
    const { FIXED_COPY, CORE_TEXT, viewLabel } = await import('../admin/lib/fixed-text.js');
    const a = f('admin/design/copy.js'), b = f('admin/design-defaults/copy.js');
    const line = (s, k) => s.split('\n').find((l) => l.startsWith(`  "${k}":`));
    assert.ok(line(a, 'dh.notes.title') && line(a, 'dh.notes.title') === line(b, 'dh.notes.title'));
    assert.equal(FIXED_COPY['dh.notes.hint'], '請先看過以上說明，再決定要不要核准');
    assert.ok(!a.includes('"dh.notes.hint"') && line(b, 'dh.notes.hint') === `  "dh.notes.hint": "請先看過以上說明，再決定要不要核准",`);
    assert.equal(CORE_TEXT['rv.notes.heading'], 'AI 的備註'); assert.equal(CORE_TEXT['rv.notes.hint'], FIXED_COPY['dh.notes.hint']);
    const dlg = f('admin/ui/design-review.js'), req = f('admin/design-defaults/views/design-request.js');
    assert.ok(dlg.includes('model.request.aiNotes') && dlg.includes('confirm-rv-notes'));
    assert.ok(dlg.indexOf('confirm-rv-notes') < dlg.indexOf('"confirm-rv-ack"'), 'the notes are drawn before the checkbox and the approve button');
    assert.ok(req.includes('req.aiNotes') && req.includes('t("dh.notes.hint")'));
    assert.equal(f('admin/design/views/design-request.js'), req);
    // readable names for the capture tool's fixed view set, a neutral fallback for anything else
    assert.deepEqual(['home', 'order-detail', 'product-edit', 'shop', 'story'].map(viewLabel), ['首頁', '訂單明細', '編輯商品', '全部商品', '品牌故事']);
    assert.equal(viewLabel('weird_key'), '其他畫面（weird_key）'); assert.equal(viewLabel(''), '未命名畫面'); assert.equal(viewLabel('__proto__'), '其他畫面（__proto__）');
  });
  test('the default views: the owner gets the confirm button and the compose entry, the polling is the core one, nothing is faked', () => {
    const req = f('admin/design-defaults/views/design-request.js'), hist = f('admin/design-defaults/views/design-history.js');
    assert.match(req, /actions\.openEscalationConfirm\(id\)/);
    assert.match(req, /data\.watchDesignRequest\(id, \{ alive: ctx\.alive/);
    assert.ok(!/setInterval/.test(req), 'no timer of its own: the core polls');
    assert.match(req, /#\/design\/new\?from=/);
    assert.match(hist, /href: "#\/design\/new"/);
    assert.match(hist, /can\("design\.request"\) && can\("design\.approve"\)/);
  });
  test('CORE-CHANGELOG has the v0.12.0 section with one Design-layer action line per thing, and the version is bumped past it (released)', () => {
    const log = f('docs/CORE-CHANGELOG.md');
    assert.match(log, /^## v0\.12\.0 \((2026-12-03)\)$/m);
    const section = log.slice(log.indexOf('## v0.12.0'), log.indexOf('## v0.11.2'));
    const actions = section.split('\n').filter((l) => /^Design-layer action:/.test(l));
    assert.ok(actions.length >= 3, 'ctx names, copy keys, nginx / deploy');
    for (const n of ['openEscalationConfirm', 'watchDesignRequest', 'dh.escalated.confirm.act', 'ADMIN_AI_EDIT_ORIGIN', '#/design/new']) assert.ok(section.includes(n), n);
    assert.equal(JSON.parse(f('template.json')).version, '0.14.2');
  });
  test('the real-browser suite covers the intake, the confirm dialog and the polling (design-history.mjs, run by CI)', () => {
    const e = f('admin/e2e/design-history.mjs');
    for (const n of ['/ai-edit/v1/shops/1/design-requests', 'compose-submit', 'dh-esc-confirm', '.dlg-ec', 'If-None-Match'.toLowerCase(), 'notModified', 'platform_busy', 'daily_cap_reached']) assert.ok(e.includes(n), n);
    assert.ok(existsSync(path.join(TEMPLATE, 'admin/scripts/test-design-ai-edit.mjs')));
    assert.ok(f('admin/scripts/test-guard.mjs').includes('test-design-ai-edit.mjs'));
  });
});
