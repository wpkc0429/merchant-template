/* ============================================================
   commerce/cart.js — LOCKED COMMERCE LAYER (do not edit from design work).

   Cart store. Lines are snapshots (name / thumb url / variant / unit price)
   persisted in localStorage under a key namespaced per shop, because the
   SKU ids inside belong to exactly one shop. After the catalogue loads,
   reconcile() drops lines whose SKU no longer exists or can't be bought.

   Several tabs share one bag, and the stored one is the bag. Every change reads it first, applies only itself and writes it back, so a tab
   never writes back what it had in memory: changes made one after the other in different tabs all count, a line removed (or ordered) in
   one tab stays away in the other, and +1 adds to the quantity as it is stored. Two changes within the same few milliseconds, before the
   browser has carried the first one over: the later write wins. Without storage each page keeps its own bag in memory.
   ============================================================ */
(function (root) {
  'use strict';
  var C = root.ShopCommerce;
  var CONFIG = C._internal.config;

  var LEGACY_KEY = 'shopcommerce:cart';   // pre-namespace key: unscoped, cannot be trusted

  // FNV-1a over the publishable key -> short stable suffix (not a secret).
  function shopSuffix() {
    var s = String(CONFIG.publishableKey || ''), h = 0x811c9dc5;
    for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = (h * 0x01000193) >>> 0; }
    return h.toString(36);
  }
  var KEY = 'shopcommerce:cart:' + shopSuffix();

  // v0.6.0: a line may carry `options` ({ key: string }, the SKU's option values) and `variant` (their label, e.g. "M / 紅色").
  // `size` stays and equals `variant` (a design that only reads l.size keeps working). Lines saved by v0.5.1 and older have
  // neither field and stay valid.
  function isOptionsMap(o) {
    if (!o || typeof o !== 'object' || Array.isArray(o)) return false;
    var ks = Object.keys(o);
    if (ks.length > 32) return false;
    return ks.every(function (k) { return k !== '__proto__' && typeof o[k] === 'string'; });
  }
  // options as stored on a line: primitives only, as strings (same rules as variants.js), null-prototype free plain object
  function plainOptions(options) {
    var out = {};
    if (!options || typeof options !== 'object' || Array.isArray(options)) return out;
    Object.keys(options).forEach(function (k) {
      var v = options[k];
      if (k === '__proto__' || k === '' || !(typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')) return;
      if (typeof v === 'number' && !isFinite(v)) return;
      var t = String(v);
      if (t.trim() !== '') out[k] = t;
    });
    return out;
  }
  function labelOf(options) { return C.variants && typeof C.variants.label === 'function' ? C.variants.label(options) : ''; }

  // Untrusted browser storage: validate shape line by line.
  function isValidCartLine(l) {
    return !!l && typeof l === 'object' &&
      typeof l.key === 'string' && l.key.length > 0 &&
      typeof l.skuId === 'number' &&
      typeof l.name === 'string' &&
      (l.img === null || typeof l.img === 'string') &&
      typeof l.size === 'string' &&
      typeof l.unitPrice === 'number' && l.unitPrice >= 0 &&
      typeof l.qty === 'number' && l.qty >= 1 &&
      typeof l.msg === 'string' &&
      (l.options === undefined || isOptionsMap(l.options)) &&
      (l.variant === undefined || typeof l.variant === 'string');
  }

  function parseLines(raw) {
    try {
      var parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.filter(isValidCartLine) : [];
    } catch (e) { return []; }
  }

  // One-time cleanup: the old un-namespaced cart cannot be attributed to a
  // shop, so it is discarded rather than migrated.
  try { localStorage.removeItem(LEGACY_KEY); } catch (e) { /* storage unavailable */ }

  // seen = the stored text this page last read or wrote. A write that failed leaves it as it is, so the newer bag in memory is kept until
  // another tab stores something else.
  var lines = [], seen = null, listeners = [];

  // Takes over what another tab stored meanwhile. -> true when it was something else
  function follow() {
    var raw;
    try { raw = localStorage.getItem(KEY); } catch (e) { return false; }   // storage unavailable: the bag in memory stays
    if (raw === seen) return false;
    seen = raw;
    lines = parseLines(raw);
    return true;
  }
  follow();

  function persist() {
    var raw = JSON.stringify(lines);
    try { localStorage.setItem(KEY, raw); seen = raw; }
    catch (e) { /* storage full / private mode: cart still works in memory */ }
  }

  // Only for a design that listens, and so draws the bag again. For any other one the bag in memory stays what is on its screen: an order must
  // never carry what the customer has not seen. Its next change reads the stored bag, and is drawn.
  function followAndTell() {
    if (listeners.length && follow()) listeners.slice().forEach(function (fn) { try { fn(); } catch (e) { /* a listener must not break the shop */ } });
  }
  if (typeof root.addEventListener === 'function') {
    root.addEventListener('storage', function (e) { if (e && (e.key === KEY || e.key === null)) followAndTell(); });   // null = everything was cleared
    root.addEventListener('pageshow', function (e) { if (e && e.persisted) followAndTell(); });   // a frozen page heard nothing of the other tabs
  }

  function find(key) {
    for (var i = 0; i < lines.length; i++) if (lines[i].key === key) return lines[i];
    return null;
  }

  // ids: which additions to the bag a line is made of. The key changes with the note; this does not, so an order finds its own lines again.
  function newId() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 10); }
  function idsOf(l) { return Array.isArray(l.ids) ? l.ids : []; }

  function capFor(sku) { return typeof sku.stock_qty === 'number' ? sku.stock_qty : null; }

  // Puts one unit-of-work onto the cart. Callers have checked that the SKU exists and is sellable.
  // -> { ok: true } | { ok: false, reason: 'stock_limit' }
  function addLine(product, sku, sizeKey, qty, msg, img) {
    follow();
    msg = msg || '';
    var options = plainOptions(sku.options);
    var variant = labelOf(options) || String(sizeKey == null ? '' : sizeKey);
    // merge key = sku_id + gift_message, same as the platform's cart merge key
    var key = sku.id + '::' + msg;
    var existing = find(key);
    var cap = capFor(sku);
    if (cap !== null && (existing ? existing.qty : 0) + qty > cap) return { ok: false, reason: 'stock_limit' };
    if (existing) {
      existing.qty += qty; existing.max = cap;
      if (existing.options === undefined) { existing.options = options; existing.variant = variant; existing.size = variant; }
    } else {
      lines.push({
        key: key, skuId: sku.id, productId: product.id, slug: product.slug,
        name: product.title, img: img || null, size: variant, options: options, variant: variant,
        unitPrice: sku.price_amount, qty: qty, msg: msg, max: cap, ids: [newId()]
      });
    }
    persist();
    return { ok: true };
  }

  function thumbOfProduct(p) {
    var im = p && Array.isArray(p.images) && p.images[0], u = im && im.urls;
    return u && typeof u.thumb === 'string' ? u.thumb : null;
  }

  C.cart = {
    lines: function () { return lines.slice(); },
    count: function () { return lines.reduce(function (a, l) { return a + l.qty; }, 0); },
    subtotal: function () { return lines.reduce(function (a, l) { return a + l.unitPrice * l.qty; }, 0); },
    isEmpty: function () { return lines.length === 0; },

    // -> { ok: true } | { ok: false, reason: 'sold_out' | 'stock_limit' | 'no_sku' }
    // `sizeKey` is optional since v0.6.0 and only a fallback label for a SKU that has no options: the line's `variant` is the
    // label of the SKU's own options (variants.label), so the line always describes the SKU that is charged. `size` = `variant`.
    add: function (product, sku, sizeKey, qty, msg, img) {
      if (!sku) return { ok: false, reason: 'no_sku' };
      if (!C.isSkuSellable(sku)) return { ok: false, reason: 'sold_out' };
      return addLine(product, sku, sizeKey, qty, msg, img);
    },

    // Re-buy an order: every item whose SKU still exists and can be bought goes into the cart at TODAY's price and stock
    // (the order's own price is only compared). `order` is a platform Order (items[]: sku_id, sku_code, product_id, product_title,
    // options, quantity, price_amount, gift_message); `products` is the loaded catalogue. The SKU is found by sku_id, else
    // (the id is null after a delete / re-import) by sku_code within the item's product, else by a sku_code unique in the catalogue.
    // An item that would push a line over the stock is skipped whole ('stock_limit'), never partly added.
    // -> { added: n, skipped: [{ title, label, reason: 'gone' | 'sold_out' | 'stock_limit' }], priceChanged: [{ title, from, to }] }
    addFromOrder: function (order, products) {
      var res = { added: 0, skipped: [], priceChanged: [] };
      var items = order && Array.isArray(order.items) ? order.items : [];
      var byId = Object.create(null), byCode = Object.create(null);
      (Array.isArray(products) ? products : []).forEach(function (p) {
        ((p && p.skus) || []).forEach(function (s) {
          byId[s.id] = { sku: s, product: p };
          var c = typeof s.sku_code === 'string' ? s.sku_code : '';
          if (c) (byCode[c] = byCode[c] || []).push({ sku: s, product: p });
        });
      });
      items.forEach(function (it) {
        if (!it || typeof it !== 'object') return;
        var title = typeof it.product_title === 'string' ? it.product_title : '';
        var lbl = labelOf(it.options);
        var hit = typeof it.sku_id === 'number' ? byId[it.sku_id] : null;
        if (!hit && typeof it.sku_code === 'string' && byCode[it.sku_code]) {
          var cands = byCode[it.sku_code];
          var same = cands.filter(function (h) { return h.product.id === it.product_id; });
          // the same product first; a code found only in ANOTHER product counts only when the item's own product is no longer in the catalogue
          var ownGone = !(Array.isArray(products) && products.some(function (p) { return p && p.id === it.product_id; }));
          hit = same.length === 1 ? same[0] : (!same.length && ownGone && cands.length === 1 ? cands[0] : null);
        }
        var qty = it.quantity;
        if (!hit || typeof qty !== 'number' || !isFinite(qty) || qty < 1 || Math.floor(qty) !== qty) { res.skipped.push({ title: title, label: lbl, reason: 'gone' }); return; }
        if (!C.isSkuSellable(hit.sku)) { res.skipped.push({ title: title, label: lbl, reason: 'sold_out' }); return; }
        var msg = typeof it.gift_message === 'string' ? it.gift_message : '';
        var r = addLine(hit.product, hit.sku, '', qty, msg, thumbOfProduct(hit.product));
        if (!r.ok) { res.skipped.push({ title: title, label: lbl, reason: 'stock_limit' }); return; }
        res.added += 1;
        if (typeof it.price_amount === 'number' && it.price_amount !== hit.sku.price_amount) {
          res.priceChanged.push({ title: title, from: it.price_amount, to: hit.sku.price_amount });
        }
      });
      return res;
    },
    inc: function (key) {
      follow();
      var l = find(key);
      if (l && (typeof l.max !== 'number' || l.qty < l.max)) l.qty += 1;
      persist();
    },
    dec: function (key) { follow(); var l = find(key); if (l) l.qty = Math.max(1, l.qty - 1); persist(); },
    remove: function (key) { follow(); lines = lines.filter(function (l) { return l.key !== key; }); persist(); },
    clear: function () { lines = []; persist(); },

    // Another text on a line, which keeps its place and quantity. The key is made of the SKU and the text, so it changes; when the bag has a
    // line of the same SKU with that text already, the two become one.
    // -> { ok: true, key } | { ok: false, reason: 'not_found' | 'stock_limit' }
    setNote: function (key, msg) {
      follow();
      var l = find(key), text = String(msg == null ? '' : msg);
      if (!l) return { ok: false, reason: 'not_found' };
      var next = l.skuId + '::' + text, other = next === key ? null : find(next);
      if (other) {
        if (typeof l.max === 'number' && other.qty + l.qty > l.max) return { ok: false, reason: 'stock_limit' };
        l.qty += other.qty;
        l.ids = idsOf(l).concat(idsOf(other));
        lines = lines.filter(function (x) { return x !== other; });
      }
      l.key = next; l.msg = text;
      persist();
      return { ok: true, key: next };
    },

    // fn() after the bag changed in another tab: draw it again. Without a listener such a change waits for the next one made here. -> stop()
    onChange: function (fn) {
      if (typeof fn !== 'function') return function () {};
      listeners.push(fn);
      return function () { var i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); };
    },

    // Reconcile with the freshly loaded catalogue. Lines whose SKU id does
    // not exist in this shop's catalogue are discarded silently (stale data
    // from another shop / deleted SKU). Lines whose SKU exists but is sold
    // out are dropped and counted; surviving lines get current price/stock.
    // -> { removed: n, soldOut: n, changes: [{ key, name, variant, removed, qty, price }] }
    //    changes: one entry per line that is not as the customer left it, in the order of the bag. removed: '' | 'gone' | 'sold_out';
    //    qty (only ever lowered, to the stock) and price: null or { from, to }.
    reconcile: function (products) {
      follow();
      var skus = {}, changes = [];
      function changed(l, removed, qty, price) {
        changes.push({ key: l.key, name: l.name, variant: typeof l.variant === 'string' ? l.variant : l.size, removed: removed, qty: qty, price: price });
      }
      products.forEach(function (p) {
        (p.skus || []).forEach(function (s) { skus[s.id] = { sku: s, product: p }; });
      });
      var removed = 0, soldOut = 0;
      lines = lines.filter(function (l) {
        var hit = skus[l.skuId];
        if (!hit) { removed++; changed(l, 'gone', null, null); return false; }
        if (!C.isSkuSellable(hit.sku)) { soldOut++; changed(l, 'sold_out', null, null); return false; }
        var qty = l.qty, price = l.unitPrice;
        l.unitPrice = hit.sku.price_amount;
        l.max = capFor(hit.sku);
        if (!idsOf(l).length) l.ids = [newId()];   // saved by an earlier version
        if (typeof l.max === 'number' && l.qty > l.max) l.qty = l.max;
        l.name = hit.product.title;
        // v0.6.0: the options / variant follow the catalogue (an old line gains them; an edited SKU is shown as it is now).
        // A SKU without options keeps the label the line already has.
        l.options = plainOptions(hit.sku.options);
        var v = labelOf(l.options);
        if (v) { l.variant = v; l.size = v; }
        else if (typeof l.variant !== 'string') l.variant = l.size;
        if (l.qty !== qty || l.unitPrice !== price) {
          changed(l, '', l.qty !== qty ? { from: qty, to: l.qty } : null, l.unitPrice !== price ? { from: price, to: l.unitPrice } : null);
        }
        return true;
      });
      persist();   // v0.6.0: also when only options / variant / price changed
      return { removed: removed, soldOut: soldOut, changes: changes };
    }
  };

  // For checkout.js: the lines of an order that was made leave the bag, also under another note. What was put in while the order was on its way
  // stays: a line that is gone is never made up for by another one of the same SKU, which the customer may have added on purpose.
  C._internal.orderLines = function () { return lines.map(function (l) { return { key: l.key, ids: idsOf(l).slice(), qty: l.qty }; }); };
  C._internal.takeOrdered = function (sent) {
    follow();
    var rest = [];
    sent.forEach(function (x) {
      var l = x.ids.length ? lines.filter(function (y) { return idsOf(y).some(function (id) { return x.ids.indexOf(id) >= 0; }); })[0] : find(x.key);
      if (l) { l.qty -= x.qty; rest.push(l); }
    });
    // What is left of a line came later: it is another addition from here on. A second tab with the answer to the same order leaves it alone.
    rest.forEach(function (l) { l.ids = [newId()]; });
    lines = lines.filter(function (l) { return l.qty >= 1; });
    persist();
  };
})(window);
