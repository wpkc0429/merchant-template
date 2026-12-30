// The three policy pages (documents legal-privacy, legal-returns, legal-delivery of the platform's `page` type): the core functions they
// need (status, reload, page; their preview cases are in content.test.mjs) and the screens and links of app.js. The real-browser run is tests/e2e/legal-pages-storefront.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shop, json, errBody, order, plain } from './shop-helpers.mjs';
import { MiniDocument, parseHtml } from './mini-dom.mjs';

const BODY = '<p><strong>待審：請依實際狀況修改，法律文字尚未經律師確認</strong></p><h2>一</h2><p>內文</p>';
const NAMES = { 'legal-privacy': '隱私權政策', 'legal-returns': '退換貨政策', 'legal-delivery': '配送說明' };
const doc = (key, content = {}, title = NAMES[key]) => ({ key, type_key: 'page', title, published_at: '2027-01-01T00:00:00Z', etag: '"x"', content: { summary: '', body: BODY, hero_image: '', ...content }, meta: {} });
const ALL = Object.keys(NAMES).map((k) => doc(k));
/** p.docs: what is published; p.fail: an answer that is not the list. Both can change while the page is open. */
const open = async (p, o = {}) => shop({ hash: '#/legal/privacy', ...o, setup: (fx) => {
  fx.handle(/^\/content\?/, () => (p.fail ? p.fail() : json(200, { schema_version: 1, documents: p.docs || [] })));
  if (o.setup) o.setup(fx);
} });
const links = (html) => [...html.matchAll(/<a href="(#\/legal\/[a-z]+)"[^>]*>([^<]*)<\/a>/g)].map((m) => [m[1], m[2]]);
const footer = (t) => links(/<footer[\s\S]*<\/footer>/.exec(t.ui.html())[0]);
const summary = (t) => links(/<aside class="summary">[\s\S]*?<\/aside>/.exec(t.ui.html())[0]);
const h1 = (t) => { const m = [...t.ui.html().matchAll(/<h1[^>]*>([^<]*)<\/h1>/g)]; assert.equal(m.length, 1, 'one h1'); return m[0][1]; };

test('published: linked from the footer and before paying, each on its own page', async () => {
  const t = await open({ docs: ALL });
  const want = [['#/legal/privacy', '隱私權政策'], ['#/legal/returns', '退換貨政策'], ['#/legal/delivery', '配送說明']];
  assert.deepEqual(footer(t), want);
  for (const [h, name] of want) { await t.go(h); assert.equal(h1(t), name); assert.match(t.ui.html(), /data-legal-body/); }
  assert.match(t.ui.html(), /aria-current="page">配送說明/);
  await t.go('#/checkout'); assert.deepEqual(summary(t), want); assert.match(t.ui.text(), /送出前可以先看：/);
  assert.doesNotMatch(t.ui.html(), /type="checkbox"/, 'reading is offered, agreeing is not asked');
});

test('one of three, a blank body, and none', async () => {
  const t = await open({ docs: [doc('legal-returns')] });
  assert.deepEqual(footer(t), [['#/legal/returns', '退換貨政策']]);
  assert.equal(h1(t), '找不到這個頁面');
  for (const body of ['', '  \n', '<p></p>', '<p>&nbsp;<br></p>', null, 5]) {
    const b = await open({ docs: [doc('legal-privacy', { body, summary: '只有摘要' })] });
    assert.deepEqual(footer(b), [], JSON.stringify(body)); assert.equal(h1(b), '找不到這個頁面');
  }
  const none = await open({ docs: [] });
  assert.equal(h1(none), '找不到這個頁面'); assert.doesNotMatch(none.ui.html(), /legal-links/);
  await none.go('#/checkout'); assert.doesNotMatch(none.ui.html(), /legal-links|送出前可以先看/);
});

test('an address that is no policy page is not found, whatever the state of the content', async () => {
  for (const p of [{ docs: ALL }, { fail: () => errBody(503, 'x') }]) for (const h of ['#/legal', '#/legal/terms', '#/legal/legal-privacy', '#/legal/__proto__']) {
    const t = await open(p, { hash: h }); assert.equal(h1(t), '找不到這個頁面', h);
  }
});

