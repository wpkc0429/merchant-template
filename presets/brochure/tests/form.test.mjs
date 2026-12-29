// The contact form and the page views: what the pages hold, and public/_core/*.js run on pages this site rendered.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readConfig } from '../core/config.js';
import { securityHeaders } from '../core/headers.js';
import { open } from './dom.mjs';
import { TOKEN, config, doc, read, site, views } from './helpers.mjs';

const KEY = '1x00000000000000000000AA'; // Cloudflare's public test key "always passes"
const FORM = read('tests/fixtures/form.html');
const STATES = `<div data-state="sent" role="status" hidden><h3>收到了</h3><p>我們會回電。</p><dl><div><dt>日期</dt><dd>12 月 20 日</dd></div><div><dt>項目</dt><dd>假的</dd></div><div><dt>人數</dt><dd>4 位</dd></div></dl></div>
<div data-state="failed" role="alert" hidden><h3>沒有送出</h3><p>可能是網路不穩。</p>{{#if site.phone}}<a href="{{link site.phone_url}}">來電</a>{{/if}}</div>`;
const withForm = (states = '') => ({ ...views, contact: views.contact.replace('</main>', () => `${FORM.replace('<!--states-->', () => states)}</main>`) });
const CONTACT = { ...config.contact, phone: '02-1234-5678', email: 'hello@example.com' };
const GOOD = { name: ' 王小明 ', email: 'a@example.com', phone: '（０２）1234‑5678', day: '2026-12-31', topic: '1\u00a0到\u00a02\u00a0位', times: ['下午'], message: '第一行\n第二行', consent: true };
const reply = (status, body = {}, headers = {}) => async () => new Response(JSON.stringify(body), { status, headers });
const refuse = (status, code, details, headers) => reply(status, { error: { code, message: 'x', details } }, headers);

async function page({ cfg = {}, states, path = '/contact', ...options } = {}) {
  const s = site({ config: { ...config, contact: CONTACT, ...cfg }, sources: withForm(states), docs: [doc('a')] });
  const r = await s.request(path);
  return { ...await open(r.html, { url: `https://www.example.com${path}`, platform: reply(201, { status: 'received', message: '已收到，謝謝。' }), ...options }), r };
}
const csp = (r) => r.headers.get('content-security-policy');

/* ---- what the pages hold ---- */
test('the policy opens only where it is needed, and only as far', async () => {
  const base = securityHeaders(readConfig(config))['Content-Security-Policy'];
  assert.equal(base, "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' https://images.example.com; font-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'");
  const get = async (cfg, sources, path) => { const r = await site({ config: { ...config, ...cfg }, sources, docs: [doc('a')] }).request(path); return [csp(r), /<script src/.test(r.html)]; };
  // No form and no page views: the same bytes as ever, and no script. A key alone opens nothing.
  for (const path of ['/', '/contact', '/news/a', '/none']) assert.deepEqual(await get({ turnstileSiteKey: KEY }, views, path), [base, false], path);
  const api = `${base}; connect-src https://api.example.com`;
  assert.deepEqual(await get({}, withForm(), '/contact'), [api, true]);
  assert.deepEqual(await get({}, withForm(), '/about'), [base, true]); // keeps utm_* in the tab, talks to nobody
  const T = 'https://challenges.cloudflare.com';
  assert.deepEqual(await get({ turnstileSiteKey: KEY }, withForm(), '/contact'), [`${api.replace("script-src 'self'", `script-src 'self' ${T}`)}; frame-src ${T}`, true]);
  assert.deepEqual(await get({ turnstileSiteKey: KEY }, withForm(), '/about'), [base, true]);
  assert.deepEqual(await get({ traffic: true }, views, '/about'), [api, true]);
});

