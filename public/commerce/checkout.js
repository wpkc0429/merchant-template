/* ============================================================
   commerce/checkout.js — LOCKED COMMERCE LAYER (do not edit from design work).

   Guest checkout, payment creation + redirect (ECPay redirect_form POST or
   redirect_url), and the order-status lookup. Price is decided by the
   server; the client sends no amounts. The design layer owns all screens,
   copy and field-level messages; it only consumes the plain results below.
   ============================================================ */
(function (root) {
  'use strict';
  var C = root.ShopCommerce;
  var apiFetch = C._internal.apiFetch;
  var CONFIG = C._internal.config;

  var ORDER_TOKEN_KEY = 'shopcommerce:orderAccessToken';
  var ORDER_ID_KEY = 'shopcommerce:orderAccessOrderId';

  function storeOrderAccess(token, orderId) {
    try {
      if (token) sessionStorage.setItem(ORDER_TOKEN_KEY, token);
      if (orderId != null) sessionStorage.setItem(ORDER_ID_KEY, String(orderId));
    } catch (e) { /* sessionStorage unavailable (privacy mode etc.): non-fatal */ }
  }

  function getOrderToken() {
    try { return sessionStorage.getItem(ORDER_TOKEN_KEY) || ''; } catch (e) { return ''; }
  }

  function submitPaymentForm(f) {
    var form = document.createElement('form');
    form.method = f.method;
    form.action = f.action;
    Object.keys(f.fields || {}).forEach(function (name) {
      var input = document.createElement('input');
      input.type = 'hidden';
      input.name = name;
      input.value = f.fields[name];
      form.appendChild(input);
    });
    document.body.appendChild(form);
    form.submit();
  }

  // customer-order-cancel helpers (private to this file, duplicated in member.js: the exported surface is public-api.json).
  // A 409 keeps error.code = conflict; the stable reason is error.details.code (shipped, refunding, policy_off, paid_not_allowed,
  // too_close_to_delivery, already_cancelled, order_changed). A 429 carries rate_limited.
  function cancelBody(o) {
    var b = {};
    if (o && typeof o.reasonCode === 'string' && o.reasonCode) b.reason_code = o.reasonCode;
    if (o && typeof o.reason === 'string' && o.reason.trim()) b.reason = o.reason.trim();
    return Object.keys(b).length ? b : undefined;
  }
  function cancelResult(r) {
    if (r.status === 200 && r.data && typeof r.data === 'object' && r.data.id != null) return { kind: 'cancelled', order: r.data };
    var err = (r.data && r.data.error) || {};
    var d = err.details && !Array.isArray(err.details) && typeof err.details === 'object' ? err.details : {};
    return { kind: 'error', status: r.status, code: err.code || '', reason: typeof d.code === 'string' ? d.code : '', message: err.message || '' };
  }

  C.checkout = {
    // Fresh idempotency key for one checkout attempt.
    newKey: function () {
      if (root.crypto && typeof root.crypto.randomUUID === 'function') return root.crypto.randomUUID();
      // randomUUID needs a secure context; fall back for non-secure local previews.
      return 'k-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
    },

    getOrderToken: getOrderToken,

    // Does this site take discount codes? The platform has no public answer (with its feature off it silently ignores a code), so a human
    // turns the field on per site with `promoCodes: true` in public/config.js, once the platform side is on. Absent = off.
    promoEnabled: function () { return CONFIG.promoCodes === true; },

    // opts: { key, form: {email,name,phone,addr,date}, shipId, promoCode? }  (items come from the cart store)
    // -> { kind:'created', order:{id,subtotal,shipFee,total}, token }
    //    With a promoCode the order also carries discount (everything taken off the goods) and promo:{ applied, code, discount }, all from
    //    the platform's answer. applied=false: the platform ignored the code, so the total is NOT reduced: say so before anyone pays.
    //    A code that cannot be used is a 422 with pointer /promo_code (one answer for every cause); too many wrong codes is a 429.
    //  | { kind:'error', status, code, details:[{pointer,message}], message }
    // On 'created' the cart is cleared here: the order exists server-side
    // whether or not the caller still cares about the response.
    placeOrder: function (opts) {
      var f = opts.form;
      // v0.6.0: a signed-in customer's order always carries the account email (the design layer's form.email is ignored), so it lands in
      // that customer's order list. Still the guest-checkout path (same endpoint, key and order access token).
      var acct = C.member && C.member.status();
      var body = {
        email: acct && acct.signedIn && acct.email ? acct.email : f.email,
        items: C.cart.lines().map(function (l) {
          return { sku_id: l.skuId, quantity: l.qty, gift_message: l.msg || '' };
        }),
        shipping_address: { recipient_name: f.name, phone: f.phone, line1: f.addr },
        shipping_method_id: opts.shipId || null,
        requested_delivery_date: f.date || null
      };
      var code = CONFIG.promoCodes === true && typeof opts.promoCode === 'string' ? opts.promoCode.trim() : '';
      if (code) body.promo_code = code;
      return apiFetch('/api/v1/site/guest/checkout', {
        method: 'POST', headers: { 'Idempotency-Key': opts.key }, body: body
      }).then(function (r) {
        if (r.status === 201 && r.data && r.data.order) {
          var o = r.data.order, token = r.data.order_access_token || '';
          C.cart.clear();
          storeOrderAccess(token, o.id);
          var order = { id: o.id, subtotal: o.subtotal_amount, shipFee: o.shipping_fee, total: o.total_amount };
          if (code) {
            order.discount = o.discount_amount || 0;
            order.promo = { applied: typeof o.promo_code === 'string' && !!o.promo_code, code: o.promo_code || code, discount: o.promo_discount_amount || 0 };
          }
          return { kind: 'created', order: order, token: token };
        }
        var err = (r.data && r.data.error) || {};
        return { kind: 'error', status: r.status, code: err.code || '', details: err.details || [], message: err.message || '' };
      });
    },

    // -> { kind:'form', form } | { kind:'url', url } | { kind:'failed' }
    startPayment: function (token) {
      return apiFetch('/api/v1/site/guest/order/payments', { method: 'POST', auth: token }).then(function (r) {
        var d = r.status === 201 && r.data;
        if (d && d.redirect_form) return { kind: 'form', form: d.redirect_form };
        if (d && d.redirect_url) return { kind: 'url', url: d.redirect_url };
        return { kind: 'failed' };
      });
    },

    // Leaves the page: POSTs the ECPay form, or navigates to the URL.
    redirectToPayment: function (result) {
      if (result.kind === 'form') submitPaymentForm(result.form);
      else if (result.kind === 'url') root.location.href = result.url;
    },

    // POST /guest/order/cancel with the stored order access token (customer-order-cancel); the token names the order.
    // -> { kind:'cancelled', order } | { kind:'error', status, code, reason, message }  (status 0 = network; 401 = token missing or expired)
    cancelOrder: function (o) {
      var token = getOrderToken();
      if (!token) return Promise.resolve({ kind: 'error', status: 401, code: 'unauthorized', reason: '', message: '' });
      return apiFetch('/api/v1/site/guest/order/cancel', { method: 'POST', auth: token, body: cancelBody(o) }).then(cancelResult);
    },

    // -> { ok:true, order } | { ok:false, reason:'no_token' | 'api', error }
    loadOrderStatus: function () {
      var token = getOrderToken();
      if (!token) return Promise.resolve({ ok: false, reason: 'no_token', error: '' });
      return apiFetch('/api/v1/site/guest/order', { auth: token }).then(function (r) {
        if (r.status === 200 && r.data) return { ok: true, order: r.data };
        return { ok: false, reason: 'api', error: C.describeApiError(r) };
      });
    }
  };

  // D20 (storefront trust boundary): this is the LAST core script. The scripts above took what they need from C._internal into closures
  // while they loaded, so the handle (apiFetch with the publishable key and bearer tokens, the config, the image-origin registry) is
  // removed before the design layer runs, and the config object is frozen so design code cannot repoint apiBase or the key.
  // (The strict CSP in public/_headers is the second fence: connect-src lists only the merchant's API origin.)
  if (C._internal) { try { Object.freeze(C._internal.allowlist); } catch (e) { /* none */ } delete C._internal; }
  if (root.SHOP_CONFIG && typeof root.SHOP_CONFIG === 'object') Object.freeze(root.SHOP_CONFIG);

  Object.freeze(C.cart);
  Object.freeze(C.checkout);
  if (C.member) Object.freeze(C.member);   // member.js must load before this file (it adds C.member)
  if (C.booking) Object.freeze(C.booking);   // booking.js must load after member.js and before this file (it adds C.booking)
  if (C.variants) Object.freeze(C.variants);   // variants.js must load before this file (it adds C.variants)
  if (C.content) Object.freeze(C.content);   // content.js must load before this file (it adds C.content)
  Object.freeze(C);
})(window);