test('could not be read: never called missing; 重新載入 asks again', async () => {
  for (const fail of [() => errBody(503, 'x'), () => errBody(429, 'x'), () => errBody(404, 'x'), () => Promise.reject(new Error('offline')), () => json(200, { documents: 'x' })]) {
    const p = { fail }, t = await open(p);
    assert.equal(h1(t), '目前無法讀取'); assert.match(t.ui.text(), /「隱私權政策」現在讀不到/); assert.doesNotMatch(t.ui.text(), /找不到/);
    assert.deepEqual(footer(t), []);
    t.ui.click('retryLegal'); assert.match(t.ui.text(), /讀取中/); t.ui.click('retryLegal'); await t.ui.flush();
    assert.equal(t.calls('GET', /^\/content\?/).length, 2, 'one request for two clicks'); assert.equal(h1(t), '目前無法讀取');
    p.fail = null; p.docs = ALL; t.ui.click('retryLegal'); await t.ui.flush();
    assert.equal(h1(t), '隱私權政策'); assert.equal(footer(t).length, 3);
  }
  const p = { fail: () => errBody(503, 'x') }, t = await open(p);
  p.fail = null; p.docs = []; t.ui.click('retryLegal'); await t.ui.flush(); assert.equal(h1(t), '找不到這個頁面', 'read now, and it is not there');
});

test('a slow answer: reading, then the page; a slow failure ends in 目前無法讀取', async () => {
  for (const [end, title] of [[() => json(200, { documents: ALL }), '隱私權政策'], [() => errBody(500, 'x'), '目前無法讀取'], [() => json(200, { documents: [] }), '找不到這個頁面']]) {
    let answer; const t = await open({ fail: () => new Promise((r) => { answer = r; }) });
    assert.equal(h1(t), '隱私權政策'); assert.match(t.ui.text(), /讀取中/); assert.doesNotMatch(t.ui.text(), /找不到|無法讀取/);
    answer(end()); await t.ui.flush(); assert.equal(h1(t), title); assert.doesNotMatch(t.ui.text(), /讀取中/);
  }
});

test('the title is the one its owner gave, as text; an empty one falls back to the usual name', async () => {
  const t = await open({ docs: [doc('legal-privacy', { summary: '<b>摘要</b>' }, '個資<img src=x onerror=1>說明'), doc('legal-returns', {}, '  ')] });
  assert.equal(h1(t), '個資&lt;img src=x onerror=1&gt;說明'); assert.deepEqual(footer(t), [['#/legal/privacy', '個資&lt;img src=x onerror=1&gt;說明'], ['#/legal/returns', '退換貨政策']]);
  assert.match(t.ui.html(), /&lt;b&gt;摘要&lt;\/b&gt;/); assert.doesNotMatch(t.ui.html(), /<img src=x|<b>摘要/);
});

test('the text never enters the page as a string: only richText builds it, without the addresses that would leave the page', async () => {
  const evil = '<p onclick="x()">甲<script>x()</script></p><a href="javascript:x()">乙</a><a href="#part">丙</a><a href="#/shop">丁</a><a href="https://a.example" target="_blank">戊</a><img src="https://evil.example/a.png"><iframe src="https://evil.example"></iframe>';
  const t = await open({ docs: [doc('legal-privacy', { body: evil })] });
  assert.doesNotMatch(t.ui.html(), /甲|evil\.example|javascript:/);
  const d = new MiniDocument(), el = d.createElement('div'), all = (n, f) => n.childNodes.flatMap((c) => (c.nodeType === 1 ? [...(f(c) ? [c] : []), ...all(c, f)] : []));
  el.querySelectorAll = (q) => all(el, (c) => (q === 'table' ? c.localName === 'table' : c.localName === 'a' && (c.getAttribute('href') || '').startsWith('#')));
  t.sb.DOMParser = class { parseFromString(h) { return parseHtml(d, h); } };
  t.appEl.querySelector = (q) => (q === '[data-legal-body]' ? el : null);
  await t.go('#/legal/returns'); await t.go('#/legal/privacy');
  assert.equal(el.innerHTML, '<p>甲</p><a>乙</a><a>丙</a><a href="#/shop">丁</a><a href="https://a.example" target="_blank" rel="noopener noreferrer">戊</a>');
});