test('without its script the form says so and names another way; a form sent like that gets an answer', async () => {
  const s = site({ config: { ...config, contact: CONTACT }, sources: withForm() });
  const { html } = await s.request('/contact');
  assert.match(html, /<noscript><p[^>]*>[^<]*JavaScript[^<]*也可以直接聯絡我們：電話 <a href="tel:0212345678">02-1234-5678<\/a>、信箱 <a href="mailto:hello@example.com">/);
  assert.match(html, /<div class="core-trap" aria-hidden="true">.*<input id="core-website" name="website" type="text" tabindex="-1" autocomplete="off">/);
  const post = await s.request('/contact', { method: 'POST', body: 'name=private' });
  assert.equal(post.status, 405);
  assert.match(post.html, /沒有送出[\s\S]*02-1234-5678/);
  assert.ok(!post.html.includes('private'));
  const none = site({ config: { ...config, contact: {} }, sources: withForm() });
  assert.ok(!/也可以直接聯絡/.test((await none.request('/contact')).html));
});

test('settings that are not a site key, a yes or no, or a picture of the site are refused', () => {
  for (const v of ['x', '0x', 'https://a.test', '0x4"><script>', '0x4AAA AAAAAAAA', 7, {}]) assert.throws(() => readConfig({ ...config, turnstileSiteKey: v }), /turnstileSiteKey/, String(v));
  for (const v of ['true', 1, {}]) assert.throws(() => readConfig({ ...config, traffic: v }), /traffic/);
  for (const v of ['https://evil.test/a.png', '/x.png', 'javascript:1']) assert.throws(() => readConfig({ ...config, shareImage: v }), /shareImage/);
  assert.deepEqual([readConfig(config).turnstileSiteKey, readConfig(config).traffic], ['', false]);
});

/* ---- sending ---- */
test('what the platform gets', async () => {
  const p = await page({ path: '/contact?utm_source=fb&utm_medium=cpc&utm_other=x&token=secret' });
  p.fill(GOOD);
  assert.equal((await p.submit()).prevented, true);
  assert.equal(p.sent.length, 1);
  const { url, init, headers, body } = p.sent[0];
  assert.deepEqual([url, init.method, init.credentials, headers['X-Publishable-Key'], headers['Content-Type']], ['https://api.example.com/api/v1/site/forms/contact/submissions', 'POST', 'omit', config.publishableKey, 'application/json']);
  assert.deepEqual(body, {
    fields: { name: '王小明', email: 'a@example.com', phone: '02-1234-5678', day: '2026-12-31', topic: '1\u00a0到\u00a02\u00a0位', times: ['下午'], message: '第一行\n第二行', consent: true },
    source_url: 'https://www.example.com/contact', utm: { utm_source: 'fb', utm_medium: 'cpc' }, website: '',
  });
  assert.equal(p.form.hidden, true);
  assert.equal(p.document.activeElement.textContent, '已收到，謝謝。');
  assert.equal(p.document.activeElement.closest('form'), null, 'the message is not hidden with the form');
  assert.equal(p.session.size, 0);
});

test('utm_* of the first page reaches the form of a later one', async () => {
  const session = new Map();
  await page({ path: '/about?utm_campaign=winter', session });
  await page({ path: '/news', session });
  const p = await page({ session });
  p.fill(GOOD);
  await p.submit();
  assert.deepEqual(p.sent[0].body.utm, { utm_campaign: 'winter' });
});

test('the trap goes to the platform as it is', async () => {
  const p = await page();
  p.fill({ ...GOOD, website: 'https://spam.test' });
  await p.submit();
  assert.equal(p.sent[0].body.website, 'https://spam.test');
  assert.ok(!('website' in p.sent[0].body.fields));
});

test('the same content sent again has the same key, so that the platform can keep one; other content has another', async () => {
  let n = 0;
  const turnstile = fakeTurnstile();
  const p = await page({ crypto: { randomUUID: () => `uuid-${++n}` }, platform: refuse(500), cfg: { turnstileSiteKey: KEY }, turnstile });
  const keys = () => p.sent.map((s) => s.headers['Idempotency-Key']);
  p.turnstileScript.load();
  for (const t of ['t1', 't2']) { p.fill(GOOD); turnstile.token = t; await p.submit(); }
  assert.deepEqual([keys(), p.sent.map((s) => s.body.turnstile_token)], [['uuid-1', 'uuid-1'], ['t1', 't2']]);
  p.fill({ message: '別的內容' }); turnstile.token = 't3'; await p.submit();
  assert.deepEqual(keys(), ['uuid-1', 'uuid-1', 'uuid-2']);
  const old = await page({ crypto: {}, platform: refuse(500) }); // a browser without randomUUID, or a page that is not https
  old.fill(GOOD); await old.submit();
  assert.deepEqual([old.sent.length, Object.keys(old.sent[0].headers).sort()], [1, ['Content-Type', 'X-Publishable-Key']]);
});

