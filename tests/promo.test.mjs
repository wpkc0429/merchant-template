// Discount code at checkout: the site switch (off = the page and the request are exactly as before), the request, every refusal, the amounts
// after the order exists (always the platform's), a code the platform ignored, double press. Core and screens together, fake platform.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shop, json, errBody, invalid, order, plain } from './shop-helpers.mjs';

const ON = { promoCodes: true };
const created = (over) => json(201, { order: order(over), order_access_token: 'tok-5', token_type: 'Bearer', expires_in: 86400 });
const withCode = { promo_code: 'SAVE100', promo_discount_amount: 100, discount_amount: 150, member_tier_name: '銀卡', total_amount: 950 };
const checkouts = (t) => t.calls('POST', /^\/guest\/checkout$/);
async function open(answer, config = ON) {
  const t = await shop({ config, setup: (fx) => {
    fx.handle(/^\/guest\/checkout$/, answer);
    fx.handle(/^\/guest\/order\/payments$/, () => json(201, { redirect_url: 'https://pay.example.test/x' }));
  } });
  await t.go('#/checkout'); t.fill();
  return t;
}

test('switch off: no field, no promo_code in the request, even when a design passes one; straight on to payment as before', async () => {
  for (const config of [{}, { promoCodes: false }, { promoCodes: 'true' }]) {
    const t = await open(() => created(), config);
    assert.equal(t.C.checkout.promoEnabled(), false);
    assert.doesNotMatch(t.ui.html(), /折扣碼|f-promo/);
    t.type('promo', 'SAVE100');
    t.ui.submit('placeOrder'); await t.ui.flush();
    assert.equal('promo_code' in checkouts(t)[0].body, false);
    assert.equal(t.location.href, 'https://pay.example.test/x');
  }
});

test('switch on, field left empty (or spaces): the request has no promo_code and the flow is the usual one', async () => {
  const t = await open(() => created());
  assert.match(t.ui.html(), /id="f-promo"/);
  t.type('promo', '   ');
  t.ui.submit('placeOrder'); await t.ui.flush();
  assert.equal('promo_code' in checkouts(t)[0].body, false);
  assert.equal(t.location.href, 'https://pay.example.test/x');
});

test('a code: only the trimmed text is sent, no amount; the platform amounts are shown before paying', async () => {
  const t = await open(() => created(withCode));
  t.type('promo', '  save100 ');
  t.ui.submit('placeOrder'); await t.ui.flush();
  const b = checkouts(t)[0].body;
  assert.equal(b.promo_code, 'save100');
  assert.ok(!Object.keys(b).some((k) => /amount|total|discount/.test(k)), 'no amounts are sent');
  assert.equal(t.calls('POST', /payments$/).length, 0, 'nobody is sent to pay before seeing the amount');
  const x = t.ui.text();
  for (const w of ['折扣碼已經套用', '商品小計 NT$1,000', '會員折扣（銀卡） −NT$50', '折扣碼折抵（SAVE100） −NT$100', '運費 NT$100', '應付金額 NT$950']) assert.ok(x.includes(w), w + ' in ' + x);
  t.ui.click('payAgain'); t.ui.click('payAgain'); await t.ui.flush();
  assert.equal(t.calls('POST', /payments$/).length, 1, 'a double press starts one payment');
  assert.equal(t.location.href, 'https://pay.example.test/x');
});

test('the platform ignored the code (its feature is off): said plainly, never as a discount', async () => {
  const t = await open(() => created());
  t.type('promo', 'SAVE100');
  t.ui.submit('placeOrder'); await t.ui.flush();
  assert.match(t.ui.text(), /折扣碼沒有套用到這筆訂單/);
  assert.match(t.ui.text(), /應付金額 NT\$1,100/);
  assert.doesNotMatch(t.ui.text(), /折扣碼折抵/);
  assert.equal(t.calls('POST', /payments$/).length, 0);
});

