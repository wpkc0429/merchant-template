// A small stand-in for the platform: the public routes an order needs, with its rules about the key, the origin and the idempotency key.
import http from 'node:http';
export const KEY = 'pk_sdktestkey123456';
const sku = (id, size, price, stock) => ({ id, sku_code: 'S' + id, options: { size }, price_amount: price, currency: 'TWD', stock_qty: stock, is_active: true });
export const PRODUCTS = [
  { id: 1, slug: 'lipstick', title: 'Lipstick', subtitle: '', images: [], categories: [{ id: 1, slug: 'new', name: 'New' }], skus: [sku(11, 'S', 680, 5), sku(12, 'M', 720, 0)] },
  { id: 2, slug: 'balm', title: 'Balm', subtitle: '', images: [], categories: [{ id: 1, slug: 'new', name: 'New' }], skus: [sku(21, 'One', 280, 9)] }];

export function start({ origins = [] } = {}) {
  const S = { orders: new Map(), calls: [], token: 'order-token-1', members: new Map(), refresh: 0, drop: 0, broken: 0 };
  const srv = http.createServer((q, a) => {
    let raw = ''; q.on('data', (d) => (raw += d)); q.on('end', () => {
      const u = new URL(q.url, 'http://x'), o = q.headers.origin, H = { 'content-type': 'application/json' };
      if (o && origins.includes(o)) Object.assign(H, { 'Access-Control-Allow-Origin': o, 'Access-Control-Allow-Headers': 'X-Publishable-Key, Authorization, Content-Type, Idempotency-Key, If-None-Match, X-Preview-Token', 'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE', 'Access-Control-Expose-Headers': 'ETag, Idempotency-Replayed, X-Search-Applied, Retry-After' });
      const send = (s, b) => { a.writeHead(s, H); a.end(b === undefined ? '' : JSON.stringify(b)); }, no = (s, code) => send(s, { error: { code, message: code } });
      if (q.method === 'OPTIONS') return send(204);
      const body = raw ? JSON.parse(raw) : {}, p = u.pathname.replace('/api/v1/site', ''); S.calls.push({ m: q.method, p, body, key: q.headers['idempotency-key'] || '', auth: q.headers.authorization || '' });
      if (q.headers['x-publishable-key'] !== KEY) return no(404, 'unknown_publishable_key');
      if (p === '/products') return send(200, { products: PRODUCTS, total: PRODUCTS.length, page: 1, page_size: 100 });
      if (p === '/shipping-methods') return send(200, { shipping_methods: [{ id: 7, name: 'Home', flat_rate: 80 }] });
      if (p === '/categories') return send(200, { categories: [{ id: 1, slug: 'new', name: 'New', parent_id: null, position: 0, children: [] }] });
      if (p === '/guest/checkout') {
        const k = q.headers['idempotency-key']; let order = k && S.orders.get(k);
        if (!order) {
          const all = PRODUCTS.flatMap((x) => x.skus), sub = body.items.reduce((n, i) => n + all.find((s) => s.id === i.sku_id).price_amount * i.quantity, 0);
          order = { id: 1001 + S.orders.size, status: 0, payment_status: 0, subtotal_amount: sub, shipping_fee: 80, total_amount: sub + 80, can_cancel: true }; if (k) S.orders.set(k, order);
        }
        if (S.broken) { S.broken--; return no(502, "bad_gateway"); }   // made, and a proxy on the way fails
        if (S.drop) { S.drop--; return q.socket.destroy(); }   // the order is made, the answer is lost
        return send(201, { order, order_access_token: S.token });
      }
      if (p === '/guest/order' && q.headers.authorization === 'Bearer ' + S.token) return send(200, [...S.orders.values()].at(-1));
      if (p === '/guest/order/payments') return send(201, { redirect_form: { method: 'POST', action: S.pay || 'https://pay.example.test/', fields: { MerchantID: '1', TotalAmount: '760' } } });
      if (p === '/auth/login') return body.password === 'right-password' ? send(200, { access_token: 'a' + ++S.refresh, refresh_token: 'r' + S.refresh, expires_in: 900 }) : no(401, 'invalid_credentials');
      if (p === '/auth/refresh') return body.refresh_token === 'r' + S.refresh ? send(200, { access_token: 'a' + ++S.refresh, refresh_token: 'r' + S.refresh, expires_in: 900 }) : no(401, 'invalid_token');
      if (p === '/auth/logout') return send(204);
      if (p === '/me') return q.headers.authorization === 'Bearer a' + S.refresh ? send(200, { email: 'a@example.test', email_verified: true }) : no(401, 'unauthorized');
      return no(404, 'not_found');
    });
  });
  return new Promise((ok) => srv.listen(0, '127.0.0.1', () => ok({ base: 'http://127.0.0.1:' + srv.address().port, S, close: () => srv.close() })));
}