test('a double click sends once; after an answer it can be sent again', async () => {
  let answer;
  const p = await page({ platform: () => new Promise((r) => { answer = r; }) });
  p.fill(GOOD);
  const first = p.submit(), second = p.submit();
  assert.equal(p.status(), '正在送出…');
  const button = p.document.querySelector('button');
  assert.equal(button.getAttribute('aria-disabled'), 'true');
  assert.equal(p.sent.length, 1);
  answer(await refuse(500)());
  await first; await second;
  assert.equal(button.getAttribute('aria-disabled'), null);
  const third = p.submit();
  answer(await reply(201)());
  await third;
  assert.equal(p.sent.length, 2);
});

/* ---- problems of a field ---- */
test('everything that is wrong is said at once, next to its field, before anything is sent', async () => {
  const p = await page();
  p.fill({ email: 'not-an-address', phone: '12', message: 'x'.repeat(5001) });
  await p.submit();
  assert.equal(p.sent.length, 0);
  assert.deepEqual(p.errors(), {
    name: '這一欄要填', email: '信箱格式不對，例如 name@example.com', phone: '電話格式不對，例如 0912-345-678，有分機就寫 02-1234-5678 #12', topic: '請選擇一項', message: '最多 5000 個字，現在有 5001 個字', consent: '要勾選這一項才能送出',
  });
  assert.match(p.status(), /有 6 個欄位要修改/);
  assert.equal(p.document.activeElement.name, 'name');
  // The hint stays part of the description, and the theme's own place for the message is used.
  assert.equal(p.field('phone')[0].getAttribute('aria-describedby'), 'cf-phone-hint cf-phone-error');
  assert.equal(p.document.getElementById('cf-phone-error').hidden, false);
  await p.form.fire('input', p.field('phone')[0]);
  await p.form.fire('input', p.field('name')[0]);
  assert.deepEqual(Object.keys(p.errors()), ['email', 'topic', 'message', 'consent']);
  assert.deepEqual([p.field('name')[0].getAttribute('aria-describedby'), p.document.getElementById('cf-phone-error').hidden, p.document.getElementById('cf-phone-error').textContent], [null, true, '主題寫的說明']);
  p.fill(GOOD);
  await p.submit();
  assert.deepEqual([p.errors(), p.sent.length], [{}, 1]);
});

/** What the platform gets for one value of one field; null when the page does not send it. */
async function sends(p, name, typed) {
  p.sent.length = 0; p.form.hidden = false;
  p.fill({ ...GOOD, [name]: typed });
  await p.submit();
  return p.sent[0]?.body.fields[name] ?? null;
}
// One table for both sides: the examples of the platform's own test, api/internal/phonenum/phonenum_test.go. What it accepts is the value it stores.
const PHONES = JSON.parse(read('tests/fixtures/phone-numbers.json'));
test('the checks agree with the platform on phone numbers', async () => {
  const p = await page();
  for (const [typed, stored] of Object.entries(PHONES.accepted)) assert.equal(await sends(p, 'phone', typed), stored.replace(/^\((\d+)\) */, '$1-'), typed);
  for (const typed of PHONES.refused.filter(Boolean)) {
    assert.equal(await sends(p, 'phone', typed), null, typed);
    assert.match(p.errors().phone, [...typed].length > 30 ? /^最多 30 個字/ : /^電話格式不對/, typed);
  }
  assert.equal(await sends(p, 'phone', ''), ''); // the field may stay empty
});
test('the table of phone numbers is the one of the platform', { skip: !process.env.PLATFORM_DIR && 'set PLATFORM_DIR to a checkout of the platform' }, () => {
  const go = readFileSync(path.join(process.env.PLATFORM_DIR, 'api/internal/phonenum/phonenum_test.go'), 'utf8'), [yes, no] = go.split('func TestCleanRefuses');
  const STRING = '"(?:[^"\\\\]|\\\\.)*"', of = (s) => JSON.parse(s);
  assert.deepEqual(Object.fromEntries([...yes.matchAll(new RegExp(`(${STRING}): (${STRING})`, 'g'))].map((m) => [of(m[1]), of(m[2])])), PHONES.accepted);
  assert.deepEqual([...[...no.split('} {')[0].matchAll(new RegExp(STRING, 'g'))].map((m) => of(m[0])).filter((s) => s !== '1'), '1'.repeat(31)], PHONES.refused);
});

