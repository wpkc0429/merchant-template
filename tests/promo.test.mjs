// Discount code at checkout: the site switch (off = the page and the request are exactly as before), the request, every refusal, the amounts
// after the order exists (always the platform's), a code the platform ignored, double press. Core and screens together, fake platform.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shop, json, errBody, invalid, order, plain } from './shop-helpers.mjs';

const ON = { promoCodes: true };
const created = (over) => json(201, { order: order(over), order_access_token: 'tok-5', token_type: 'Bearer', expires_in: 86400 });
const withCode = { promo_code: 'SAVE100', promo_discount_amount: 100, discount_amount: 150, total_amount: 950 };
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
  for (const w of ['折扣碼已經套用', '商品小計 NT$1,000', '會員折扣 −NT$50', '折扣碼折抵（SAVE100） −NT$100', '運費 NT$100', '應付金額 NT$950']) assert.ok(x.includes(w), w + ' in ' + x);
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
