// Shared by the storefront member / checkout screen tests (promo, addresses, order cancel, e-mail verification): the fake platform of
// booking-helpers.mjs with one product, booking off, a guest checkout and a member. No dependencies.
import { platform, memberRoutes, bootApp, json, errBody } from './booking-helpers.mjs';

export { json, errBody };
export const plain = (x) => JSON.parse(JSON.stringify(x));
export const SKU = { id: 11, sku_code: 'A', options: { size: 'M' }, price_amount: 1000, currency: 'TWD', stock_qty: 9, is_active: true };
export const PRODUCT = { id: 1, slug: 'rose', title: '玫瑰', subtitle: '', description: '', status: 1, images: [], categories: [], skus: [SKU] };
export const invalid = (pointer, message = 'refused') => errBody(422, 'validation_failed', { details: [{ pointer, message }] });
export const order = (over = {}) => ({
  id: 5, status: 0, payment_status: 0, fulfillment_status: 0, currency: 'TWD', subtotal_amount: 1000, discount_amount: 0, discount_percent: null,
  member_tier_name: null, shipping_fee: 100, total_amount: 1100, can_cancel: true, cancel_blocked_reason: null, cancelled_by: null, refund_state: 0,
  created_at: '2027-01-01T00:00:00Z', items: [], ...over
});

/** Boot the storefront. o: { config, hash, early, bare (no hash), kept, entry, setup(fx), signedIn, cart }. Everything not routed answers 404, like a platform with the features off. */
export async function shop(o = {}) {
  const fx = platform();
  memberRoutes(fx, 'amy@example.com');
  fx.handle(/^\/products/, () => json(200, { products: [PRODUCT], total: 1 }));
  fx.handle(/^\/shipping-methods/, () => json(200, { shipping_methods: o.shipping || [{ id: 1, name: '宅配', carrier: '黑貓', flat_rate: 100, is_active: true }, { id: 2, name: '超商取貨', carrier: '', flat_rate: 60, is_active: true }] }));
  fx.handle(/^\/categories/, () => json(200, { categories: [] }));
  fx.handle(/^\/points$/, () => json(200, { points: 0, level: null }));
  fx.handle(/^\/orders\?/, () => json(200, { orders: [], page: 1, page_size: 10, total: 0 }));
  if (o.setup) o.setup(fx);
  const s = await bootApp(fx, { hash: o.early || o.bare ? undefined : o.hash || '#/', config: o.config, early: o.early, storage: o.storage, kept: o.kept, entry: o.entry });
  s.assigned = [];
  if (o.cart !== false) s.C.cart.add(PRODUCT, SKU, '', 1, '', null);
  if (o.signedIn) { await s.C.member.login({ email: 'amy@example.com', password: 'password1' }); await s.ui.flush(); }
  s.go = async (h) => { s.ui.hash(h); await s.ui.flush(); };
  s.type = (k, v) => s.ui.input('input:form:' + k, v);
  s.fill = () => { s.type('name', '王小明'); s.type('phone', '0912345678'); s.type('addr', '台北市中正區測試路 1 號'); if (!o.signedIn) s.type('email', 'g@example.com'); };
  s.visible = () => s.docFire('visibilitychange');   // the tab comes to the front
  s.calls = (method, re) => fx.log.filter((r) => r.method === method && re.test(r.path));
  return s;
}