test('no other field is stricter than the platform either, but for an address nobody can be answered at', async () => {
  const p = await page();
  for (const [name, typed, want = typed] of [['email', 'name@example.com'], ['email', 'first.last+tag@mail.example.com.tw'], ['email', '王小明@例子.tw'], ['email', `${'a'.repeat(242)}@example.com`], ['name', '𠮷'.repeat(200)], ['message', '😀'.repeat(5000)], ['name', ' 王 小明 ', '王 小明'], ['day', '2028-02-29']]) assert.equal(await sends(p, name, typed), want, `${name} ${typed.slice(0, 20)}`);
  for (const [name, typed, says] of [['email', `${'a'.repeat(243)}@example.com`, /^最多 254 個字/], ['email', 'name@gmail', /^信箱/], ['email', 'name@gmail.', /^信箱/], ['email', 'a@b@c.tw', /^信箱/], ['email', 'a b@c.tw', /^信箱/], ['name', '𠮷'.repeat(201), /^最多 200 個字，現在有 201 個字/]]) { assert.equal(await sends(p, name, typed), null); assert.match(p.errors()[name], says); }
  assert.equal(await sends(p, 'topic', ' 1 到 2 位'), ' 1 到 2 位', 'an option is sent to the letter');
});

test('what the platform refuses is said next to the field, in the visitor\'s language', async () => {
  const p = await page({ platform: refuse(422, 'validation_failed', [{ pointer: '/fields/times', message: 'must be a list of options' }]) });
  p.fill(GOOD);
  await p.submit();
  assert.deepEqual(p.errors(), { times: '這一欄的內容不符合格式，請檢查後再送一次' });
  assert.equal(p.document.activeElement.name, 'times');
  const coded = await page({ platform: refuse(422, 'validation_failed', [{ pointer: '/fields/email', message: 'x', code: 'invalid_email' }, { pointer: '/fields/name', message: 'x', code: 'too_long' }, { pointer: '/fields/day', message: 'required', code: 'required' }, { pointer: '/fields/topic', message: 'x', code: 'constructor' }]) });
  coded.fill(GOOD);
  await coded.submit();
  assert.deepEqual(coded.errors(), { name: '內容太長了，請縮短', email: '信箱格式不對，例如 name@example.com', day: '這一欄要填', topic: '這一欄的內容不符合格式，請檢查後再送一次' });
  const gone = await page({ platform: refuse(422, 'validation_failed', [{ pointer: '/fields/other', message: 'this form has no such field' }]) });
  gone.fill(GOOD);
  await gone.submit();
  assert.equal(gone.status(), '這個表單目前無法送出。');
});

