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

  function dropOrderAccess() {
    try { sessionStorage.removeItem(ORDER_TOKEN_KEY); sessionStorage.removeItem(ORDER_ID_KEY); } catch (e) { /* nothing was stored */ }
  }

  // A member who signs out (here or in another tab), or is replaced by another member, takes the order access token along: the next person at
  // this device must not read, pay or cancel that order. A guest who signs in keeps theirs. An email that becomes known is no change of member.
  var member = C.member ? C.member.status() : { signedIn: false, email: '' };
  function memberGone(before, now) { return before.signedIn && (!now.signedIn || (!!before.email && !!now.email && before.email !== now.email)); }
  if (C.member) C.member.onChange(function (s) { if (memberGone(member, s)) dropOrderAccess(); member = s; });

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

  /* ---------- cancelling an order: the one confirm step, owned by the core ----------
     It cannot be undone, so what the shopper is told before confirming is fixed here; a design styles the .cancel-dialog classes only. */

  var CANCEL_REASONS = [['', '不提供'], ['changed_mind', '改變心意'], ['ordered_by_mistake', '下錯訂單'], ['wrong_delivery_details', '收件資料填錯'],
    ['delivery_time_unsuitable', '到貨時間不適合'], ['duplicate_order', '重複下單'], ['other', '其他']];
  var cancelRunning = null;

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text) e.textContent = text;
    return e;
  }

  // t = { id, guest, token }: one order for the whole step. id is the order on the shopper's screen; a guest's token is taken once, when the
  // step starts, and used for reading, sending and reading back, so a checkout finishing meanwhile (it stores a new token) changes nothing.
  // -> { order } | { reason }; 'other_order' = the answer is about another order than the one on the screen.
  function readOrder(t) {
    var read;
    if (!t.guest) read = C.member.loadOrder(t.id).then(function (r) { return r.ok ? { order: r.order } : { reason: r.reason }; });
    else if (!t.token) read = Promise.resolve({ reason: 'token_expired' });
    else read = apiFetch('/api/v1/site/guest/order', { auth: t.token }).then(function (r) {
      if (r.status === 200 && r.data) return { order: r.data };
      return { reason: r.status === 401 || r.status === 404 ? 'token_expired' : (r.status === 429 ? 'rate_limited' : 'offline') };
    });
    return read.then(function (x) { return x.order && String(x.order.id) !== t.id ? { reason: 'other_order' } : x; });
  }

  function guestCancel(token, o) {
    if (!token) return Promise.resolve({ kind: 'error', status: 401, code: 'unauthorized', reason: '', message: '' });
    return apiFetch('/api/v1/site/guest/order/cancel', { method: 'POST', auth: token, body: cancelBody(o) }).then(cancelResult);
  }
  function sendCancel(t, o) { return t.guest ? guestCancel(t.token, o) : C.member.cancelOrder(t.id, o); }

  // The answer of the write, turned into what is known about the order. An unknown outcome is read back, never sent again.
  function settleCancel(t, r) {
    if (r.kind === 'cancelled') return { kind: 'cancelled', order: r.order };
    if (r.status === 0 || r.status >= 500 || r.status < 300) {   // < 300: a success whose body was cut off on the way
      return readOrder(t).then(function (x) {
        if (!x.order) return { kind: 'unknown' };
        return { kind: x.order.status === 1 ? 'cancelled' : 'not_cancelled', order: x.order };
      });
    }
    if (r.status === 409) {
      return readOrder(t).then(function (x) { return { kind: 'refused', reason: r.reason || 'order_changed', order: x.order || null }; });
    }
    if (r.status === 429) return { kind: 'error', reason: 'rate_limited' };
    if (r.status === 401) return { kind: 'error', reason: t.guest ? 'token_expired' : 'auth' };
    if (r.status === 404) return { kind: 'error', reason: t.guest ? 'token_expired' : 'not_found' };
    return { kind: 'error', reason: 'api' };
  }

  function askCancel(t, order) {
    return new Promise(function (resolve) {
      var pending = false, over = false;
      var d = el('dialog', 'cancel-dialog');
      var title = el('h2', 'cancel-dialog__title', '確定要取消這筆訂單？');
      var text = el('p', 'cancel-dialog__text', order.payment_status === 1
        ? '取消後訂單將無法恢復。你已付款的金額會由本站人工退款，處理時間依付款方式而定，本站會再與你聯繫。'
        : '取消後訂單將無法恢復，已保留的商品庫存會釋出。');
      var reasonLabel = el('label', 'cancel-dialog__label', '取消原因（選填）'), reason = el('select', 'cancel-dialog__input');
      var noteLabel = el('label', 'cancel-dialog__label', '補充說明（選填）'), note = el('input', 'cancel-dialog__input');
      var acts = el('div', 'cancel-dialog__actions');
      var back = el('button', 'cancel-dialog__back', '返回'), yes = el('button', 'cancel-dialog__confirm', '確認取消');
      title.id = 'cancel-dialog-title'; text.id = 'cancel-dialog-text';
      d.setAttribute('aria-labelledby', title.id); d.setAttribute('aria-describedby', text.id);
      reason.id = 'cancel-dialog-reason'; reasonLabel.htmlFor = reason.id;
      note.id = 'cancel-dialog-note'; noteLabel.htmlFor = note.id; note.type = 'text'; note.maxLength = 200; note.autocomplete = 'off';
      back.type = 'button'; yes.type = 'button';
      CANCEL_REASONS.forEach(function (x) { var op = el('option', '', x[1]); op.value = x[0]; reason.appendChild(op); });
      [title, el('p', 'cancel-dialog__order', '訂單 #' + order.id), text, reasonLabel, reason, noteLabel, note, acts].forEach(function (x) { d.appendChild(x); });
      acts.appendChild(back); acts.appendChild(yes);

      function open() { if (typeof d.showModal === 'function') d.showModal(); else d.setAttribute('open', ''); }
      function finish(result) {
        if (over) return;
        over = true;
        root.removeEventListener('hashchange', leave);
        if (typeof d.close === 'function' && d.open) d.close();
        d.remove();
        resolve(result);
      }
      function leave() { if (!pending) finish({ kind: 'dismissed' }); }
      back.addEventListener('click', leave);
      d.addEventListener('cancel', function (e) { e.preventDefault(); leave(); });   // Esc
      // A browser may close a dialog on a second Esc whatever the page says: while the request is on its way it comes back.
      d.addEventListener('close', function () { if (over) return; if (pending) open(); else leave(); });
      root.addEventListener('hashchange', leave);   // Back button: the page under the question is gone
      yes.addEventListener('click', function () {
        if (pending || over) return;
        pending = true;
        [back, yes, reason, note].forEach(function (x) { x.disabled = true; });
        yes.textContent = '取消中…';
        sendCancel(t, { reasonCode: reason.value, reason: note.value }).then(function (r) { return settleCancel(t, r); })
          .then(finish, function () { finish({ kind: 'unknown' }); });
      });

      document.body.appendChild(d);
      open();
      back.focus();
    });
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
    //    tier = the member level the discount came from ('' = none); bundles = true when a bundle promotion is part of the discount.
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
      var buyer = member;
      return apiFetch('/api/v1/site/guest/checkout', {
        method: 'POST', headers: { 'Idempotency-Key': opts.key }, body: body
      }).then(function (r) {
        if (r.status === 201 && r.data && r.data.order) {
          var o = r.data.order, token = r.data.order_access_token || '';
          C.cart.clear();
          if (!memberGone(buyer, member)) storeOrderAccess(token, o.id);   // signed out while the order was on its way
          var order = { id: o.id, subtotal: o.subtotal_amount, shipFee: o.shipping_fee, total: o.total_amount };
          if (code) {
            order.discount = o.discount_amount || 0;
            order.tier = o.member_tier_name || '';
            order.bundles = Array.isArray(o.promotions) && o.promotions.length > 0;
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
    cancelOrder: function (o) { return guestCancel(getOrderToken(), o); },

    // The whole cancel step for a screen's 取消訂單 button: reads the order again, asks in the core's own dialog, sends once, and reads the
    // order back when the outcome is unknown. id = the order the screen shows, always; { guest: true } = reached with the stored order access
    // token instead of a member session. If the token turns out to belong to another order, nothing is asked or sent.
    // A second call for the same order while one is running gets the same promise. Leaving the page before the question is open ends the step.
    // -> { kind:'cancelled', order }                  done (order.refund_state 1 = a refund is still to be made, 2 = made: never say more)
    //  | { kind:'dismissed' }                         the shopper went back; nothing was sent
    //  | { kind:'blocked', order }                    can_cancel is no longer true; nothing was asked or sent
    //  | { kind:'other_order' }                       not the order on the screen: nothing was asked or sent; load the screen again
    //  | { kind:'refused', reason, order|null }       409; reason as in cancelOrder, order = as it is now
    //  | { kind:'not_cancelled', order }              no answer, and the order read back is not cancelled
    //  | { kind:'unknown' }                           no answer, and it could not be read back either
    //  | { kind:'error', reason }                     'auth' | 'token_expired' | 'not_found' | 'rate_limited' | 'offline' | 'server' | 'api' | 'busy' (another order)
    confirmCancel: function (id, o) {
      if (!/^[1-9]\d{0,15}$/.test(String(id))) return Promise.resolve({ kind: 'error', reason: 'not_found' });
      var t = { id: String(id), guest: !!(o && o.guest), token: '' }, key = (t.guest ? 'guest ' : 'member ') + t.id;
      if (cancelRunning) return cancelRunning.key === key ? cancelRunning.promise : Promise.resolve({ kind: 'error', reason: 'busy' });
      if (t.guest) t.token = getOrderToken();
      var run = cancelRunning = { key: key, promise: null }, left = false;
      function free(r) { root.removeEventListener('hashchange', leave); if (cancelRunning === run) cancelRunning = null; return r; }
      function leave() { left = true; free(); }
      root.addEventListener('hashchange', leave);   // until the dialog is open; from then on it has its own rule
      run.promise = readOrder(t).then(function (x) {
        if (left) return { kind: 'dismissed' };
        root.removeEventListener('hashchange', leave);
        if (!x.order) return x.reason === 'other_order' ? { kind: 'other_order' } : { kind: 'error', reason: x.reason };
        return x.order.can_cancel === true ? askCancel(t, x.order) : { kind: 'blocked', order: x.order };
      }).then(free, function () { return free({ kind: 'error', reason: 'api' }); });
      return run.promise;
    },

    // token = the one this order was read with: pay the order on the screen with it, not with whatever is stored by then.
    // -> { ok:true, order, token } | { ok:false, reason:'no_token' | 'api', error }
    loadOrderStatus: function () {
      var token = getOrderToken();
      if (!token) return Promise.resolve({ ok: false, reason: 'no_token', error: '' });
      return apiFetch('/api/v1/site/guest/order', { auth: token }).then(function (r) {
        if (r.status === 200 && r.data) return { ok: true, order: r.data, token: token };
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