test('refused at order time (wrong, expired, used up: one 422): the message is at the field, the bag and the form stay, emptying it works', async () => {
  let n = 0;
  const t = await open(() => (n++ ? created() : invalid('/promo_code', 'promo code is not valid')));
  t.type('promo', 'OLD');
  t.ui.submit('placeOrder'); await t.ui.flush();
  assert.match(t.ui.html(), /id="e-promo">這組折扣碼目前不能使用/);
  assert.doesNotMatch(t.ui.text(), /not valid/);
  assert.equal(t.C.cart.count(), 1);
  t.type('promo', '');
  assert.doesNotMatch(t.ui.text(), /這組折扣碼目前不能使用/, 'the message goes when the text changes');
  t.ui.submit('placeOrder'); await t.ui.flush();
  assert.equal(checkouts(t).length, 2);
  assert.equal('promo_code' in checkouts(t)[1].body, false);
  assert.equal(checkouts(t)[1].headers['Idempotency-Key'], checkouts(t)[0].headers['Idempotency-Key'], 'nothing was created: the same attempt');
});

test('too many tries (429): says what to do; without a code the old sentence stays', async () => {
  const t = await open(() => errBody(429, 'rate_limited'));
  t.type('promo', 'GUESS');
  t.ui.submit('placeOrder'); await t.ui.flush();
  assert.match(t.ui.text(), /先清空折扣碼再送出/);
  t.type('promo', '');
  t.ui.submit('placeOrder'); await t.ui.flush();
  assert.match(t.ui.text(), /請求過於頻繁，請稍後再試/);
});

test('double press while sending: one order', async () => {
  let release;
  const t = await open(() => new Promise((r) => { release = () => r(created(withCode)); }));
  t.type('promo', 'SAVE100');
  t.ui.submit('placeOrder'); t.ui.submit('placeOrder'); await t.ui.flush();
  assert.equal(checkouts(t).length, 1);
  release(); await t.ui.flush();
  assert.match(t.ui.text(), /折扣碼已經套用/);
});

test('order pages: the code has its own row and is not counted as a member discount; hostile text stays text', async () => {
  const o = order({ ...withCode, member_tier_name: '銀卡', promo_code: '<img src=x>' });
  const t = await shop({ signedIn: true, setup: (fx) => { fx.handle(/^\/orders\/5$/, () => json(200, o)); fx.handle(/^\/orders\/5\/shipments/, () => json(200, { shipments: [] })); } });
  await t.go('#/account/orders/5');
  assert.match(t.ui.text(), /會員折扣（銀卡） −NT\$50/);
  assert.match(t.ui.html(), /折扣碼折抵（&lt;img src=x&gt;）<\/span><span>−NT\$100/);
  const g = await shop({ setup: (fx) => fx.handle(/^\/orders\/5$/, () => json(200, order({ discount_amount: 80, member_tier_name: '銀卡' }))), signedIn: true });
  await g.go('#/account/orders/5');
  assert.match(g.ui.text(), /會員折扣（銀卡） −NT\$80/);
  assert.doesNotMatch(g.ui.text(), /折扣碼/);
});

test('core result: without a code the created order has exactly the old keys', async () => {
  const t = await shop({ config: ON, setup: (fx) => fx.handle(/^\/guest\/checkout$/, () => created()) });
  const form = { email: 'g@example.com', name: 'n', phone: '0912345678', addr: 'a', date: '' };
  assert.deepEqual(plain(await t.C.checkout.placeOrder({ key: 'k', form, shipId: 1 })), { kind: 'created', order: { id: 5, subtotal: 1000, shipFee: 100, total: 1100 }, token: 'tok-5' });
});

test('the rest of the discount is called 會員折扣 only with a member level and no bundle promotion; the bundle reaches both screens', async () => {
  for (const [over, want] of [[{ member_tier_name: '銀卡' }, '會員折扣（銀卡） −NT$50'], [{ member_tier_name: null }, '其他折扣 −NT$50'], [{ member_tier_name: '銀卡', promotions: [] }, '會員折扣（銀卡） −NT$50'],
    [{ member_tier_name: '銀卡', promotions: [{ name: '兩件組' }] }, '其他折扣 −NT$50'], [{ member_tier_name: null, promotions: [{ name: '兩件組' }] }, '其他折扣 −NT$50']]) {
    const t = await open(() => created({ ...withCode, ...over }));
    t.type('promo', 'SAVE100'); t.ui.submit('placeOrder'); await t.ui.flush();
    assert.ok(t.ui.text().includes(want), want + ' in ' + t.ui.text());
    const m = await shop({ signedIn: true, setup: (fx) => fx.handle(/^\/orders\/5$/, () => json(200, order({ ...withCode, ...over }))) });
    await m.go('#/account/orders/5');
    assert.ok(m.ui.text().includes(want), want + ' in ' + m.ui.text());
    if (want.startsWith('其他')) for (const x of [t, m]) assert.doesNotMatch(x.ui.text(), /會員折扣/);
  }
});

