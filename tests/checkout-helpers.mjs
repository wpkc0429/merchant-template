// Shared by checkout-key.test.mjs and checkout-reload.test.mjs: a shop whose fake platform keeps Idempotency-Keys the way the real one does: a
// key belongs to one body, a refusal frees it, an order keeps it.
import assert from 'node:assert/strict';
import { shop, json, errBody, order, PRODUCT, SKU } from './shop-helpers.mjs';

export const OPEN = '還不確定剛才的訂單有沒有成立。內容不變再送出一次，不會變成兩筆訂單。';
export const BACK = '還不確定剛才的訂單有沒有成立。請回到結帳，內容不變再送出一次，不會變成兩筆訂單。';
export const LOOK = '還不確定剛才的訂單有沒有成立。請先查看 email 信箱或會員中心的訂單，確定沒有成立再重新下單。';
export const MOVED = '還不確定剛才的訂單有沒有成立。購物袋的內容和剛才送出的不一樣了，請先查看 email 信箱或會員中心的訂單，確定沒有成立再重新下單。';
export const offline = () => Promise.reject(new Error('offline'));

/** o.p, o.storage: from another tab. p.next: how the coming requests end, one each: 'ok' | 'lost' (made, the answer is lost) | 'gone' (never arrived) | a function | 'hold' (p.release(how)). */
export async function open(o = {}) {
  const p = o.p || { orders: [], keys: new Map(), next: [] };   // o.p: another tab of the same browser meets the same platform
  const take = (key, body, how) => {
    if (typeof how === 'function') return how();
    if (how === 'gone') return offline();
    const text = JSON.stringify(body), row = p.keys.get(key);
    if (row && row.text !== text) return errBody(422, 'idempotency_key_reused');
    let id = row && row.id;
    if (!id) { id = 5 + p.orders.length; p.orders.push({ id, body }); p.keys.set(key, { text, id }); }
    return how === 'lost' ? offline() : json(201, { order: order({ id }), order_access_token: 'tok-' + id });
  };
  const t = await shop({ hash: '#/', ...o, setup: (fx) => {
    fx.handle(/^\/guest\/checkout$/, ({ body, init }) => {
      const key = init.headers['Idempotency-Key'], how = p.next.shift() || 'ok';
      return how === 'hold' ? new Promise((r) => { p.release = (x) => r(take(key, body, x)); }) : take(key, body, how);
    });
    fx.handle(/^\/auth\/logout$/, () => json(204, null)); if (o.setup) o.setup(fx);
  } });
  t.p = p;
  t.keys = () => t.calls('POST', /^\/guest\/checkout$/).map((c) => c.headers['Idempotency-Key']);
  t.send = async (...next) => { p.next.push(...next); t.ui.submit('placeOrder'); await t.ui.flush(); };
  t.release = async (how) => { p.release(how); await t.ui.flush(); };
  t.again = async (by = '#/shop') => { await t.go(by); await t.go('#/checkout'); };
  t.refill = () => t.C.cart.add(PRODUCT, SKU, '', 1, '', null);   // the order of another tab took the bag along
  t.has = (x, why) => assert.ok(t.ui.text().includes(x), `${why || ''} ${x} in ${t.ui.text()}`);
  t.hasNot = (x, why) => assert.ok(!t.ui.text().includes(x), `${why || ''} ${x}`);
  if (o.enter !== false) { await t.go('#/checkout'); t.fill(); }
  return t;
}
