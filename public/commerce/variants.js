/* ============================================================
   commerce/variants.js — LOCKED COMMERCE LAYER (do not edit from design work).

   Generic product variants: pure functions over the SKU `options` objects the platform
   returns (any keys: size, color, volume, material, ...). No I/O, no storage, no DOM, no copy:
   the design layer owns every label (content.js `optionLabels`) and every screen. Values are
   plain strings; objects, arrays, null and empty strings are ignored, numbers and booleans are
   converted. Axis order: `size` first, then the other keys in the order they first appear among
   the product's SKUs (by id). Value order inside an axis: for `size` the letter sizes from
   small to large (XS, S, M, L, XL, ...), then any other size; otherwise first appearance (never alphabetical: the merchant controls the display order through the
   order in which SKUs are created).

   ShopCommerce.variants.{axes, resolve, defaultSelection, label, priceRange}
   Loaded before commerce/checkout.js (which freezes ShopCommerce).
   ============================================================ */
(function (root) {
  'use strict';
  var C = root.ShopCommerce;
  var SIZE_ORDER = ['3XS', 'XXXS', '2XS', 'XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL', '2XL', 'XXXL', '3XL', '4XL', '5XL'];

  function isPrimitive(v) { return typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'; }

  // -> [[key, string value], ...] in the object's own key order; non-primitive and empty values dropped
  function pairs(options) {
    var out = [];
    if (!options || typeof options !== 'object' || Array.isArray(options)) return out;
    Object.keys(options).forEach(function (k) {
      if (k === '__proto__' || k === '') return;
      var v = options[k];
      if (!isPrimitive(v)) return;
      if (typeof v === 'number' && !isFinite(v)) return;
      var s = String(v);
      if (s.trim() === '') return;
      out.push([k, s]);
    });
    return out;
  }

  // -> a null-prototype map key -> string
  function valueMap(options) {
    var m = Object.create(null);
    pairs(options).forEach(function (p) { m[p[0]] = p[1]; });
    return m;
  }

  function skusOf(product) {
    var list = product && Array.isArray(product.skus) ? product.skus.filter(function (s) { return s && typeof s === 'object'; }) : [];
    // by id (stable: SKUs without a numeric id keep their position after the numbered ones)
    return list.map(function (s, i) { return { s: s, i: i }; }).sort(function (a, b) {
      var x = typeof a.s.id === 'number' ? a.s.id : Infinity, y = typeof b.s.id === 'number' ? b.s.id : Infinity;
      return x === y ? a.i - b.i : (x < y ? -1 : 1);
    }).map(function (o) { return o.s; });
  }

  function sellable(sku) { return typeof C.isSkuSellable === 'function' ? C.isSkuSellable(sku) : !!sku; }

  // The axes of a product: [{ key, vals: [string] }] in display order. Only products with more than one SKU have axes.
  function axisList(skus) {
    if (skus.length < 2) return [];
    var keys = [], vals = Object.create(null);
    skus.forEach(function (s) {
      pairs(s.options).forEach(function (p) {
        if (!vals[p[0]]) { vals[p[0]] = []; keys.push(p[0]); }
        if (vals[p[0]].indexOf(p[1]) < 0) vals[p[0]].push(p[1]);
      });
    });
    if (keys.indexOf('size') > 0) { keys.splice(keys.indexOf('size'), 1); keys.unshift('size'); }
    return keys.map(function (k) {
      var v = vals[k].slice();
      if (k === 'size') {
        var first = SIZE_ORDER.filter(function (x) { return v.indexOf(x) >= 0; });
        v = first.concat(v.filter(function (x) { return first.indexOf(x) < 0; }));
      }
      return { key: k, vals: v };
    });
  }

  function cleanSelection(selection) {
    var m = Object.create(null);
    pairs(selection).forEach(function (p) { m[p[0]] = p[1]; });
    return m;
  }

  // -> [{ key, values: [{ value, available }] }]. `available`: with the OTHER axes' current choices applied, at least one
  // sellable SKU carries the value (so a design can show it as sold out). [] for a product with no options or a single SKU.
  function axes(product, selection) {
    var skus = skusOf(product), list = axisList(skus), sel = cleanSelection(selection);
    return list.map(function (ax) {
      return {
        key: ax.key,
        values: ax.vals.map(function (v) {
          var ok = skus.some(function (s) {
            if (!sellable(s)) return false;
            var m = valueMap(s.options);
            if (m[ax.key] !== v) return false;
            return list.every(function (o) { return o.key === ax.key || sel[o.key] === undefined || m[o.key] === sel[o.key]; });
          });
          return { value: v, available: ok };
        })
      };
    });
  }

  // -> { sku: ProductSKU | null, complete: boolean }. A single-SKU product always resolves to its SKU. `complete` = every axis
  // has a chosen value; `sku` is null while incomplete or when no SKU has that combination. The SKU may be sold out:
  // check C.isSkuSellable before adding it to the cart.
  function resolve(product, selection) {
    var skus = skusOf(product);
    if (skus.length === 0) return { sku: null, complete: false };
    if (skus.length === 1) return { sku: skus[0], complete: true };
    var list = axisList(skus), sel = cleanSelection(selection);
    var complete = list.every(function (ax) { return sel[ax.key] !== undefined; });
    if (!complete) return { sku: null, complete: false };
    // the first SKU with this combination; when twins share it, a sellable one wins over a sold-out one
    var found = null;
    for (var i = 0; i < skus.length; i++) {
      var m = valueMap(skus[i].options);
      if (!list.every(function (ax) { return m[ax.key] === sel[ax.key]; })) continue;
      if (sellable(skus[i])) return { sku: skus[i], complete: true };
      if (!found) found = skus[i];
    }
    return { sku: found, complete: true };
  }

  // Position of a SKU in display order (compares axis by axis).
  function rankOf(sku, list) {
    var m = valueMap(sku.options);
    return list.map(function (ax) { var i = ax.vals.indexOf(m[ax.key]); return i < 0 ? 1e6 : i; });
  }
  function cmpRank(a, b) {
    for (var i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i];
    return 0;
  }

  // -> { key: value }: size M when a sellable M exists, otherwise the first sellable SKU in display order, otherwise
  // (everything sold out) M if there is one, else the first SKU. {} when the product has no axes.
  function defaultSelection(product) {
    var skus = skusOf(product), list = axisList(skus);
    if (list.length === 0) return {};
    var any = skus.filter(sellable);
    var pool = any.length ? any : skus;
    var ranked = pool.map(function (s, i) { return { s: s, i: i, r: rankOf(s, list) }; }).sort(function (a, b) { return cmpRank(a.r, b.r) || a.i - b.i; });
    var pick = ranked.filter(function (o) { return valueMap(o.s.options).size === 'M'; })[0] || ranked[0];
    var m = valueMap(pick.s.options), out = {};
    list.forEach(function (ax) { if (m[ax.key] !== undefined) out[ax.key] = m[ax.key]; });
    return out;
  }

  // -> 'M / 紅色'-style text from a SKU/order-item `options` object: size first, then the other keys in their own order, values
  // joined with ' / '. '' for null, {} or nothing usable. Raw values: localising them is the design layer's job.
  function label(options) {
    var p = pairs(options);
    p.sort(function (a, b) { return (a[0] === 'size' ? 0 : 1) - (b[0] === 'size' ? 0 : 1); });
    var size = p.filter(function (x) { return x[0] === 'size'; }), rest = p.filter(function (x) { return x[0] !== 'size'; });
    return size.concat(rest).map(function (x) { return x[1]; }).join(' / ');
  }

  // -> { min, max, varies } over the sellable SKUs (all SKUs when none is sellable); zeros when there is no priced SKU
  function priceRange(product) {
    var skus = skusOf(product).filter(function (s) { return typeof s.price_amount === 'number' && isFinite(s.price_amount); });
    var sell = skus.filter(sellable);
    var pool = sell.length ? sell : skus;
    if (!pool.length) return { min: 0, max: 0, varies: false };
    var prices = pool.map(function (s) { return s.price_amount; });
    var min = Math.min.apply(null, prices), max = Math.max.apply(null, prices);
    return { min: min, max: max, varies: min !== max };
  }

  C.variants = {
    axes: axes,
    resolve: resolve,
    defaultSelection: defaultSelection,
    label: label,
    priceRange: priceRange
  };
})(window);