test('same attempt with other content (422 idempotency_key_reused): said that an order may exist, not "check the network"; the key stays until checkout is entered again', async () => {
  const answers = [() => Promise.reject(new Error('timeout')), () => errBody(422, 'idempotency_key_reused'), () => errBody(422, 'idempotency_key_reused'), () => created()];
  let n = 0;
  const t = await open(() => answers[n++]());
  t.type('promo', 'SAVE100'); t.ui.submit('placeOrder'); await t.ui.flush();
  assert.match(t.ui.text(), /還不確定剛才的訂單有沒有成立/);
  t.type('promo', ''); t.ui.submit('placeOrder'); await t.ui.flush();
  assert.match(t.ui.text(), /可能已經成立訂單.*請先查看你的訂單或 email 信箱/); assert.doesNotMatch(t.ui.text(), /還不確定|沒有送出/);
  t.ui.submit('placeOrder'); await t.ui.flush();
  const keys = () => checkouts(t).map((c) => c.headers['Idempotency-Key']);
  assert.equal(new Set(keys()).size, 1, 'no new key behind the shopper\'s back');
  assert.equal(t.C.cart.count(), 1);
  await t.go('#/'); await t.go('#/checkout'); t.ui.submit('placeOrder'); await t.ui.flush();
  assert.equal(new Set(keys()).size, 2, 'leaving checkout and coming back is the way on');
});

test('the earlier attempt is still running (409): wait and press again, not "check the network"', async () => {
  const t = await open(() => errBody(409, 'idempotency_key_in_progress'));
  t.ui.submit('placeOrder'); await t.ui.flush();
  assert.match(t.ui.text(), /還在處理，請稍等一下再按一次/); assert.doesNotMatch(t.ui.text(), /網路連線/);
});

test('storage blocked: the confirm screen pays with the token of its own order', async () => {
  const t = await open(() => created(withCode));
  t.sb.sessionStorage.setItem = () => { throw new Error('blocked'); };
  t.type('promo', 'SAVE100'); t.ui.submit('placeOrder'); await t.ui.flush();
  assert.equal(t.C.checkout.getOrderToken(), '');
  t.ui.click('payAgain'); await t.ui.flush();
  assert.deepEqual(t.calls('POST', /payments$/).map((c) => c.auth), ['Bearer tok-5']);
  assert.equal(t.location.href, 'https://pay.example.test/x');
  assert.ok(!t.ui.html().includes('tok-5'), 'never on the page');
});

