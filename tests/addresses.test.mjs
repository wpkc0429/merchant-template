// Member address book and the saved address at checkout. Feature off (404) = nothing on any screen and one question per page load; the list,
// add / edit / delete with every refusal, an address deleted meanwhile, lost connections (re-read, never a blind repeat), the checkout
// prefill, and nothing of one member left for the next person.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shop, json, errBody, invalid, order, plain } from './shop-helpers.mjs';

const RE = /^\/me\/addresses/;
const row = (id, over = {}) => ({ id, label: null, recipient_name: '王小明', phone: '0912345678', line1: '台北市中正區測試路 1 號', line2: null, city: '', postal_code: '', country: '', is_default: false, created_at: 'x', updated_at: 'x', ...over });
const HOME = row(1, { label: '家裡', is_default: true }), OFFICE = row(2, { label: '公司', recipient_name: '陳大文', phone: '0922333444', line1: '測試大道 2 號', line2: '3 樓', city: '台中市西區', postal_code: '403' });

// A small book that behaves like the platform (default first, first one default, whole replacement).
function book(rows) {
  const b = { rows: rows.map((r) => ({ ...r })), next: 50, fail: null };
  b.list = () => b.rows.slice().sort((x, y) => (y.is_default - x.is_default) || (x.id - y.id));
  b.setup = (fx) => {
    fx.handle(/^\/me\/addresses(?:\/(\d+))?$/, ({ m, body, init, auth }) => {
      if (auth !== 'Bearer acc_1') return errBody(401, 'unauthorized');
      const method = init.method || 'GET', id = Number(m[1]);
      if (b.fail) { const r = b.fail(method, id); if (r) return r; }
      if (method === 'GET') return json(200, { addresses: b.list() });
      const cur = b.rows.find((r) => r.id === id);
      if (id && !cur) return errBody(404, 'not_found');
      if (method === 'DELETE') { b.rows = b.rows.filter((r) => r !== cur); if (cur.is_default && b.rows[0]) b.rows[0].is_default = true; return json(204, null); }
      if (body.is_default) b.rows.forEach((r) => { r.is_default = false; });
      const next = { ...row(id || b.next++), label: null, line2: null, ...body, is_default: body.is_default || (cur ? cur.is_default : !b.rows.length) };
      if (cur) Object.assign(cur, next); else b.rows.push(next);
      return json(cur ? 200 : 201, next);
    });
    fx.handle(/^\/guest\/checkout$/, () => json(201, { order: order(), order_access_token: 'tok' }));
    fx.handle(/^\/guest\/order\/payments$/, () => json(201, { redirect_url: 'https://pay.example.test/x' }));
  };
  return b;
}
const open = async (b, hash = '#/account/addresses', o = {}) => { const t = await shop({ signedIn: true, setup: b.setup, ...o }); await t.go(hash); return t; };
const set = (t, k, v) => t.ui.input('input:addr:' + k, v);
const val = (t, k) => (new RegExp(`id="f-${k}"[^>]*value="([^"]*)"`).exec(t.ui.html()) || [])[1];

test('feature off (404): no link, no page, checkout as before, and asked only once per page load', async () => {
  const t = await shop({ signedIn: true });
  for (const h of ['#/account', '#/', '#/account', '#/checkout', '#/', '#/checkout']) { await t.go(h); assert.doesNotMatch(t.ui.html(), /收件地址|已存的地址|addresses/, h); }
  await t.go('#/account/addresses');
  assert.equal(t.location.hash, '#/account', 'the unknown address goes to the account page, as before');
  assert.equal(t.calls('GET', RE).length, 1);
  const slow = (fx) => fx.handle(/^\/me\/addresses$/, () => new Promise((r) => setTimeout(() => r(errBody(404, 'not_found')), 40)));
  const u = await shop({ hash: '#/login', setup: slow });   // signing in on the page runs the account screen twice
  u.ui.input('input:auth:email', 'amy@example.com'); u.ui.input('input:auth:password', 'password1'); u.ui.submit('doLogin'); await u.ui.sleep(120);
  assert.equal(u.location.hash, '#/account'); assert.equal(u.calls('GET', RE).length, 1);
});

test('a guest never asks for addresses', async () => {
  const t = await shop({ setup: book([HOME]).setup });
  for (const h of ['#/account', '#/checkout', '#/']) await t.go(h);
  assert.equal(t.calls('GET', RE).length, 0);
  assert.doesNotMatch(t.ui.html(), /已存的地址/);
});