/* ---- everything else that can go wrong ---- */
const UNSURE = '沒有收到回應，不確定有沒有送到。再送一次可能會重複，填好的內容會留在這裡。';
const FAILS = {
  'rate limit': [refuse(429, 'rate_limited', undefined, { 'Retry-After': '130' }), {}, '送出的次數太多了，請過大約 3 分鐘再送一次。'],
  'rate limit without a time': [refuse(429, 'rate_limited'), {}, '送出的次數太多了，請過幾分鐘再送一次。'],
  'the module or the form is off': [refuse(404, 'not_found'), {}, '這個表單目前無法送出。'],
  'a gateway answers for the platform': [async () => new Response('<html>', { status: 502 }), {}, UNSURE],
  'an error inside the platform': [refuse(500, 'internal'), {}, UNSURE],
  'the site is switched off': [refuse(503, 'site_disabled'), {}, '這個表單目前無法送出。'],
  'the same content is still being handled': [refuse(409, 'idempotency_key_in_progress'), {}, '上一次送出還在處理，請過幾分鐘再送一次，不會重複。'],
  'too large': [refuse(413, 'payload_too_large'), {}, '內容太長了，請縮短後再送一次。'],
  'no check against bots': [refuse(503, 'verification_unavailable'), {}, '防機器人驗證暫時沒有回應，請稍後再送一次。'],
  'the platform asks for a check this site has not set up': [refuse(422, 'validation_failed', [{ pointer: '/turnstile_token', message: 'x' }]), {}, '這個表單目前無法送出。'],
  'the connection breaks after the platform may have it': [async () => { throw new TypeError('x'); }, { onLine: true }, UNSURE],
  'the visitor lost the network while sending': [async (u, init, page) => { page.navigator.onLine = false; throw new TypeError('x'); }, { onLine: true }, UNSURE],
};
for (const [name, [platform, navigator, message]] of Object.entries(FAILS)) {
  test(`not sent (${name}): a reason, phone and mail, and what was typed stays`, async () => {
    const p = await page({ platform, navigator: { ...navigator } });
    p.fill(GOOD);
    await p.submit();
    assert.equal(p.status(), message);
    const contact = p.document.querySelector('.core-contact');
    assert.deepEqual([contact.hidden, contact.textContent], [false, '也可以直接聯絡我們：電話 02-1234-5678、信箱 hello@example.com']);
    assert.deepEqual([p.form.hidden, p.field('message')[0].value], [false, GOOD.message]);
    // The blocks of a theme, when it has them.
    const t = await page({ platform, navigator: { ...navigator }, states: STATES });
    t.fill(GOOD);
    await t.submit();
    const [sent, failed] = ['sent', 'failed'].map((s) => t.document.querySelector(`[data-state="${s}"]`));
    assert.deepEqual([sent.hidden, failed.hidden, failed.querySelector('p').textContent, t.status(), t.form.hidden, t.document.querySelector('.core-contact').hidden], [true, false, message, '', false, false]);
  });
}

test('offline before sending: nothing goes out, and only then it says "not sent"', async () => {
  const p = await page({ navigator: { onLine: false } });
  p.fill(GOOD);
  await p.submit();
  assert.deepEqual([p.sent.length, p.status()], [0, '目前沒有網路，還沒有送出。連上網路後再送一次，填好的內容會留在這裡。']);
  assert.equal(p.document.querySelector('.core-contact').hidden, false);
});

test('no answer in time: the request is ended, in browsers without AbortSignal.timeout() too', async () => {
  const p = await page({ timer: (fn, ms) => { assert.equal(ms, 20_000); return setTimeout(fn, 5); }, platform: (u, init) => new Promise((_, no) => init.signal.addEventListener('abort', () => no(init.signal.reason))) });
  assert.equal(p.window.AbortSignal, undefined);
  p.fill(GOOD);
  await p.submit();
  assert.equal(p.status(), UNSURE);
});

test('the "sent" block of a theme shows what the visitor chose, never the theme\'s sample', async () => {
  for (const [message, text] of [['已收到，謝謝。', '我們會回電。'], ['下週回覆。', '下週回覆。']]) {
    const p = await page({ states: STATES, platform: reply(201, { status: 'received', message }) });
    p.fill(GOOD);
    await p.submit();
    const sent = p.document.querySelector('[data-state="sent"]');
    assert.deepEqual([sent.hidden, sent.querySelector('p').textContent, p.document.activeElement === sent], [false, text, true]);
    assert.deepEqual(sent.querySelectorAll('dt').map((d) => [d.textContent, d.nextElementSibling.textContent]), [['日期', '2026 年 12 月 31 日'], ['項目', GOOD.topic]]);
    assert.ok(!sent.textContent.includes('4 位'));
  }
});