test('paying from the order page or the confirm screen: the order that is shown, even when another token was stored meanwhile', async () => {
  const read = (fx) => fx.handle(/^\/guest\/order$/, ({ auth }) => json(200, order({ id: Number(auth.slice(-1)) })));
  const g = await shop({ cart: false, setup: (fx) => { read(fx); fx.handle(/payments$/, () => json(201, { redirect_url: 'https://pay.example.test/x' })); } });
  g.session.set('shopcommerce:orderAccessToken', 'tok-5'); await g.go('#/order-status');
  assert.match(g.ui.text(), /訂單 #5/);
  g.session.set('shopcommerce:orderAccessToken', 'tok-6');
  g.ui.click('payAgain'); await g.ui.flush();
  assert.deepEqual(g.calls('POST', /payments$/).map((c) => c.auth), ['Bearer tok-5']);
  const t = await open(() => created(withCode));
  t.type('promo', 'SAVE100'); t.ui.submit('placeOrder'); await t.ui.flush();
  t.session.set('shopcommerce:orderAccessToken', 'tok-6');
  t.ui.click('payAgain'); await t.ui.flush();
  assert.deepEqual(t.calls('POST', /payments$/).map((c) => c.auth), ['Bearer tok-5']);
});

test('order page: a slow answer about the previous token never replaces the newer one', async () => {
  const wait = {};
  const g = await shop({ cart: false, setup: (fx) => fx.handle(/^\/guest\/order$/, ({ auth }) => new Promise((r) => { wait[auth.slice(-1)] = () => r(json(200, order({ id: Number(auth.slice(-1)) }))); })) });
  g.session.set('shopcommerce:orderAccessToken', 'tok-5'); await g.go('#/order-status');
  await g.go('#/'); g.session.set('shopcommerce:orderAccessToken', 'tok-6'); await g.go('#/order-status');
  wait[6](); await g.ui.flush(); wait[5](); await g.ui.flush();
  assert.match(g.ui.text(), /訂單 #6/);
});

const KEYS = ['shopcommerce:orderAccessToken', 'shopcommerce:orderAccessOrderId'];
const memberShop = async (o = {}) => { const t = await shop({ signedIn: true, config: ON, setup: (fx) => { fx.handle(/^\/guest\/order$/, () => json(200, order())); if (o.setup) o.setup(fx); } }); KEYS.forEach((k) => t.session.set(k, k === KEYS[0] ? 'tok-5' : '5')); return t; };

test('signing out: the code leaves the form and the order access token is gone, so the next person sees, pays and cancels nothing', async () => {
  const t = await memberShop();
  await t.go('#/checkout'); t.type('promo', 'SECRET9');
  await t.go('#/order-status'); assert.match(t.ui.text(), /訂單 #5/);
  await t.C.member.logout(); await t.ui.flush();
  assert.doesNotMatch(t.ui.text(), /訂單 #5/, 'also off the screen that is open'); assert.match(t.ui.text(), /找不到這筆訂單/);
  assert.deepEqual(KEYS.map((k) => t.session.has(k)), [false, false]);
  await t.go('#/checkout'); assert.match(t.ui.html(), /id="f-promo"/); assert.doesNotMatch(t.ui.html(), /SECRET9/);
});

test('another member in the same tab: same as signing out; a guest who signs in keeps the order token', async () => {
  let mail = 'amy@example.com';
  const t = await memberShop({ setup: (fx) => fx.handle(/^\/me$/, () => json(200, { id: 7, email: mail })) });
  await t.go('#/checkout'); t.type('promo', 'SECRET9');
  mail = 'bob@example.com'; await t.C.member.login({ email: mail, password: 'password1' }); await t.ui.flush();
  assert.equal(t.C.member.status().email, mail);
  assert.deepEqual(KEYS.map((k) => t.session.has(k)), [false, false]); assert.doesNotMatch(t.ui.html(), /SECRET9/);
  const g = await shop({}); g.session.set(KEYS[0], 'tok-5');
  await g.C.member.login({ email: 'amy@example.com', password: 'password1' }); await g.ui.flush();
  assert.equal(g.session.get(KEYS[0]), 'tok-5');
});

test('signed out while the order was on its way: its token is not stored for the next person', async () => {
  let release;
  const t = await memberShop({ setup: (fx) => { fx.handle(/^\/guest\/checkout$/, () => new Promise((r) => { release = () => r(created()); })); } });
  await t.go('#/checkout'); t.fill(); t.ui.submit('placeOrder'); await t.ui.flush();
  await t.go('#/'); await t.C.member.logout(); await t.ui.flush(); release(); await t.ui.flush();
  assert.deepEqual(KEYS.map((k) => t.session.has(k)), [false, false]);
});

test('the confirm screen of a member order goes away when that member signs out in another tab', async () => {
  const t = await memberShop({ setup: (fx) => { fx.handle(/^\/guest\/checkout$/, () => created(withCode)); } });
  await t.go('#/checkout'); t.fill(); t.type('promo', 'SAVE100'); t.ui.submit('placeOrder'); await t.ui.flush();
  assert.match(t.ui.text(), /應付金額/);
  await t.C.member.logout(); await t.ui.flush();
  assert.doesNotMatch(t.ui.text(), /應付金額|訂單編號/);
});