test('list: link from the account page, the default is marked, hostile text stays text', async () => {
  const t = await open(book([HOME, row(3, { label: '<img src=x>', line1: '<b>x</b>' })]), '#/account');
  assert.match(t.ui.html(), /href="#\/account\/addresses">收件地址/);
  await t.go('#/account/addresses');
  assert.match(t.ui.html(), /家裡<span class="addr-list__tag">預設/);
  assert.doesNotMatch(t.ui.html(), /<img src=x>|<b>x/);
  const e = await open(book([]));
  assert.match(e.ui.text(), /還沒有存地址/);
});

test('list fails: a message and a retry that works', async () => {
  const b = book([HOME]); b.fail = () => errBody(500, 'internal');
  const t = await open(b);
  assert.match(t.ui.html(), /data-act="addrRetry"/);
  b.fail = null; t.ui.click('addrRetry'); await t.ui.flush();
  assert.match(t.ui.text(), /家裡/);
});

test('add: checked here first, the request shape, double press, and the list is read again', async () => {
  const b = book([HOME]), t = await open(b);
  t.ui.click('addrNew'); t.ui.submit('addrSave'); await t.ui.flush();
  assert.match(t.ui.text(), /請填寫收件人.*請填寫正確的手機號碼.*請填寫完整地址/);
  assert.equal(t.calls('POST', RE).length, 0);
  set(t, 'name', ' 陳大文 '); set(t, 'phone', '0922 333 444'); set(t, 'line1', '高雄市測試街 9 號'); set(t, 'label', '公司');
  const lists = t.calls('GET', RE).length;
  t.ui.submit('addrSave'); t.ui.submit('addrSave'); await t.ui.flush();
  assert.deepEqual(plain(t.calls('POST', RE).map((r) => r.body)), [{ recipient_name: '陳大文', phone: '0922 333 444', line1: '高雄市測試街 9 號', city: '', postal_code: '', country: '', label: '公司' }]);
  assert.match(t.ui.text(), /地址已儲存。/);
  assert.equal(t.calls('GET', RE).length, lists + 1);
});

test('edit replaces the whole address: the fields this form usually hides are shown when filled and are kept', async () => {
  const b = book([HOME, OFFICE]), t = await open(b);
  t.ui.click('addrEdit', 1);
  assert.doesNotMatch(t.ui.html(), /郵遞區號|設為預設地址/, 'a plain address, already the default');
  t.ui.click('addrClose'); t.ui.click('addrEdit', 2);
  assert.match(t.ui.html(), /id="ad-city"[^>]*value="台中市西區"/);
  set(t, 'name', '林小姐'); set(t, 'isDefault', undefined);
  t.ui.input('input:addr:isDefault', '', { type: 'checkbox', checked: true });
  t.ui.submit('addrSave'); await t.ui.flush();
  assert.deepEqual(plain(t.calls('PUT', RE)[0].body), { recipient_name: '林小姐', phone: '0922333444', line1: '測試大道 2 號', line2: '3 樓', city: '台中市西區', postal_code: '403', country: '', label: '公司', is_default: true });
  assert.match(t.ui.html(), /公司<span class="addr-list__tag">預設/);
});

test('refusals: limit, a field, rate limit, signed out; what was typed stays', async () => {
  for (const [answer, text] of [[errBody(409, 'address_limit'), /已經存到上限/], [invalid('/recipient_name'), /這個欄位有不能使用的內容/], [errBody(422, 'validation_failed'), /請確認輸入內容/]]) {
    const b = book([HOME]), t = await open(b);
    b.fail = (m) => (m === 'POST' ? answer : null);
    t.ui.click('addrNew'); set(t, 'name', '陳大文'); set(t, 'phone', '0922333444'); set(t, 'line1', '高雄市測試街 9 號');
    t.ui.submit('addrSave'); await t.ui.flush();
    assert.match(t.ui.text(), text);
    assert.match(t.ui.html(), /value="高雄市測試街 9 號"/);
  }
});

