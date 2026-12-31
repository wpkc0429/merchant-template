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
  var takeOrdered = C._internal.takeOrdered;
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

  // The platform answers 401 `unauthorized` when an order access token has expired (24 hours after the order, unless it is set otherwise) or is
  // not accepted for another reason; it does not say which, and no later request with that token can succeed. So it is dropped here, unless
  // another order was stored meanwhile. A 401 of anything else on the way (a proxy, a login page of a network) does not count.
  var TOKEN_OVER = '這筆訂單的查詢連結已經失效。請用下單時的 email 登入或註冊會員，就能查看訂單。';
  function tokenOver(r, token) {
    if (r.status !== 401 || !r.data || !r.data.error || r.data.error.code !== 'unauthorized') return false;
    if (token && getOrderToken() === token) dropOrderAccess();
    return true;
  }

  // A member who signs out (here or in another tab), or is replaced by another member, takes the order access token along: the next person at
  // this device must not read, pay or cancel that order. A guest who signs in keeps theirs. An email that becomes known is no change of member.
  var member = C.member ? C.member.status() : { signedIn: false, email: '' };
  function memberGone(before, now) { return before.signedIn && (!now.signedIn || (!!before.email && !!now.email && before.email !== now.email)); }
  if (C.member) C.member.onChange(function (s) { if (memberGone(member, s)) { dropOrderAccess(); dropTry(); } member = s; });

  /* ---------- the open attempt: an order that was sent and has no clear answer yet ----------
     It keeps its Idempotency-Key, so sending the same order again gets the first one back and never makes a second. tryNow is what this page
     sent itself: { key, at (first sent), last (last sent), busy: on its way, maybe: it may exist, made: another tab got its order meanwhile }. The
     copy in localStorage is for a reload, a closed tab and the other tabs. It holds { key, at, last, maybe } and nothing about the order or the
     person. It is written before the request leaves (maybe: false = the first request is on its way), so to a page that did not send it, it may exist.
     at: 0 = not sent yet: a key that all tabs in checkout share. localStorage reaches another tab some milliseconds late, so two orders sent
     at the same moment have to carry one key already; the platform then makes one of them.
     A tab writes or removes only the record of the key it sent; a member who leaves takes the record along. Without storage tryNow alone does
     the work. The platform forgets a key 24 hours after it first saw it, so it is given up a little before that.
     last = the last request that may be running. The platform cancels a request after some minutes, so when a key is `in progress` for longer than
     TRY_STUCK after that, its run broke off without an order, and the platform would say the same until it forgets the key. A request that was
     itself turned away runs nothing and does not count: pressing the button again and again still ends the wait. */
  var TRY_LASTS = 23 * 3600 * 1000, TRY_STUCK = 5 * 60 * 1000;
  // FNV-1a over the publishable key, as in cart.js: one record per shop.
  var TRY_KEY = 'shopcommerce:checkoutTry:' + (function () {
    var s = String(CONFIG.publishableKey || ''), h = 0x811c9dc5;
    for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = (h * 0x01000193) >>> 0; }
    return h.toString(36);
  })();
  function newKey() {
    if (root.crypto && typeof root.crypto.randomUUID === 'function') return root.crypto.randomUUID();
    // randomUUID needs a secure context; fall back for non-secure local previews.
    return 'k-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
  }
  var tryNow = null, sentBefore = Object.create(null), spare = '', madeListeners = [];   // spare: a new key that could not be stored

  function tryOver(t) { var age = Date.now() - t.at; return t.at !== 0 && (age >= TRY_LASTS || age < -TRY_STUCK); }   // from the future: the clock was changed
  function parseTry(raw) {
    try {
      var t = JSON.parse(raw);
      return t && typeof t.key === 'string' && t.key.length >= 8 && t.key.length <= 200 && typeof t.at === 'number' ? t : null;
    } catch (e) { return null; }
  }
  function storedTry() {
    var t = null;
    try { t = parseTry(localStorage.getItem(TRY_KEY)); } catch (e) { /* storage unavailable */ }
    if (!t || t.made || tryOver(t)) return null;
    var now = Date.now(), last = typeof t.last === 'number' && t.last >= t.at && t.last <= now ? t.last : now;   // not known: as late as can be
    return { key: t.key, at: t.at, last: t.at ? last : 0, maybe: t.maybe !== false };
  }
  function writeTry(t) { try { localStorage.setItem(TRY_KEY, JSON.stringify(t)); return true; } catch (e) { return false; } }   // full or blocked: in memory only
  function saveTry(t) {
    var s = storedTry();
    t.kept = !(s && s.at && s.key !== t.key) && writeTry({ key: t.key, at: t.at, last: t.last, maybe: t.maybe });   // else: the open attempt of another tab
    sentBefore[t.key] = { at: t.at, last: t.last };
  }
  function unstoreTry() { try { localStorage.removeItem(TRY_KEY); } catch (e) { /* nothing was stored */ } }
  function dropTry() { tryNow = null; spare = ''; unstoreTry(); }

  function beginTry(key) {
    var s = storedTry(), now = Date.now(), b = sentBefore[key], t = tryNow && tryNow.key === key ? tryNow : { key: key, at: b ? b.at : now, last: b ? b.last : 0, maybe: false };
    if (s && s.at && s.key === key) { t.at = Math.min(t.at, s.at); t.last = Math.max(t.last, s.last); t.maybe = true; }   // sent before the reload, or by another tab
    t.before = t.last || now;   // the send before this one
    t.others = 0;   // sent by another tab while this one is on its way
    t.last = now;
    t.busy = true;
    tryNow = t;
    if (spare === key) spare = '';
    saveTry(t);
  }

  // This request made no order: the platform turned it away.
  function refused(r) { return (r.status >= 400 && r.status < 500 && r.status !== 408) || r.code === 'site_disabled'; }

  // The answer to an attempt. Only an order, or a refusal that looked at the key, settles it: 422 and 409 do, and the platform has freed the
  // key then (or says it belongs to other content: the next entry needs a new one). A 429, a 404 or a closed site is told before that and says
  // nothing about an earlier try. "Still running" minutes after the last request that can be meant: see TRY_STUCK above.
  function settleTry(key, r) {
    var t = tryNow, s = storedTry(), over;
    if (r.kind !== 'created') r.unknown = !refused(r);
    if (!t || t.key !== key) return;   // the member left meanwhile
    t.busy = false;
    if (s && s.key === key && s.maybe) t.maybe = true;   // another tab sent it too
    if (s && s.key === key && s.last !== t.last) t.others = Math.max(t.others, s.last);
    t.last = Math.max(t.others, r.kind !== 'created' && !r.unknown ? t.before : t.last);
    if (r.kind === 'created') over = true;
    else {
      if (t.made) { r.madeElsewhere = true; over = true; }
      else if (r.code === 'idempotency_key_in_progress') over = Date.now() - t.last >= TRY_STUCK;
      else over = !r.unknown && (!t.maybe || r.status === 422 || r.status === 409);
      if (!over) { t.maybe = true; r.open = true; }
    }
    if (!over) { saveTry(t); return; }
    sentBefore[key] = { at: t.at, last: t.last };
    tryNow = null;
    if (!s || s.key !== key) return;
    if (r.kind === 'created') writeTry({ key: key, at: t.at, made: true });   // for the `storage` event of the others only
    unstoreTry();
  }

  // Another tab got its order: what this tab knows about that attempt is out of date.
  function madeInOtherTab(key) {
    var s = storedTry();
    if (s && s.key === key) unstoreTry();   // this tab wrote it again before it heard
    if (tryNow && tryNow.key === key) {
      if (tryNow.busy) { tryNow.made = true; return; }   // its own answer comes and says it
      tryNow = null;
    }
    madeListeners.slice().forEach(function (fn) { try { fn(); } catch (e) { /* a listener must not break the shop */ } });
  }
  if (typeof root.addEventListener === 'function') {
    root.addEventListener('storage', function (e) {
      var t = e && e.key === TRY_KEY && e.newValue ? parseTry(e.newValue) : null;
      if (t && t.made === true) madeInOtherTab(t.key);
      else if (t && t.at && tryNow && tryNow.busy && tryNow.key === t.key && t.last <= Date.now()) tryNow.others = Math.max(tryNow.others, t.last);
    });
    // A page that was frozen heard nothing of the other tabs: its attempt is over when its record is gone.
    root.addEventListener('pageshow', function (e) {
      if (!e || !e.persisted || !tryNow || tryNow.busy || !tryNow.kept) return;
      var s = storedTry();
      if (!s || s.key !== tryNow.key) tryNow = null;
    });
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
      tokenOver(r, t.token);
      return { reason: r.status === 401 || r.status === 404 ? 'token_expired' : (r.status === 429 ? 'rate_limited' : 'offline') };
    });
    return read.then(function (x) { return x.order && String(x.order.id) !== t.id ? { reason: 'other_order' } : x; });
  }

  function guestCancel(token, o) {
    if (!token) return Promise.resolve({ kind: 'error', status: 401, code: 'unauthorized', reason: '', message: '' });
    return apiFetch('/api/v1/site/guest/order/cancel', { method: 'POST', auth: token, body: cancelBody(o) }).then(function (r) {
      var x = cancelResult(r);
      if (tokenOver(r, token)) x.reason = 'token_expired';
      return x;
    });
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
    // Fresh idempotency key for one checkout attempt. A design that uses attempt() does not need it.
    newKey: newKey,

    // The attempt to go on with -> { key, busy: this page waits for its answer, maybe: it was sent and has no clear answer, the order may exist }.
    // It outlives a reload and a closed tab, and the other tabs get the same one. Without an open one it is a new key, for all tabs in checkout.
    // Call it when checkout is entered, and again before sending with the key the screen has: attempt(key) gives that key back unless there is
    // an open one meanwhile.
    attempt: function (key) {
      if (tryNow && !tryNow.busy && tryOver(tryNow)) tryNow = null;
      if (tryNow) return { key: tryNow.key, busy: tryNow.busy, maybe: tryNow.maybe };
      var s = storedTry();
      if (s && (s.at || !key)) return { key: s.key, busy: false, maybe: s.at > 0 };
      if (!key) {
        key = spare || newKey();
        spare = writeTry({ key: key, at: 0, maybe: false }) ? '' : key;
      }
      return { key: key, busy: false, maybe: false };
    },
    // fn() when an attempt became an order in another tab. -> stop()
    onMadeElsewhere: function (fn) {
      if (typeof fn !== 'function') return function () {};
      madeListeners.push(fn);
      return function () { var i = madeListeners.indexOf(fn); if (i >= 0) madeListeners.splice(i, 1); };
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
    //  | { kind:'error', status, code, details:[{pointer,message}], message, unknown, open, madeElsewhere }
    //    unknown = no clear answer: this request may have made the order. open = the attempt goes on (attempt()): the same order sent again
    //    with the same key makes no second one. madeElsewhere = another tab got the order of this key meanwhile.
    // On 'created' the lines of the order leave the cart here: the order exists
    // server-side whether or not the caller still cares about the response.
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
      var buyer = member, sent = C.cart.lines().map(function (l) { return { key: l.key, qty: l.qty }; });
      beginTry(opts.key);   // before the request leaves
      return apiFetch('/api/v1/site/guest/checkout', {
        method: 'POST', headers: { 'Idempotency-Key': opts.key }, body: body
      }).then(function (r) {
        if (r.status === 201 && r.data && r.data.order) {
          var o = r.data.order, token = r.data.order_access_token || '';
          takeOrdered(sent);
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
        return { kind: 'error', status: r.status, code: err.code || '', details: err.details || [], message: err.message || '', unknown: false, open: false, madeElsewhere: false };
      }).then(function (res) {
        settleTry(opts.key, res);
        return res;
      });
    },

    // -> { kind:'form', form } | { kind:'url', url } | { kind:'failed', status, code, reason }  (status 0 = network)
    //    reason 'order_cancelled' = it was cancelled meanwhile, 'order_not_payable' = it is paid already,
    //    'token_expired' = the token is not accepted any more: the customer signs in, or registers, with the e-mail of the order
    startPayment: function (token) {
      return apiFetch('/api/v1/site/guest/order/payments', { method: 'POST', auth: token }).then(function (r) {
        var d = r.status === 201 && r.data;
        if (d && d.redirect_form) return { kind: 'form', form: d.redirect_form };
        if (d && d.redirect_url) return { kind: 'url', url: d.redirect_url };
        var x = cancelResult(r);
        if (tokenOver(r, token)) x.reason = 'token_expired';
        return { kind: 'failed', status: x.status, code: x.code || '', reason: x.reason || '' };
      });
    },

    // Leaves the page: POSTs the ECPay form, or navigates to the URL.
    redirectToPayment: function (result) {
      if (result.kind === 'form') submitPaymentForm(result.form);
      else if (result.kind === 'url') root.location.href = result.url;
    },

    // POST /guest/order/cancel with the stored order access token (customer-order-cancel); the token names the order.
    // -> { kind:'cancelled', order } | { kind:'error', status, code, reason, message }  (status 0 = network; 401 = no token stored, or
    //    with reason 'token_expired' one that is not accepted any more)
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
    // -> { ok:true, order, token } | { ok:false, reason:'no_token' | 'token_expired' | 'api', error }
    //    token_expired: it is dropped, so the next call answers no_token and getOrderToken() is empty
    loadOrderStatus: function () {
      var token = getOrderToken();
      if (!token) return Promise.resolve({ ok: false, reason: 'no_token', error: '' });
      return apiFetch('/api/v1/site/guest/order', { auth: token }).then(function (r) {
        if (r.status === 200 && r.data) return { ok: true, order: r.data, token: token };
        if (tokenOver(r, token)) return { ok: false, reason: 'token_expired', error: TOKEN_OVER };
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