test('from the checkout and back: the form, the message and the key of the attempt are kept; wandering off still starts over', async () => {
  let n = 0;
  const p = { docs: ALL }, t = await open(p, { hash: '#/', setup: (fx) => fx.handle(/^\/guest\/checkout$/, () => (++n < 3 ? errBody(500, 'x') : json(201, { order: order(), order_access_token: 'tok', token_type: 'Bearer', expires_in: 900 })))  });
  const keys = () => t.calls('POST', /^\/guest\/checkout$/).map((c) => c.headers['Idempotency-Key']);
  await t.go('#/checkout'); t.fill(); t.ui.submit('placeOrder'); await t.ui.flush();
  assert.match(t.ui.text(), /訂單送出失敗/);
  await t.go('#/legal/returns'); assert.match(t.ui.html(), /href="#\/checkout">回到結帳/); await t.go('#/legal/privacy');
  await t.go('#/checkout');
  assert.match(t.ui.html(), /value="王小明"/); assert.match(t.ui.html(), /value="g@example\.com"/); assert.match(t.ui.text(), /訂單送出失敗/);
  t.ui.submit('placeOrder'); await t.ui.flush(); assert.equal(keys().length, 2); assert.equal(keys()[0], keys()[1], 'the same attempt: no second order');
  await t.go('#/legal/returns'); await t.go('#/shop'); await t.go('#/legal/returns'); assert.doesNotMatch(t.ui.text(), /回到結帳/);
  await t.go('#/checkout'); assert.doesNotMatch(t.ui.text(), /訂單送出失敗/); assert.match(t.ui.html(), /value="王小明"/);
  t.ui.submit('placeOrder'); await t.ui.flush(); assert.notEqual(keys()[2], keys()[0]);
});

test('an order that is made while a policy page is open is there on the way back', async () => {
  let answer;
  const t = await open({ docs: ALL }, { hash: '#/', setup: (fx) => fx.handle(/^\/guest\/checkout$/, () => new Promise((r) => { answer = r; })) });   // no payment route: it cannot be opened
  await t.go('#/checkout'); t.fill(); t.ui.submit('placeOrder'); await t.ui.flush(); await t.go('#/legal/privacy');
  answer(json(201, { order: order(), order_access_token: 'tok', token_type: 'Bearer', expires_in: 900 })); await t.ui.flush();
  assert.match(t.ui.text(), /訂單已經成立，查看這筆訂單/);
  await t.go('#/checkout'); assert.match(t.ui.text(), /訂單成立了/); assert.match(t.ui.text(), /訂單編號 5/);
});

test('signing out while a policy page is open takes the order of that member off the screen', async () => {
  const t = await open({ docs: ALL }, { hash: '#/', signedIn: true, setup: (fx) => { fx.handle(/^\/guest\/checkout$/, () => json(201, { order: order(), order_access_token: 'tok', token_type: 'Bearer', expires_in: 900 })); fx.handle(/^\/auth\/logout$/, () => json(204, null)); } });
  await t.go('#/checkout'); t.fill(); t.ui.submit('placeOrder'); await t.ui.flush(); assert.match(t.ui.text(), /訂單成立了/);
  await t.go('#/legal/privacy'); await t.C.member.logout(); await t.ui.flush(); assert.doesNotMatch(t.ui.text(), /訂單已經成立/);
  await t.go('#/checkout'); assert.doesNotMatch(t.ui.text(), /訂單成立了|訂單編號/);
});

test('core: status, reload and page', async () => {
  const p = { fail: () => errBody(503, 'x') }, t = await open(p), C = t.C.content;
  assert.equal(C.status(), 'failed'); assert.equal(C.page('legal-privacy'), null);
  let heard = 0; C.onChange(() => heard++);
  p.fail = null; p.docs = [doc('legal-privacy', {}, '新名稱')];
  const both = await Promise.all([C.reload(), C.reload()]);
  assert.deepEqual(both, ['ready', 'ready']); assert.equal(t.calls('GET', /^\/content\?/).length, 2); assert.equal(heard, 1);
  assert.deepEqual(plain(C.page('legal-privacy')), { title: '新名稱', content: { summary: '', body: BODY, hero_image: '' } });
  for (const k of ['x', '__proto__', 'constructor', undefined, 5]) assert.equal(C.page(k), null);
  p.fail = () => errBody(503, 'x'); assert.equal(await C.reload(), 'ready', 'the last good list is still what is known'); assert.ok(C.page('legal-privacy'));
});