for (const [how, answer] of [['no answer', () => Promise.reject(new Error('offline'))], ['answer cut off', () => json(201, null)]]) test('lost connection while adding (' + how + '): the list is read again and nothing is sent twice', async () => {
  const b = book([HOME]), t = await open(b);
  b.fail = (m) => (m === 'POST' ? answer() : null);
  t.ui.click('addrNew'); set(t, 'name', '陳大文'); set(t, 'phone', '0922333444'); set(t, 'line1', '高雄市測試街 9 號');
  const lists = t.calls('GET', RE).length;
  t.ui.submit('addrSave'); await t.ui.flush();
  assert.equal(t.calls('POST', RE).length, 1);
  assert.equal(t.calls('GET', RE).length, lists + 1);
  assert.match(t.ui.text(), /不確定有沒有存好/);
});

test('edited address was deleted in another tab: said, and saving again adds it as a new one', async () => {
  const b = book([HOME, OFFICE]), t = await open(b);
  t.ui.click('addrEdit', 2); b.rows = [b.rows[0]];
  t.ui.submit('addrSave'); await t.ui.flush();
  assert.match(t.ui.text(), /這個地址已經被刪除了/);
  t.ui.submit('addrSave'); await t.ui.flush();
  assert.equal(t.calls('POST', RE).length, 1);
  assert.match(t.ui.text(), /地址已儲存/);
});

test('delete asks first, sends once, and the new default comes from the platform; already gone counts as deleted', async () => {
  const b = book([HOME, OFFICE]), t = await open(b);
  t.ui.click('addrAsk', 1); await t.ui.flush();
  assert.match(t.ui.text(), /確定要刪除這個地址/);
  assert.equal(t.calls('DELETE', RE).length, 0);
  t.ui.click('addrKeep'); t.ui.click('addrDelete'); await t.ui.flush();
  assert.equal(t.calls('DELETE', RE).length, 0, 'kept: a stray press deletes nothing');
  t.ui.click('addrAsk', 1); t.ui.click('addrDelete'); t.ui.click('addrDelete'); await t.ui.flush();
  assert.equal(t.calls('DELETE', RE).length, 1);
  assert.match(t.ui.html(), /公司<span class="addr-list__tag">預設/);
  b.rows = [];
  t.ui.click('addrAsk', 2); t.ui.click('addrDelete'); await t.ui.flush();
  assert.match(t.ui.text(), /地址已刪除.*還沒有存地址/);
});

test('checkout: the default address is filled in, another can be chosen, and the order carries what the fields show', async () => {
  const t = await open(book([HOME, OFFICE]), '#/checkout');
  assert.match(t.ui.html(), /<option value="1" selected>家裡：王小明/);
  assert.equal(val(t, 'addr'), '台北市中正區測試路 1 號');
  t.ui.input('input:saved', '2');
  assert.equal(val(t, 'addr'), '403 台中市西區測試大道 2 號 3 樓');
  t.type('phone', '0955666777');
  assert.match(t.ui.html(), /<option value="" selected>自己填寫/, 'edited by hand: no longer the saved one');
  t.ui.submit('placeOrder'); await t.ui.flush();
  assert.deepEqual(plain(t.calls('POST', /^\/guest\/checkout$/)[0].body.shipping_address), { recipient_name: '陳大文', phone: '0955666777', line1: '403 台中市西區測試大道 2 號 3 樓' });
});

test('checkout: something already typed is never overwritten; a pick-up shop gets no street address', async () => {
  const b = book([HOME]), t = await shop({ signedIn: true, setup: b.setup });
  t.type('name', '別人'); await t.go('#/checkout');
  assert.equal(val(t, 'name'), '別人'); assert.equal(val(t, 'addr'), '');
  const s = await open(book([HOME]), '#/checkout');
  s.ui.click('setShip', 2);
  assert.equal(val(s, 'addr'), ''); assert.equal(val(s, 'name'), '王小明');
  s.ui.click('setShip', 1);
  assert.equal(val(s, 'addr'), '台北市中正區測試路 1 號');
});

test('address removed or changed meanwhile: coming back to checkout shows the book as it is now', async () => {
  const b = book([HOME, OFFICE]), t = await open(b, '#/checkout');
  t.ui.input('input:saved', '2'); await t.go('#/');
  b.rows = b.rows.filter((r) => r.id === 1); await t.go('#/checkout');
  assert.equal(val(t, 'name'), '王小明', 'the deleted one is gone, the default takes its place');
  b.rows[0].line1 = '台北市信義區新家路 5 號'; await t.go('#/'); await t.go('#/checkout');
  assert.equal(val(t, 'addr'), '台北市信義區新家路 5 號');
  b.rows = []; await t.go('#/'); await t.go('#/checkout');
  assert.equal(val(t, 'addr'), ''); assert.doesNotMatch(t.ui.html(), /已存的地址/);
});