/* ---- Turnstile, with Cloudflare's public test key; its script is a fake here ---- */
const fakeTurnstile = () => {
  const t = { token: '', resets: 0, render: (box, o) => { t.options = o; t.box = box; return 'w1'; }, getResponse: () => t.token, reset: () => { t.resets++; t.token = ''; } };
  return t;
};
test('Turnstile: no token, no request; a token is used once', async () => {
  const turnstile = fakeTurnstile();
  const p = await page({ cfg: { turnstileSiteKey: KEY }, turnstile, platform: refuse(422, 'validation_failed', [{ pointer: '/turnstile_token', message: 'x' }]) });
  assert.equal(p.turnstileScript.src, 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit');
  p.fill(GOOD);
  await p.submit(); // before the script has loaded
  assert.match(p.status(), /驗證還沒有完成/);
  p.turnstileScript.load();
  assert.equal(turnstile.options.sitekey, KEY);
  assert.equal(turnstile.box.nextElementSibling.className, 'b-form__foot');
  await p.submit();
  assert.equal(p.sent.length, 0);
  turnstile.token = 'XXXX.DUMMY.TOKEN.XXXX';
  await p.submit();
  assert.equal(p.sent[0].body.turnstile_token, 'XXXX.DUMMY.TOKEN.XXXX');
  assert.equal(turnstile.resets, 1);
  assert.match(p.status(), /防機器人驗證沒有通過/);
  await p.submit();
  assert.equal(p.sent.length, 1, 'a used token is not sent again');
});

test('Turnstile that a browser add-on blocks: the visitor is told, and can still call', async () => {
  const p = await page({ cfg: { turnstileSiteKey: KEY } });
  p.turnstileScript.fail();
  p.fill(GOOD);
  await p.submit();
  assert.match(p.status(), /驗證載入不了/);
  assert.equal(p.document.querySelector('.core-contact').hidden, false);
  assert.equal(p.sent.length, 0);
});

/* ---- page views ---- */
test('one report per page view, with nothing but the path, the host before and utm_source', async () => {
  const cfg = { traffic: true };
  const p = await page({ cfg, path: '/news/a?utm_source=line&email=a@example.com', referrer: 'https://search.example.net/find?q=private' });
  assert.deepEqual(p.sent.map((x) => [x.url, x.body]), [['https://api.example.com/api/v1/site/analytics/hit', { path: '/news/a', referrer: 'https://search.example.net', utm_source: 'line' }]]);
  assert.deepEqual([p.sent[0].init.credentials, p.sent[0].init.keepalive, p.sent[0].headers['X-Publishable-Key']], ['omit', true, config.publishableKey]);
  assert.deepEqual((await page({ cfg, path: '/news', referrer: 'https://www.example.com/' })).sent[0].body, { path: '/news' });
  for (const e of [{ persisted: false }, { persisted: true }]) for (const f of p.events.pageshow) f(e);
  assert.equal(p.sent.length, 2); // back from the browser's memory is a new view, the first show is not
  const early = await page({ cfg, prerendering: true });
  assert.equal(early.sent.length, 0);
  early.events.prerenderingchange[0]();
  assert.equal(early.sent.length, 1);
});

test('no report: switched off, Do Not Track, GPC, an unknown address, a preview', async () => {
  assert.equal((await page({ path: '/news' })).sent.length, 0);
  const cfg = { traffic: true };
  for (const navigator of [{ doNotTrack: '1' }, { globalPrivacyControl: true }]) assert.equal((await page({ cfg, navigator })).sent.length, 0);
  assert.equal((await page({ cfg, path: '/none' })).sent.length, 0);
  const s = site({ config: { ...config, ...cfg }, docs: [doc('a')], drafts: { a: doc('a') } });
  assert.equal((await open((await s.preview('/news/a', TOKEN)).html)).sent.length, 0);
});

test('a report that fails, for whatever reason, throws nothing into the page', async () => {
  const seen = [];
  const note = (e) => seen.push(e);
  process.on('unhandledRejection', note);
  for (const platform of [async () => { throw new TypeError('x'); }, reply(404), reply(500)]) await page({ cfg: { traffic: true }, platform });
  await new Promise((r) => setTimeout(r, 20));
  process.off('unhandledRejection', note);
  assert.deepEqual(seen, []);
});
