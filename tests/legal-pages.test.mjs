// The three policy pages (documents legal-privacy, legal-returns, legal-delivery of the platform's `page` type): the core functions they
// need (status, reload, page; their preview cases are in content.test.mjs) and the screens and links of app.js. The real-browser run is tests/e2e/legal-pages-storefront.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shop, json, errBody, order, plain } from './shop-helpers.mjs';
import { healthy, appt } from './booking-helpers.mjs';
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

test('from the checkout and back: the form, the message and the key of the attempt are kept; wandering off keeps the key too, as long as nobody knows what became of it', async () => {
  let n = 0;
  const p = { docs: ALL }, t = await open(p, { hash: '#/', setup: (fx) => fx.handle(/^\/guest\/checkout$/, () => (++n < 3 ? errBody(500, 'x') : json(201, { order: order(), order_access_token: 'tok', token_type: 'Bearer', expires_in: 900 })))  });
  const keys = () => t.calls('POST', /^\/guest\/checkout$/).map((c) => c.headers['Idempotency-Key']);
  await t.go('#/checkout'); t.fill(); t.ui.submit('placeOrder'); await t.ui.flush();
  assert.match(t.ui.text(), /還不確定剛才的訂單有沒有成立。內容不變再送出一次/);
  await t.go('#/legal/returns'); assert.match(t.ui.html(), /href="#\/checkout"[^>]*>回到結帳/); await t.go('#/legal/privacy');
  await t.go('#/checkout');
  assert.match(t.ui.html(), /value="王小明"/); assert.match(t.ui.html(), /value="g@example\.com"/); assert.match(t.ui.text(), /還不確定剛才的訂單/);
  t.ui.submit('placeOrder'); await t.ui.flush(); assert.equal(keys().length, 2); assert.equal(keys()[0], keys()[1], 'the same attempt: no second order');
  await t.go('#/legal/returns'); await t.go('#/shop'); await t.go('#/legal/returns'); assert.doesNotMatch(t.ui.text(), /回到結帳/);
  await t.go('#/checkout'); assert.match(t.ui.html(), /value="王小明"/);
  assert.match(t.ui.text(), /還不確定剛才的訂單有沒有成立。內容不變再送出一次/);
  t.ui.submit('placeOrder'); await t.ui.flush(); assert.equal(keys()[2], keys()[0]);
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

/* ---------- an order on its way while a policy page is open ---------- */

const made = (over = {}) => json(201, { order: order(over), order_access_token: 'tok', token_type: 'Bearer', expires_in: 900 });
/** At the policy page with an order sent and not answered yet. t.answer(r) answers it, t.scrolls counts jumps from then on. */
const inFlight = async (o = {}) => {
  let done; const t = await open({ docs: ALL }, { hash: '#/', ...o, setup: (fx) => {
    fx.handle(/^\/guest\/checkout$/, () => new Promise((r) => { done = r; })); fx.handle(/^\/auth\/logout$/, () => json(204, null)); if (o.setup) o.setup(fx);
  } });
  await t.go('#/checkout'); t.fill(); if (o.promo) t.type('promo', 'SAVE'); t.ui.submit('placeOrder'); await t.ui.flush();
  if (o.at !== '#/checkout') await t.go(o.at || '#/legal/privacy');
  t.scrolls = 0; t.sb.scrollTo = () => { t.scrolls++; }; t.answer = async (r) => { done(r); await t.ui.flush(); };
  return t;
};
const news = (t) => (/<div class="legal__news" role="status">([\s\S]*?)<\/div>/.exec(t.ui.html()) || [])[1] || '';
const note = (t) => (/<div class="page-note"[^>]*>([\s\S]*?)<\/div>/.exec(t.ui.html()) || [])[1] || '';

test('an order that is made: told on the page with its number, without a jump, and still told on every page after it', async () => {
  for (const [o, text] of [[{}, /訂單已經成立，訂單編號 5。還沒有付款。/], [{ config: { promoCodes: true }, promo: 1 }, /訂單編號 5。請確認金額後再付款。/]]) {
    const t = await inFlight(o); assert.match(news(t), /訂單送出中/);
    await t.answer(made()); assert.match(news(t), text); assert.match(news(t), /href="#\/checkout"/); assert.equal(t.scrolls, 0);
    await t.ui.sleep(40); assert.match(t.live.textContent, text);
    await t.go('#/legal/returns'); assert.match(news(t), text); assert.equal(note(t), '');
    await t.go('#/shop'); assert.match(note(t), /訂單已送出 · 單號 5。/); assert.match(note(t), /href="#\/order-status"/);
    await t.go('#/story'); assert.match(note(t), /單號 5/); t.ui.click('closeNote'); assert.equal(note(t), '');
  }
  const back = await inFlight(); await back.answer(made()); await back.go('#/checkout'); assert.match(back.ui.text(), /訂單成立了/); await back.go('#/shop'); assert.equal(note(back), '', 'seen on its own screen');
});

test('on the way to the payment page: said before leaving', async () => {
  let pay; const t = await inFlight({ setup: (fx) => fx.handle(/^\/guest\/order\/payments$/, () => new Promise((r) => { pay = r; })) });
  await t.answer(made()); assert.match(news(t), /訂單編號 5。正在前往付款頁，請不要關閉視窗。/);
  pay(json(201, { redirect_url: 'https://pay.example.test/' })); await t.ui.flush(); assert.equal(t.location.href, 'https://pay.example.test/'); assert.match(news(t), /正在前往付款頁/);
  const gone = await inFlight({ setup: (fx) => fx.handle(/^\/guest\/order\/payments$/, () => new Promise((r) => { pay = r; })) }), at = gone.location.href;
  await gone.answer(made()); await gone.go('#/shop'); pay(json(201, { redirect_url: 'https://pay.example.test/' })); await gone.ui.flush();
  assert.equal(gone.location.href, at, 'somebody who went on is not taken away'); assert.match(note(gone), /單號 5。還沒有付款。/);
});

test('an order that is refused, or without an answer: what is true, and the way back', async () => {
  const no = () => errBody(422, 'checkout_unavailable'), lost = () => errBody(500, 'x');
  for (const [r, here, left] of [[no, /訂單沒有送出。/, /剛才的訂單沒有送出。/], [lost, /請回到結帳，內容不變再送出一次，不會變成兩筆訂單。/, /請回到結帳，內容不變再送出一次，不會變成兩筆訂單。/], [() => Promise.reject(new Error('offline')), /還不確定/, /還不確定/],
    [() => errBody(422, 'idempotency_key_reused'), /可能已經成立訂單/, /請先查看 email 信箱/], [() => errBody(422, 'validation_failed', { details: [{ pointer: '/items/0', message: 'x' }] }), /訂單沒有送出/, /沒有送出/]]) {
    const t = await inFlight(); await t.answer(r()); assert.match(news(t), here); assert.match(news(t), /href="#\/checkout"[^>]*>回到結帳/); assert.equal(t.scrolls, 0); assert.equal(t.location.hash, '#/legal/privacy');
    await t.go('#/shop'); assert.match(note(t), left);
    const away = await inFlight({ at: '#/story' }); await away.answer(r()); assert.match(note(away), left, 'left before the answer');
  }
});

test('the key of an attempt that may have made an order: a policy page keeps it, the instruction on the screen gives a new one', async () => {
  const t = await open({ docs: ALL }, { hash: '#/', setup: (fx) => fx.handle(/^\/guest\/checkout$/, () => errBody(422, 'idempotency_key_reused')) });
  const send = async () => { t.ui.submit('placeOrder'); await t.ui.flush(); return t.calls('POST', /^\/guest\/checkout$/).at(-1).headers['Idempotency-Key']; };
  await t.go('#/checkout'); t.fill(); const first = await send();
  assert.match(t.ui.text(), /請先回到商品頁，再進入結帳重新送出。/); assert.doesNotMatch(t.ui.text(), /離開結帳頁/);
  await t.go('#/legal/privacy'); await t.go('#/checkout'); assert.equal(await send(), first);
  await t.go('#/legal/privacy'); await t.go('#/shop'); await t.go('#/checkout'); assert.notEqual(await send(), first);
});

test('signing out while the order is on its way: neither its number nor its payment is shown to whoever is here now', async () => {
  for (const at of ['#/checkout', '#/legal/privacy', '#/shop']) {
    const t = await inFlight({ signedIn: true, at }); await t.C.member.logout(); await t.ui.flush();
    await t.answer(made());
    for (const h of [at, '#/checkout', '#/shop']) { await t.go(h); assert.doesNotMatch(t.ui.text(), /單號|訂單編號|訂單成立了|還沒有付款/, `${at} ${h}`); assert.doesNotMatch(t.ui.html(), /payAgain|order-status/); }
    assert.match(note(t), /登出前送出的訂單已經成立。請登入會員查看。/); assert.equal(t.calls('POST', /payments$/).length, 0);
  }
  const free = await inFlight({ signedIn: true, at: '#/checkout' }); assert.match(free.ui.text(), /送出中，請稍候/); await free.C.member.logout(); await free.answer(errBody(500, 'x'));
  assert.doesNotMatch(free.ui.text(), /送出中，請稍候/, 'the checkout is not locked for the next person'); assert.equal(note(free), '');
  let pay; const t = await inFlight({ signedIn: true, at: '#/checkout', setup: (fx) => fx.handle(/^\/guest\/order\/payments$/, () => new Promise((r) => { pay = r; })) }), url = t.location.href;
  await t.answer(made()); await t.C.member.logout(); await t.ui.flush(); pay(json(201, { redirect_url: 'https://pay.example.test/' })); await t.ui.flush();
  assert.equal(t.location.href, url, 'not taken to the payment page either'); assert.doesNotMatch(t.ui.text(), /單號|訂單編號|前往付款/);
});

test('opened fresh with an order of this visit: the link to it', async () => {
  const seen = await inFlight(); await seen.answer(made()); await seen.go('#/shop'); await seen.go('#/legal/privacy');
  assert.match(seen.ui.html(), /href="#\/order-status" data-k="legal-order">查看剛才的訂單/);
  assert.doesNotMatch((await open({ docs: ALL })).ui.html(), /order-status/);
});

/* ---------- other screens that are half filled in ---------- */

const TOKEN = 'tok_SECRET-credential_0123456789abcdefghijklmnopq';
test('booking: what was chosen and typed is kept, also when the answer comes while the page is read', async () => {
  let sent; const start = new Date(Date.now() + 2 * 864e5); start.setUTCHours(2, 0, 0, 0);
  const at = start.toISOString().replace('.000', ''), end = at.replace('T02', 'T03');
  const t = await open({ docs: ALL }, { hash: '#/', setup: (fx) => {
    healthy(fx); fx.handle(/^\/booking\/availability/, () => json(200, { slots: [{ staff_id: 2, starts_at: at, ends_at: end }], truncated: false, next_after: null }));
    fx.handle(/^\/booking\/appointments$/, () => new Promise((r) => { sent = r; }));
  } });
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(start), u = t.ui, next = async () => { u.submit('bkNext'); await u.flush(); };
  const fill = async () => {
    u.input('input:bk:svc', '1', { type: 'radio' }); await next(); u.input('input:bk:staff', '0', { type: 'radio' }); await next();
    u.click('pkDay', 'w|' + day); u.click('pkSlot', 'w|' + at); await next();
    for (const [k, v] of [['name', '王小明'], ['email', 'g@example.com'], ['phone', '0912345678'], ['note', '怕冷']]) u.input('input:bk:' + k, v);
  };
  await t.go('#/booking'); await fill();
  await t.go('#/legal/privacy'); assert.match(u.html(), /href="#\/booking"[^>]*>回到預約/); await t.go('#/legal/returns'); await t.go('#/booking');
  assert.match(u.html(), /value="王小明"/); assert.match(u.html(), /怕冷/);
  await next(); u.input('input:bk:agree', '', { type: 'checkbox', checked: true }); await next(); await t.go('#/legal/privacy');
  sent(errBody(500, 'x')); await u.flush(); await t.go('#/booking'); assert.match(u.text(), /這次預約可能已經送出，但我們無法確認/, 'told on the way back');
  await t.go('#/legal/returns'); await t.go('#/shop'); await t.go('#/booking'); assert.doesNotMatch(u.html(), /怕冷|無法確認/, 'wandered off: a new booking');
  await fill(); await next(); u.input('input:bk:agree', '', { type: 'checkbox', checked: true }); await next(); await t.go('#/legal/privacy');
  sent(json(201, { ...appt(), manage_token: TOKEN })); await u.flush(); assert.match(news(t), /預約已送出。請回到預約，把管理憑證存下來。/); assert.doesNotMatch(u.html(), /tok_SECRET/);
  await t.go('#/booking'); assert.match(u.html(), /tok_SECRET/);
});

test('address book: an address half filled in is kept, and dropped when going somewhere else', async () => {
  const t = await open({ docs: ALL }, { hash: '#/', signedIn: true, setup: (fx) => fx.handle(/^\/me\/addresses/, () => json(200, { addresses: [] })) });
  await t.go('#/account/addresses'); t.ui.click('addrNew'); t.ui.input('input:addr:name', '陳大文'); assert.match(t.ui.html(), /id="ad-name"/);
  await t.go('#/legal/privacy'); assert.match(t.ui.text(), /回到收件地址/); await t.go('#/account/addresses'); assert.match(t.ui.html(), /value="陳大文"/);
  await t.go('#/legal/privacy'); await t.go('#/shop'); await t.go('#/account/addresses'); assert.doesNotMatch(t.ui.html(), /陳大文|id="ad-name"/);
});

test('my bookings: a change or cancel that was begun is kept, its outcome too, and dropped when going somewhere else', async () => {
  let done; const day = new Date(Date.now() + 5 * 864e5).toISOString().slice(0, 10), future = appt({ starts_at: `${day}T02:00:00Z`, ends_at: `${day}T03:00:00Z` });
  const t = await open({ docs: ALL }, { hash: '#/', signedIn: true, setup: (fx) => {
    healthy(fx); fx.handle(/^\/booking\/availability/, () => json(200, { slots: [], truncated: false, next_after: null }));
    fx.handle(/^\/me\/booking\/appointments$/, () => json(200, { appointments: [future] })); fx.handle(/^\/me\/booking\/appointments\/5\/cancel$/, () => new Promise((r) => { done = r; }));
  } });
  const mine = () => t.go('#/account/bookings'), read = async () => { await t.go('#/legal/returns'); assert.match(t.ui.text(), /回到我的預約/); };
  const begun = () => /data-act="actOpen" data-a="m:5\|resched"/.test(t.ui.html()) === false;   // the buttons give way to the step that is open
  for (const kind of ['resched', 'cancel']) {
    await mine(); assert.equal(begun(), false); t.ui.click('actOpen', 'm:5|' + kind); await t.ui.flush(); assert.equal(begun(), true, kind);
    await read(); await mine(); assert.equal(begun(), true, kind + ' is still open');
    await read(); await t.go('#/shop'); await mine(); assert.equal(begun(), false, kind + ' is dropped');
  }
  t.ui.click('actOpen', 'm:5|cancel'); await t.ui.flush(); t.ui.click('actConfirm'); await t.ui.flush(); await read();
  done(json(200, { ...future, status: 'cancelled', cancelled_by: 'customer', deposit_refundable: false })); await t.ui.flush();
  await mine(); assert.match(t.ui.text(), /這筆預約已取消/);
});

test('signing out after 前往付款 was pressed: nobody is taken to the payment page of that member', async () => {
  for (const [at, act, arg, path] of [['#/order-status', 'payAgain', undefined, /^\/guest\/order\/payments$/], ['#/account/orders/5', 'payOrder', 5, /^\/orders\/5\/payments$/]]) for (const out of [true, false]) {
    let pay; const t = await open({ docs: ALL }, { hash: '#/', signedIn: true, setup: (fx) => {
      fx.handle(/^\/guest\/checkout$/, () => made()); fx.handle(/^\/guest\/order$/, () => json(200, order())); fx.handle(/^\/orders\/5$/, () => json(200, order())); fx.handle(/^\/orders\/5\/shipments/, () => json(200, { shipments: [] }));
      fx.handle(/^\/auth\/logout$/, () => json(204, null));
    } });
    await t.go('#/checkout'); t.fill(); t.ui.submit('placeOrder'); await t.ui.flush();   // its payment page cannot be opened: the order is there to be paid
    t.fx.handle(path, () => new Promise((r) => { pay = r; })); await t.go(at); assert.match(t.ui.html(), new RegExp(`data-act="${act}"`)); const url = t.location.href;
    t.ui.click(act, arg); await t.ui.flush(); assert.ok(pay, 'asked');
    if (out) { await t.C.member.logout(); await t.ui.flush(); }
    pay(json(201, { redirect_url: 'https://pay.example.test/' })); await t.ui.flush();
    assert.equal(t.location.href, out ? url : 'https://pay.example.test/', `${act} ${out ? 'signed out' : 'still signed in'}`);
  }
});

/* ---------- a late redraw ---------- */

test('a late redraw keeps the text, the focus, the scrolled table and the line that is read; a changed text is drawn anew', async () => {
  const p = { docs: [doc('legal-privacy', { body: '<p>甲 <a href="https://a.example">乙</a></p><table><tbody><tr><td>x</td></tr></tbody></table>' })] };
  const t = await open(p), dom = domFor(t);
  await t.go('#/shop'); await t.go('#/legal/privacy');
  const q = (s) => t.appEl.querySelector(s), body = q('[data-legal-body]'), box = q('.legal__wide'), link = body.querySelector('a');
  assert.equal(box.getAttribute('tabindex'), '0');
  dom.top = -300; box.scrollLeft = 120; dom.focus(link); dom.next = -220;
  t.ui.click('openCart');
  assert.equal(q('[data-legal-body]'), body, 'the very same elements'); assert.equal(dom.active(), link); assert.equal(q('.legal__wide').scrollLeft, 120); assert.deepEqual(dom.scrolled, [80], 'what came in above is made up for');
  dom.focus(box); t.ui.click('closeCart'); assert.equal(dom.active(), box); assert.equal(body.querySelectorAll('.legal__wide').length, 1);
  for (const s of ['footer [data-legal="privacy"]', '.legal__back a']) { dom.focus(q(s)); t.ui.click('openCart'); assert.equal(dom.active(), q(s), s); assert.ok(dom.quiet, 'without a jump'); }
  p.docs = [doc('legal-privacy', { body: '<p>新的內文</p>' })]; await t.C.content.reload(); await t.ui.flush(); assert.notEqual(q('[data-legal-body]'), body); assert.match(q('[data-legal-body]').innerHTML, /新的內文/);
});

test('back at the checkout as a member: the focus stays on the link when the address book arrives', async () => {
  let book; const t = await open({ docs: ALL }, { hash: '#/', signedIn: true, setup: (fx) => fx.handle(/^\/me\/addresses/, () => new Promise((r) => { book = r; })) }), dom = domFor(t);
  await t.go('#/checkout'); book(json(200, { addresses: [] })); await t.ui.flush(); await t.go('#/legal/returns'); await t.go('#/checkout');
  const link = () => t.appEl.querySelector('.summary__go [data-legal="returns"]'); assert.equal(dom.active(), link());
  const before = link(); book(json(200, { addresses: [] })); await t.ui.flush(); assert.notEqual(link(), before, 'it was redrawn'); assert.equal(dom.active(), link());
});

/** #app as a small document: what render() needs to look things up, focus them and measure them. A detached element loses its focus and its scroll. */
function domFor(t) {
  const d = new MiniDocument(), P = Object.getPrototypeOf(d.createElement('p')), dom = { scrolled: [], top: 0, next: null, quiet: true };
  const all = (n) => n.childNodes.flatMap((c) => (c.nodeType === 1 ? [c, ...all(c)] : []));
  const one = (e, s) => { const m = /^([a-z]*\d?)((?:\.[\w-]+)*)((?:\[[^\]]+\])*)$/.exec(s); if (!m) throw new Error('selector ' + s);
    return (!m[1] || e.localName === m[1]) && m[2].split('.').filter(Boolean).every((c) => e.className.split(' ').includes(c)) &&
      [...m[3].matchAll(/\[([\w-]+)(?:(\^?)="([^"]*)")?\]/g)].every(([, k, pre, v]) => e.hasAttribute(k) && (v === undefined || (pre ? e.getAttribute(k).startsWith(v) : e.getAttribute(k) === v))); };
  const hit = (e, s) => { const parts = s.split(' '); if (!one(e, parts.pop())) return false; let a = e.parentNode; while (parts.length) { while (a && !(a.nodeType === 1 && one(a, parts.at(-1)))) a = a.parentNode; if (!a) return false; parts.pop(); } return true; };
  const inside = (e) => { while (e) { if (e === root) return true; e = e.parentNode; } return false; };
  const def = (o, k, v) => Object.defineProperty(o, k, { configurable: true, ...v });
  const root = d.createElement('div'); let active = null;
  def(P, 'querySelectorAll', { value(s) { return s.split(', ').flatMap((x) => all(this).filter((e) => hit(e, x))); } });
  def(P, 'querySelector', { value(s) { return this.querySelectorAll(s)[0] || null; } });
  def(P, 'contains', { value(e) { while (e) { if (e === this) return true; e = e.parentNode; } return false; } });
  def(P, 'replaceChild', { value(n, o) { const i = this.childNodes.indexOf(o); if (n.parentNode) n.parentNode.removeChild(n); this.childNodes[i] = n; n.parentNode = this; o.parentNode = null; } });
  def(P, 'insertBefore', { value(n, o) { this.childNodes.splice(this.childNodes.indexOf(o), 0, n); n.parentNode = this; } });
  def(P, 'tagName', { get() { return this.nodeName; } }); def(P, 'attributes', { get() { return [...this.attrs].map(([name, value]) => ({ name, value })); } });
  def(P, 'dataset', { get() { return Object.fromEntries([...this.attrs].filter(([k]) => k.startsWith('data-')).map(([k, v]) => [k.slice(5), v])); } });
  def(P, 'focus', { value(o) { dom.quiet = !!(o && o.preventScroll); active = this; } });
  def(P, 'scrollWidth', { get() { return 500; } }); def(P, 'clientWidth', { get() { return 300; } });
  def(P, 'getBoundingClientRect', { value() { return { top: dom.top }; } });
  const set = (h) => { all(root).forEach((e) => { if (e.className === 'legal__wide') e.scrollLeft = 0; }); active = null; root.textContent = ''; const b = parseHtml(d, h).body; while (b.firstChild) root.appendChild(b.firstChild); if (dom.next !== null) { dom.top = dom.next; dom.next = null; } };
  let html = t.appEl.innerHTML; set(html);
  def(t.appEl, 'innerHTML', { get: () => html, set(v) { html = v; set(v); } });
  t.appEl.querySelector = (s) => root.querySelector(s); t.appEl.querySelectorAll = (s) => root.querySelectorAll(s);
  def(t.sb.document, 'activeElement', { get: () => (active && inside(active) ? active : null) });
  t.sb.document.createElement = (n) => d.createElement(n); t.sb.DOMParser = class { parseFromString(h) { return parseHtml(d, h); } };
  t.sb.scrollBy = (x, y) => dom.scrolled.push(y);
  dom.focus = (e) => { active = e; }; dom.active = () => t.sb.document.activeElement;
  return dom;
}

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