test('the list arriving while an order is being sent changes nothing in the form', async () => {
  const b = book([HOME]); let release; b.fail = (m) => (m === 'GET' ? new Promise((r) => { release = () => r(json(200, { addresses: b.list() })); }) : null);
  const t = await shop({ signedIn: true, setup: (fx) => { b.setup(fx); fx.handle(/^\/guest\/checkout$/, () => new Promise(() => {})); } });
  await t.go('#/checkout'); t.fill(); t.ui.submit('placeOrder'); await t.ui.flush(); release(); await t.ui.flush();
  assert.equal(val(t, 'name'), '王小明');
  assert.match(t.ui.html(), /id="f-saved"[^>]*disabled/);
});

test('signing out removes the member name, phone and address from the checkout form', async () => {
  const t = await open(book([HOME]), '#/checkout');
  t.type('name', '王小明2');   // edited by hand after the prefill: still this member's data
  await t.C.member.logout(); await t.ui.flush(); await t.go('#/'); await t.go('#/checkout');
  assert.deepEqual([val(t, 'name'), val(t, 'phone'), val(t, 'addr')], ['', '', '']);
  assert.doesNotMatch(t.ui.html(), /已存的地址|測試路/);
});

const fillNew = (t) => { t.ui.click('addrNew'); set(t, 'name', '陳大文'); set(t, 'phone', '0922333444'); set(t, 'line1', '高雄市測試街 9 號'); };
// Holds the write of one method back until release() is called; the book then answers (or fails) as usual.
function hold(b, method, answer) { let go; b.fail = (m, id) => (m !== method ? null : new Promise((r) => { go = () => { b.fail = null; r(answer ? answer() : write(b, m, id)); }; })); return { release: () => go() }; }
function write(b, m, id) { if (m === 'DELETE') { b.rows = b.rows.filter((r) => r.id !== id); return json(204, null); } const r = row(90, { recipient_name: '陳大文', line1: '高雄市測試街 9 號' }); b.rows.push(r); return json(201, r); }

test('delete, then leave and come back before the answer: it ends, is told, the list is right, and the buttons work again', async () => {
  for (const [answer, want] of [[null, /地址已刪除。/], [() => errBody(503, 'x'), /不確定有沒有刪除/], [() => errBody(429, 'rate_limited'), /剛才的地址沒有刪除，請再試一次。/]]) for (const when of ['back', 'away']) {
    const b = book([HOME, OFFICE]), t = await open(b), h = hold(b, 'DELETE', answer);
    t.ui.click('addrAsk', 2); t.ui.click('addrDelete'); await t.ui.flush();
    await t.go('#/account');
    if (when === 'away') { h.release(); await t.ui.flush(); }
    await t.go('#/account/addresses');
    if (when === 'back') { h.release(); await t.ui.flush(); }
    assert.match(t.ui.text(), want, when);
    assert[answer ? 'match' : 'doesNotMatch'](t.ui.text(), /公司/);
    t.ui.click('addrAsk', 1); assert.match(t.ui.text(), /確定要刪除這個地址/, 'not stuck');
    assert.doesNotMatch(t.ui.html(), /刪除中|data-act="addrDelete" disabled/);
  }
});

test('save, then the page is entered again or left before the answer: never stuck, always told, and a form opened since is left alone', async () => {
  for (const [answer, want] of [[null, /地址已儲存。/], [() => errBody(422, 'validation_failed'), /剛才的地址沒有存好，請再試一次。/]]) for (const when of ['back', 'away']) {
    const b = book([HOME]), t = await open(b), h = hold(b, 'POST', answer);
    fillNew(t); t.ui.submit('addrSave'); await t.ui.flush();
    await t.go('#/account');
    if (when === 'away') { h.release(); await t.ui.flush(); }
    await t.go('#/account/addresses');
    if (when === 'back') { t.ui.click('addrNew'); set(t, 'name', '新的人'); h.release(); await t.ui.flush(); assert.match(t.ui.html(), /value="新的人"/); t.ui.click('addrClose'); }
    assert.match(t.ui.text(), want, when); assert.equal(/高雄市測試街/.test(t.ui.text()), !answer);
  }
  const b = book([HOME]), t = await open(b), h = hold(b, 'POST');
  fillNew(t); t.ui.submit('addrSave'); await t.ui.flush(); await t.go('#/account/addresses?x=1');
  h.release(); await t.ui.flush();
  assert.doesNotMatch(t.ui.text(), /儲存中/); assert.match(t.ui.text(), /地址已儲存。/);
});

