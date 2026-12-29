/* ============================================================
   commerce/api.js — LOCKED COMMERCE LAYER (do not edit from design work).

   Platform API client: publishable key, timeout, never-throws fetch
   wrapper, catalogue loading, money formatting, SKU availability.
   Exposes the documented surface on window.ShopCommerce (see
   commerce/public-api.json). Nothing outside public/commerce/ may touch
   the API directly, or read config.apiBase / config.publishableKey.
   ============================================================ */
(function (root) {
  'use strict';
  var C = root.ShopCommerce = root.ShopCommerce || {};
  var CONFIG = root.SHOP_CONFIG || {};

  function apiUrl(path) { return String(CONFIG.apiBase || '').replace(/\/+$/, '') + path; }

  // Shared fetch wrapper: injects the publishable key, an optional bearer
  // token or extra headers, JSON-encodes a body, applies a 15s timeout (opts.timeoutMs overrides) and
  // never throws. Callers get {status, data}; status 0 = network failure /
  // timeout / unparseable response. (Internal: shared via C._internal.)
  function apiFetch(path, opts) {
    opts = opts || {};
    var headers = { 'X-Publishable-Key': CONFIG.publishableKey };
    if (opts.headers) { for (var k in opts.headers) headers[k] = opts.headers[k]; }
    if (opts.auth) headers['Authorization'] = 'Bearer ' + opts.auth;
    if (opts.body !== undefined) headers['content-type'] = 'application/json';

    var controller = root.AbortController ? new AbortController() : null;
    var timer = setTimeout(function () { if (controller) controller.abort(); }, opts.timeoutMs || 15000);

    return fetch(apiUrl(path), {
      method: opts.method || 'GET',
      headers: headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      cache: opts.cache,
      signal: controller ? controller.signal : undefined
    }).then(function (res) {
      // 304 and other bodiless answers have no JSON: data stays null. `etag` lets the content loader revalidate.
      return res.json().catch(function () { return null; }).then(function (data) {
        // `searchApplied`: the platform's confirmation that it used the search parameters (see searchProducts).
        var applied = res.headers && res.headers.get ? res.headers.get('X-Search-Applied') : null;
        return { status: res.status, data: data, etag: res.headers && res.headers.get ? res.headers.get('ETag') : null, searchApplied: applied === '1', retryAfter: res.headers && res.headers.get ? res.headers.get('Retry-After') : null };
      });
    }).catch(function () {
      return { status: 0, data: null };
    }).then(function (r) {
      clearTimeout(timer);
      return r;
    });
  }

  function describeApiError(r) {
    if (r.status === 404) return '商店設定有誤（publishable key 無效），請聯絡網站管理者';
    if (r.status === 503) return '商店目前無法使用，請稍後再試';
    if (r.status === 0) return '網路連線失敗，請檢查網路後重新整理';
    return '伺服器發生錯誤，請稍後再試';
  }

  function money(n) { return 'NT$' + n.toLocaleString('en-US'); }

  // A SKU can be bought when the platform says it is active and has stock.
  // The public API exposes both `is_active` and `stock_qty` on every SKU.
  // (stock_qty is a snapshot, not a reservation: checkout can still 422.)
  function isSkuSellable(sku) {
    return !!sku && sku.is_active !== false && !(typeof sku.stock_qty === 'number' && sku.stock_qty <= 0);
  }

  // Flat list of categories derived from the products themselves; used only
  // when GET /site/categories is unavailable.
  function categoriesFromProducts(products) {
    var seen = {}, out = [];
    products.forEach(function (p) {
      (p.categories || []).forEach(function (c) {
        if (!seen[c.slug]) {
          seen[c.slug] = true;
          out.push({ id: c.id, name: c.name, slug: c.slug, parent_id: null, position: out.length, children: [] });
        }
      });
    });
    return out;
  }

  // Origins of the product images the platform returned. The content loader treats them, plus the optional
  // SHOP_CONFIG.imageOrigin, as the only hosts an `image` content value may point to.
  var imageOrigins = {};
  var imageOriginListeners = [];   // content.js re-renders when the catalogue brings a new image origin
  function noteImageOrigins(products) {
    var before = Object.keys(imageOrigins).length;
    products.forEach(function (p) {
      (p.images || []).forEach(function (im) {
        var u = im && im.urls;
        if (!u) return;
        ['thumb', 'large'].forEach(function (k) {
          try { var o = new URL(u[k]); if (o.protocol === 'https:' || o.protocol === 'http:') imageOrigins[o.origin] = true; } catch (e) { /* not a URL */ }
        });
      });
    });
    if (Object.keys(imageOrigins).length !== before) {
      imageOriginListeners.slice().forEach(function (fn) { try { fn(); } catch (e) { /* a listener must not break the catalogue */ } });
    }
  }

  function fetchAllProducts() {
    var all = [];
    function page(n) {
      return apiFetch('/api/v1/site/products?page_size=100&page=' + n).then(function (r) {
        if (r.status !== 200 || !r.data || !Array.isArray(r.data.products)) return { failed: r };
        all = all.concat(r.data.products);
        if (r.data.products.length && all.length < (r.data.total || 0) && n < 20) return page(n + 1);
        return { products: all };
      });
    }
    return page(1);
  }

  // Resolves to { ok, products, shippingMethods, categories, featuredSlugs, error }.
  // `categories` is the public category tree (CategoryNode[]).
  C.loadCatalog = function () {
    return Promise.all([
      fetchAllProducts(),
      apiFetch('/api/v1/site/shipping-methods'),
      apiFetch('/api/v1/site/categories'),
      // Ordered product slugs of the featured category (server-side order,
      // includes subcategories). Failure just means "no featured picks".
      apiFetch('/api/v1/site/products?page_size=12&category=' + encodeURIComponent(CONFIG.featuredCategory || ''))
    ]).then(function (res) {
      var pr = res[0], sr = res[1], cr = res[2], fr = res[3];
      if (pr.failed) return { ok: false, error: describeApiError(pr.failed) };
      noteImageOrigins(pr.products);
      if (!(sr.status === 200 && sr.data && Array.isArray(sr.data.shipping_methods))) {
        return { ok: false, error: describeApiError(sr) };
      }
      var cats = (cr.status === 200 && cr.data && Array.isArray(cr.data.categories))
        ? cr.data.categories : categoriesFromProducts(pr.products);
      var featured = (fr.status === 200 && fr.data && Array.isArray(fr.data.products))
        ? fr.data.products.map(function (p) { return p.slug; }) : [];
      return {
        ok: true, products: pr.products, shippingMethods: sr.data.shipping_methods,
        categories: cats, featuredSlugs: featured, error: ''
      };
    });
  };

  /* ---------- server-side search (v0.7.0) ---------- */

  var SORTS = { 'default': 1, newest: 1, price_asc: 1, price_desc: 1 };
  var searchSeq = 0;   // the latest searchProducts call; an older answer is dropped (reason 'superseded')

  function runeLen(s) { return Array.from(s).length; }
  function clipRunes(s, n) { return Array.from(s).slice(0, n).join(''); }
  // A non-negative whole number in the smallest currency unit; undefined when absent; NaN when it is not one.
  function priceArg(v) {
    if (v === undefined || v === null || v === '') return undefined;
    if (typeof v === 'string' && !/^\d{1,15}$/.test(v)) return NaN;
    var n = typeof v === 'string' ? Number(v) : v;
    return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : NaN;
  }
  function wholeArg(v, dflt, max) {
    if (v === undefined || v === null || v === '') return dflt;
    var n = typeof v === 'string' && /^\d{1,9}$/.test(v) ? Number(v) : v;
    return typeof n === 'number' && Number.isSafeInteger(n) && n >= 1 && n <= max ? n : NaN;
  }

  // opts: { q?, category?, sort?, inStock?, minPrice?, maxPrice?, options?: {key: value, ...}, page?, pageSize? }.
  // Resolves to {ok:true, products, total, page, pageSize} or {ok:false, reason, error}; reason is one of
  //   'superseded'  a newer searchProducts call was made meanwhile: ignore this answer;
  //   'invalid'     the arguments (or the platform, 422) were refused; nothing is wrong with the shop;
  //   'unsupported' the platform did not confirm it applied the search (no X-Search-Applied header: an older platform
  //                 answers with the whole unfiltered list): the list is NOT returned, so it can never be shown as a result;
  //   'offline'     no network / timeout;  'api' any other platform trouble.
  // Every value is encoded with URLSearchParams; nothing is ever placed in the path.
  C.searchProducts = function (opts) {
    var mine = ++searchSeq;   // even a call that fails validation makes the older ones stale
    opts = opts && typeof opts === 'object' ? opts : {};
    function fail(reason, error) { return Promise.resolve({ ok: false, reason: reason, error: error || '' }); }
    var qs = new URLSearchParams(), needsHeader = false;

    if (opts.q !== undefined && opts.q !== null && typeof opts.q !== 'string') return fail('invalid', 'q must be a string');
    // Control characters (a NUL makes the database refuse the query) become spaces; the platform allows 100 characters.
    var q = clipRunes(String(opts.q || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim(), 100);
    if (q) { qs.set('q', q); needsHeader = true; }

    if (opts.category !== undefined && opts.category !== null && opts.category !== '') {
      if (typeof opts.category !== 'string' || opts.category.length > 200) return fail('invalid', 'category must be a slug');
      qs.set('category', opts.category);
    }

    if (opts.sort !== undefined && opts.sort !== null && opts.sort !== '') {
      if (typeof opts.sort !== 'string' || !Object.prototype.hasOwnProperty.call(SORTS, opts.sort)) return fail('invalid', 'unknown sort');
      if (opts.sort !== 'default') { qs.set('sort', opts.sort); needsHeader = true; }
    }

    if (opts.inStock !== undefined && opts.inStock !== null && typeof opts.inStock !== 'boolean') return fail('invalid', 'inStock must be a boolean');
    if (opts.inStock === true) { qs.set('in_stock', 'true'); needsHeader = true; }

    var minP = priceArg(opts.minPrice), maxP = priceArg(opts.maxPrice);
    if (minP !== minP || maxP !== maxP) return fail('invalid', 'a price must be a non-negative whole number');
    if (minP !== undefined && maxP !== undefined && minP > maxP) return fail('invalid', 'minPrice is above maxPrice');
    if (minP !== undefined) { qs.set('min_price', String(minP)); needsHeader = true; }
    if (maxP !== undefined) { qs.set('max_price', String(maxP)); needsHeader = true; }

    if (opts.options !== undefined && opts.options !== null) {
      if (typeof opts.options !== 'object' || Array.isArray(opts.options)) return fail('invalid', 'options must be an object of key: value');
      var keys = Object.keys(opts.options).filter(function (k) { var x = opts.options[k]; return x !== undefined && x !== null && x !== ''; });
      if (keys.length > 4) return fail('invalid', 'at most 4 option filters');
      for (var i = 0; i < keys.length; i++) {
        var k = keys[i], v = opts.options[k];
        if (typeof v === 'number' && Number.isFinite(v)) v = String(v);
        if (typeof v !== 'string' || !k || !v || k.indexOf(':') >= 0 || runeLen(k) > 40 || runeLen(v) > 40) return fail('invalid', 'bad option filter');
        qs.append('option', k + ':' + v);
        needsHeader = true;
      }
    }

    var page = wholeArg(opts.page, 1, 1000000), size = wholeArg(opts.pageSize, 24, 100);
    if (page !== page || size !== size) return fail('invalid', 'page and pageSize must be whole numbers (pageSize up to 100)');
    qs.set('page', String(page)); qs.set('page_size', String(size));

    return apiFetch('/api/v1/site/products?' + qs.toString()).then(function (r) {
      if (mine !== searchSeq) return { ok: false, reason: 'superseded', error: '' };
      if (r.status === 422) return { ok: false, reason: 'invalid', error: '' };
      if (r.status === 0) return { ok: false, reason: 'offline', error: describeApiError(r) };
      if (r.status !== 200 || !r.data || !Array.isArray(r.data.products)) return { ok: false, reason: 'api', error: describeApiError(r) };
      // An older platform ignores the parameters it does not know and answers with the whole list: never present that as a result.
      if (needsHeader && !r.searchApplied) return { ok: false, reason: 'unsupported', error: '' };
      var products = r.data.products.filter(function (p) { return p && typeof p === 'object' && !Array.isArray(p); });
      noteImageOrigins(products);
      var total = typeof r.data.total === 'number' && r.data.total >= 0 ? r.data.total : products.length;
      return { ok: true, products: products, total: total, page: page, pageSize: size };
    });
  };

  C.money = money;
  C.describeApiError = describeApiError;
  C.isSkuSellable = isSkuSellable;
  // The one-time token of an e-mail verification link (#/verify-email/<token>) is taken here, in the first core script, before any design
  // code runs, and leaves the address bar and the history entry in the same step. It stays in this closure for member.js (confirmEmail).
  // Known limit: the browser itself keeps the address the page was opened with (performance.getEntriesByType('navigation')[0].name), and no
  // script can clear it, so other code on the page could still read a token there until it is used or expires.
  var verifyToken = '';
  function takeVerifyToken() {
    var loc = root.location, h = String((loc && loc.hash) || ''), m = /^#\/?verify-email\/([^\/?#]+)/.exec(h);
    if (m) {
      try { verifyToken = decodeURIComponent(m[1]); } catch (e) { verifyToken = m[1]; }
      try { root.history.replaceState(null, '', loc.pathname + loc.search + '#/verify-email'); } catch (e) { /* it still never leaves this closure */ }
    } else if (!/^#\/?verify-email\/?$/.test(h)) verifyToken = '';   // left the page: the token goes too
  }
  takeVerifyToken();
  if (typeof root.addEventListener === 'function') root.addEventListener('hashchange', takeVerifyToken);   // before the design layer's own listener
  var verifyLink = { token: function () { return verifyToken; }, drop: function () { verifyToken = ''; } };

  C._internal = { apiFetch: apiFetch, config: CONFIG, imageOrigins: imageOrigins, imageOriginListeners: imageOriginListeners, verifyLink: verifyLink };
})(window);