test('an answer that arrives after signing out tells the next person nothing', async () => {
  const b = book([HOME, OFFICE]), t = await open(b), h = hold(b, 'DELETE');
  t.ui.click('addrAsk', 2); t.ui.click('addrDelete'); await t.ui.flush();
  await t.C.member.logout(); await t.ui.flush(); h.release(); await t.ui.flush();
  await t.C.member.login({ email: 'amy@example.com', password: 'password1' }); await t.ui.flush(); await t.go('#/account/addresses');
  assert.doesNotMatch(t.ui.text(), /地址已刪除/);
});

test('the default address arriving while an order is being sent stays out of an empty form', async () => {
  const b = book([HOME]); let release; b.fail = (m) => (m === 'GET' ? new Promise((r) => { release = () => { b.fail = null; r(json(200, { addresses: b.list() })); }; }) : null);
  const t = await shop({ signedIn: true, setup: (fx) => { b.setup(fx); fx.handle(/^\/guest\/checkout$/, () => new Promise(() => {})); } });
  await t.go('#/checkout'); t.fill(); t.ui.submit('placeOrder'); await t.ui.flush();
  for (const k of ['name', 'phone', 'addr']) t.type(k, '');   // nothing typed any more: only the lock keeps the default out
  release(); await t.ui.flush(); t.ui.click('noop');
  assert.deepEqual([val(t, 'name'), val(t, 'phone'), val(t, 'addr')], ['', '', '']);
  assert.match(t.ui.html(), /<option value="" selected>自己填寫/);
});

test('checkout: hostile text in a saved address stays text in the choice', async () => {
  const t = await open(book([row(1, { label: '</option><img src=x onerror=1>', recipient_name: '<b>n</b>', line1: '"><i>l</i>' })]), '#/checkout');
  assert.match(t.ui.html(), /id="f-saved"/);
  assert.doesNotMatch(t.ui.html(), /<img src=x|<b>n|<i>l/); assert.match(t.ui.html(), /&lt;img src=x/);
});

test('another member in the same tab: nothing of the first one stays, on the address page and in the checkout form', async () => {
  const b = book([HOME]); let mail = 'amy@example.com';
  const t = await shop({ signedIn: true, setup: (fx) => { b.setup(fx); fx.handle(/^\/me$/, () => json(200, { id: 7, email: mail })); } });
  await t.go('#/checkout'); assert.equal(val(t, 'name'), '王小明');
  b.fail = () => new Promise(() => {});   // the new member's own list never arrives
  mail = 'bob@example.com'; await t.C.member.login({ email: mail, password: 'password1' }); await t.ui.flush();
  assert.equal(t.C.member.status().email, mail);
  assert.deepEqual([val(t, 'name'), val(t, 'phone'), val(t, 'addr')], ['', '', '']);
  assert.doesNotMatch(t.ui.html(), /王小明|測試路/);
  await t.go('#/account/addresses'); assert.doesNotMatch(t.ui.html(), /王小明|測試路/);
});

test('core: maybeSent only when the write may have arrived; a bad id sends nothing; the address never reaches storage or a log', async () => {
  const b = book([HOME]), t = await open(b);
  b.fail = (m) => (m === 'GET' ? null : errBody(503, 'x'));
  assert.deepEqual(plain(await t.C.member.saveAddress({ name: 'a', phone: '1', line1: 'b' })), { ok: false, reason: 'server', maybeSent: true });
  const n = t.fx.log.length;
  assert.equal((await t.C.member.deleteAddress('1/../2')).reason, 'not_found');
  assert.equal((await t.C.member.saveAddress({ id: 'x' })).reason, 'not_found');
  assert.equal(t.fx.log.length, n);
  assert.ok(!JSON.stringify([t.writes, t.logs]).includes('測試路'));
});
