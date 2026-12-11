/* ============================================================
   Default merchant storefront (neutral template design).
   Zero-build vanilla JS. State -> HTML string -> #app, with
   event delegation. No dependencies.

   DESIGN LAYER. Views and state only. Everything that talks to the
   platform API (catalogue fetch, cart store, checkout, payment redirect)
   lives in the locked layer public/commerce/** and is reached ONLY through
   window.ShopCommerce (documented in commerce/public-api.json; enforced by
   scripts/check-layers.mjs). Static copy lives in content.js; deployment
   settings (API base URL, publishable key) in config.js / config.local.js.

   PLATFORM CONTENT (v0.3.0): the shop's editable copy is read at runtime from the platform content store through
   ShopCommerce.content (documents global, home, story, faq, product-info; see content.schema.json). content.js stays the
   DEFAULT copy: a field with no published platform value renders the content.js value. First paint waits at most
   CONTENT_BUDGET_MS for the content request (a repeat visit within 5 minutes has it from the session cache at once), so
   there is normally no flash of the defaults; a slow network renders the defaults and swaps when the content arrives.
   Content values only ever enter the page through esc() (text), never as HTML.

   Product/SKU/shipping/category/image data comes from the `ecommerce`
   platform's public storefront API at runtime — a network dependency, not a
   build dependency; the site ships as-is with no bundler and no package.json.
   ============================================================ */
(function () {
  'use strict';

  /* ---------- Layers ---------- */

  var Commerce = window.ShopCommerce;   // locked commerce layer (public/commerce/)
  var DEFAULTS = window.SHOP_CONTENT;   // default copy and design constants (content.js)
  var CONTENT = DEFAULTS;               // what the views read: the defaults overlaid with published platform content
  // Shop-level switches from config.js. (The API endpoint settings are never read here.)
  var SHOP_SETTINGS = {
    showPrices: window.SHOP_CONFIG.showPrices !== false,
    featuredCategory: window.SHOP_CONFIG.featuredCategory || 'new-arrivals'
  };
  var CONFIG = { accent: CONTENT.accent, showPrices: SHOP_SETTINGS.showPrices };

  // Below this the phone layout takes over, full-bleed. This is the only thing
  // that decides the layout — visitors cannot pin one.
  // Kept under tablet-portrait width so iPads get the web layout, not a
  // stretched phone app.
  var MOBILE_BP = 720;

  /* ---------- Display logic ---------- */

  // Variants (v0.6.0): a product may have any option axes (size, color, volume, ...). ShopCommerce.variants derives the axes and
  // the SKU from the SKUs the API returns; this file only draws them. Axis names and value texts are the design constants
  // `optionLabels` in content.js (nothing found there: the raw key / value is shown). Prices on cards use the range of the SKUs.
  var SORTS = CONTENT.sorts;

  var TABS = [
    { k: 'home', icon: '⌂', label: '首頁', href: '#/' },
    { k: 'shop', icon: '⌕', label: '探索', href: '#/shop' },
    { k: 'fav', icon: '♡', label: '收藏', href: '#/favourites' },
    { k: 'me', icon: '☺', label: '我的', href: '#/account' }
  ];

  /* ---------- State ---------- */

  var state = {
    route: 'home',
    cat: '',   // category slug; '' = all
    pslug: '',
    mode: window.innerWidth < MOBILE_BP ? 'mobile' : 'desktop',
    sort: '推薦',
    cartOpen: false,
    fav: [],
    qty: 1,
    sel: null,   // chosen option values { axisKey: value } for the open product; null = the default choice
    pImg: 0,
    msg: '',
    faq: null,
    pinfo: null,
    step: 0,
    ship: null,
    done: false,
    toast: '',
    // Search page (v0.7.0): the criteria come from the hash (#/search?q=...); q is also the text being typed.
    search: { q: '', cat: '', sort: 'default', stock: false, min: '', max: '', opts: [], page: 1, status: 'idle', products: [], total: 0, error: '', fallback: false, waitCatalog: false, filtersOpen: false, minDraft: '', maxDraft: '', priceError: '', focus: false },
    email: '',
    emailMsg: '',
    emailOk: false,
    form: { email: '', name: '', phone: '', addr: '', date: '' },
    errors: {},
    // status: idle | pending | redirecting | error. `key` doubles as the
    // Idempotency-Key sent with guest checkout AND as the test for whether
    // an in-flight response still belongs to the current checkout attempt
    // (see handleCheckoutResponse). `order` holds the server's authoritative
    // amounts once an order exists, for the confirmation screen.
    // `paymentIssue`: '' | 'no-token' | 'init-failed' — see initiatePayment().
    submit: { status: 'idle', key: '', error: '', order: null, paymentIssue: '' },
    // Catalog: products + shipping methods sourced from the platform API.
    // status: idle | loading | ready | error. Fetched once at boot — see
    // loadCatalog().
    catalog: { status: 'idle', products: [], shippingMethods: [], categories: [], featuredSlugs: [], error: '' },
    // Populated by loadOrderStatus() for the #/order-status route.
    orderStatus: { status: 'idle', order: null, error: '' },
    // Customer account (v0.6.0): the session itself lives in ShopCommerce.member; this is only what the screens show.
    acct: { ready: false, signedIn: false, email: '', profile: null, recent: null, list: null, order: null, points: null },
    auth: { email: '', password: '', password2: '', remember: false, status: 'idle', error: '', errors: {}, notice: '' },
    reset: { email: '', token: '', password: '', password2: '', status: 'idle', error: '', sent: false, unavailable: false },
    returnTo: '',     // where to go after signing in (only #/account... or #/checkout)
    leaving: false,   // a sign-out is in progress (do not remember the page as a return target)
    orderId: ''
  };

  /* ---------- Helpers ---------- */

  var app = document.getElementById('app');
  var toastTimer = null;

  // Multi-line text (title fields): escape, then turn each newline into <br>. Never insert content as raw HTML.
  function lines(s) {
    return esc(s).replace(/\r?\n/g, '<br>');
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  var money = Commerce.money;

  /* ---------- Platform content (ShopCommerce.content) over the defaults ---------- */

  // Content document key -> what it feeds. Keys are the ones declared in content.schema.json "documents".
  var CONTENT_KEYS = ['global', 'home', 'story', 'faq', 'product-info'];
  var CONTENT_BUDGET_MS = 600;     // longest first paint waits for the content request
  var booted = false;              // render() does nothing before the first paint decision

  function str(v, d) { return typeof v === 'string' ? v : d; }
  function sub(src, def, keys) {
    var o = {};
    keys.forEach(function (k) { o[k] = str(src && src[k], def[k]); });
    return o;
  }
  function pairs(src, d) {
    if (!src || !Array.isArray(src.items)) return d;
    return src.items.filter(function (x) { return x && typeof x.q === 'string' && typeof x.a === 'string'; })
      .map(function (x) { return { q: x.q, a: x.a }; });
  }

  // CONTENT = DEFAULTS with every published platform field laid over it. A document that is not published (or whose
  // field is missing or of the wrong type) leaves the content.js default in place. Pure function of the two inputs.
  function buildPlatformContent() {
    var g = Commerce.content.get('global'), h = Commerce.content.get('home'), st = Commerce.content.get('story');
    var D = DEFAULTS;
    var next = {};
    Object.keys(D).forEach(function (k) { next[k] = D[k]; });
    if (g) {
      next.accent = /^#[0-9a-fA-F]{6}$/.test(g.accent || '') ? g.accent : D.accent;
      next.brand = sub(g.brand, D.brand, ['name', 'footer']);
      next.searchPlaceholder = str(g.searchPlaceholder, D.searchPlaceholder);
      next.noteLabel = str(g.noteLabel, D.noteLabel);
      next.featuredTitle = str(g.featuredTitle, D.featuredTitle);
      next.instagram = sub(g.instagram, D.instagram, ['handle']);
      next.store = sub(g.store, D.store, ['name', 'address', 'addressShort', 'hours', 'hoursShort', 'tel']);
      next.newsletter = sub(g.newsletter, D.newsletter, ['title', 'success']);
      next.promo = sub(g.promo, D.promo, ['title', 'sub', 'cta']);
    }
    if (h) {
      next.hero = sub(h.hero, D.hero, ['eyebrow', 'title', 'lede']);
      next.storyTeaser = sub(h.storyTeaser, D.storyTeaser, ['eyebrow', 'title', 'lede']);
    }
    if (st) {
      var o = sub(st, D.story, ['eyebrow', 'title']);
      o.paragraphs = Array.isArray(st.paragraphs) ? st.paragraphs.filter(function (t) { return typeof t === 'string'; }) : D.story.paragraphs;
      next.story = o;
    }
    next.faq = pairs(Commerce.content.get('faq'), D.faq);
    next.pinfo = pairs(Commerce.content.get('product-info'), D.pinfo);
    return next;
  }
  // Malformed platform content must never blank the page: any failure while overlaying keeps the shipped defaults.
  function applyPlatformContent() {
    try {
      var next = buildPlatformContent();
      document.documentElement.style.setProperty('--accent', next.accent);
      CONTENT = next;
    } catch (e) {
      CONTENT = DEFAULTS;
      try { document.documentElement.style.setProperty('--accent', DEFAULTS.accent); } catch (e2) { /* nothing more to do */ }
    }
  }

  // Product images are API URLs (CSS background). A URL that fails to load
  // simply leaves the `--placeholder` colour the stylesheet already paints
  // behind every media box, so a broken or missing image is a neutral tile.
  function imgCss(url) {
    if (!url) return '';
    var safe = encodeURI(url).replace(/'/g, '%27').replace(/\(/g, '%28').replace(/\)/g, '%29');
    return 'background-image:url(' + esc(safe) + ')';
  }

  function find(arr, fn) {
    for (var i = 0; i < arr.length; i++) if (fn(arr[i])) return arr[i];
    return null;
  }

  function cls() {
    var out = [];
    for (var i = 0; i < arguments.length; i++) if (arguments[i]) out.push(arguments[i]);
    return out.join(' ');
  }

  function shopHref(cat) {
    return cat ? '#/shop/' + encodeURIComponent(cat) : '#/shop';
  }

  function flash(text) {
    clearTimeout(toastTimer);
    state.toast = text;
    render();
    toastTimer = setTimeout(function () { state.toast = ''; render(); }, 2200);
  }

  /* ---------- Catalog (products / SKUs / categories / shipping methods) ---------- */

  // The fetching itself is the commerce layer's job (Commerce.loadCatalog).
  function loadCatalog() {
    state.catalog.status = 'loading';
    Commerce.loadCatalog().then(function (r) {
      if (r.ok) {
        state.catalog.products = r.products;
        state.catalog.shippingMethods = r.shippingMethods;
        state.catalog.categories = r.categories;
        state.catalog.featuredSlugs = r.featuredSlugs;
        state.catalog.status = 'ready';
        state.catalog.error = '';
        if (state.ship == null && state.catalog.shippingMethods.length) {
          state.ship = state.catalog.shippingMethods[0].id;
        }
        // Drop cart lines that don't belong to this catalogue (stale / other shop / sold out).
        if (state.route === 'search' && state.search.waitCatalog) runSearch();
        var rc = Commerce.cart.reconcile(r.products);
        if (rc.soldOut) { flash('購物袋中有商品已售完，已為你移除'); return; }
      } else {
        state.catalog.status = 'error';
        state.catalog.error = r.error;
        if (state.route === 'search' && state.search.waitCatalog) runSearch();
      }
      render();
    });
  }

  // Shared loading/error partial for every catalog-reading view, in both
  // the desktop and mobile trees — reuses the existing empty-state CSS
  // (no new stylesheet surface needed). Only called when status !== 'ready'.
  function catalogStatusBlock(mobile) {
    var boxClass = mobile ? 'm-empty' : 'empty-state';
    if (state.catalog.status === 'error') {
      return '<div class="' + boxClass + '">' + esc(state.catalog.error || '商品載入失敗，請稍後再試。') +
        '<br><a class="rule-link" style="margin-top:16px" href="#" data-act="retryCatalog">重新載入</a></div>';
    }
    return '<div class="' + boxClass + '">商品載入中…</div>';
  }

  function productBySlug(slug) {
    return find(state.catalog.products, function (p) { return p.slug === slug; });
  }

  // ---- images: product.images[] -> urls.thumb (lists) / urls.large (detail, hero)
  function productImages(p) { return (p && p.images) || []; }
  function imgUrl(im, variant) { return im && im.urls ? (im.urls[variant] || null) : null; }
  function thumbOf(p) { return imgUrl(productImages(p)[0], 'thumb'); }
  function largeOf(p) { return imgUrl(productImages(p)[0], 'large'); }

  // ---- categories: tree from GET /site/categories, membership from product.categories
  function findCat(nodes, slug) {
    for (var i = 0; i < nodes.length; i++) {
      if (nodes[i].slug === slug) return nodes[i];
      var hit = findCat(nodes[i].children || [], slug);
      if (hit) return hit;
    }
    return null;
  }

  function catSlugs(node, out) {
    out = out || [];
    out.push(node.slug);
    (node.children || []).forEach(function (c) { catSlugs(c, out); });
    return out;
  }

  // Products in a category or any of its subcategories, in catalogue order.
  function productsInCat(slug) {
    var node = findCat(state.catalog.categories, slug);
    var set = node ? catSlugs(node) : [slug];
    return state.catalog.products.filter(function (p) {
      return (p.categories || []).some(function (c) { return set.indexOf(c.slug) >= 0; });
    });
  }

  function catName(slug) {
    var node = findCat(state.catalog.categories, slug);
    return node ? node.name : '';
  }

  // Top-level categories worth showing: the featured category is a home-page
  // block, not a shelf, and empty categories are hidden.
  function shopCategories() {
    if (state.catalog.status !== 'ready') return [];
    return state.catalog.categories.filter(function (c) {
      return c.slug !== SHOP_SETTINGS.featuredCategory && productsInCat(c.slug).length > 0;
    });
  }

  function primaryCatName(p) {
    var c = find((p && p.categories) || [], function (x) { return x.slug !== SHOP_SETTINGS.featuredCategory; });
    return c ? c.name : '';
  }

  function chipCats() {
    return [{ slug: '', name: '全部' }].concat(shopCategories());
  }

  function catTitle() {
    return state.cat ? (catName(state.cat) || '…') : '全部';
  }

  function navItems() {
    return shopCategories().map(function (c) { return { label: c.name, cat: c.slug }; }).concat(CONTENT.navPages);
  }

  // Home "本季新品": the featured category (server order); first 3 products if it is empty.
  function featuredProducts() {
    if (state.catalog.status !== 'ready') return [];
    var picked = state.catalog.featuredSlugs.map(productBySlug).filter(Boolean);
    return (picked.length ? picked : state.catalog.products).slice(0, 3);
  }

  // Hero and Instagram-style grid are picked from products that have images.
  function imagePool() {
    if (state.catalog.status !== 'ready') return [];
    return state.catalog.products.filter(function (p) { return productImages(p).length > 0; });
  }
  function heroPicks() { var pool = imagePool(); return [pool[0] || null, pool[1] || pool[0] || null]; }
  function gridPicks() { var pool = imagePool(); return (pool.length >= 6 ? pool.slice(2, 6) : pool.slice(0, 4)); }

  function productHref(p) { return p ? '#/product/' + encodeURIComponent(p.slug) : '#/shop'; }

  var HAS = Object.prototype.hasOwnProperty;
  function optionEntry(key) {
    var L = DEFAULTS.optionLabels;
    return L && HAS.call(L, key) ? L[key] : null;
  }
  // Display name of an axis: optionLabels[key] (a string, or { label, values }); the raw key when there is none.
  function axisLabel(key) {
    var e = optionEntry(key);
    if (typeof e === 'string') return e;
    return e && typeof e.label === 'string' && e.label ? e.label : key;
  }
  // Display text of one value of an axis; the raw value when there is no text for it.
  function valueLabel(key, value) {
    var e = optionEntry(key);
    var vs = e && typeof e === 'object' ? e.values : null;
    return vs && HAS.call(vs, value) && typeof vs[value] === 'string' ? vs[value] : value;
  }
  // Text of a SKU's / cart line's / order item's `options` object: size first, then the other axes in their order, joined by " / ".
  function optionsText(options) {
    if (!options || typeof options !== 'object') return '';
    var keys = Object.keys(options).filter(function (k) {
      var v = options[k];
      return k !== '__proto__' && (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') && String(v).trim() !== '';
    });
    keys.sort(function (a, b) { return (a === 'size' ? 0 : 1) - (b === 'size' ? 0 : 1); });
    return keys.map(function (k) { return valueLabel(k, String(options[k])); }).join(' / ');
  }

  // The complete choice for a product: what the shopper picked (state.sel) where it is still valid, the default otherwise.
  // A choice that no longer resolves to something buyable falls back to the default (which prefers a sellable SKU).
  function currentSel(p) {
    var def = Commerce.variants.defaultSelection(p), chosen = state.sel || {}, sel = {};
    Commerce.variants.axes(p, {}).forEach(function (ax) {
      var ok = ax.values.some(function (v) { return v.value === chosen[ax.key]; });
      sel[ax.key] = ok ? chosen[ax.key] : def[ax.key];
    });
    var r = Commerce.variants.resolve(p, sel);
    if (!r.sku || !Commerce.isSkuSellable(r.sku)) return def;
    return sel;
  }

  // The SKU the product page currently stands on (may be sold out when everything is).
  function currentSku(p) { return p ? Commerce.variants.resolve(p, currentSel(p)).sku : null; }

  // Shopper picks value j of axis i. Other axes keep their value when it still has a sellable SKU together with the new one,
  // otherwise move to their first value that does.
  function chooseOption(p, i, j) {
    var sel = currentSel(p), axs = Commerce.variants.axes(p, sel), ax = axs[i];
    var v = ax && ax.values[j];
    if (!v || !v.available) return;
    var next = {};
    next[ax.key] = v.value;
    axs.forEach(function (o) {
      if (o.key === ax.key) return;
      var here = Commerce.variants.axes(p, next).filter(function (x) { return x.key === o.key; })[0];
      if (!here) return;
      var keep = here.values.filter(function (x) { return x.value === sel[o.key] && x.available; })[0];
      var any = here.values.filter(function (x) { return x.available; })[0];
      var pick = keep || any;
      if (pick) next[o.key] = pick.value;
    });
    state.sel = next;
  }

  // One group of chips per axis (desktop and mobile share it; the classes differ).
  function optionGroups(p, kind) {
    var sel = currentSel(p);
    return Commerce.variants.axes(p, sel).map(function (ax, i) {
      var chips = ax.values.map(function (v, j) {
        var on = sel[ax.key] === v.value;
        return '<button class="' + cls(kind === 'm' ? 'm-size' : 'size-btn', on && 'is-on') + '" ' +
          'data-act="setOpt" data-a="' + i + '.' + j + '" aria-pressed="' + on + '"' + (v.available ? '' : ' disabled') + '>' +
          esc(valueLabel(ax.key, v.value)) + (v.available ? '' : ' · 售完') + '</button>';
      }).join('');
      return kind === 'm'
        ? '<div class="m-opt"><div class="m-opt__cap">' + esc(axisLabel(ax.key)) + '</div><div class="m-sizes">' + chips + '</div></div>'
        : '<div class="pdp__group"><div class="field-cap">' + esc(axisLabel(ax.key)) + '</div><div class="size-row">' + chips + '</div></div>';
    }).join('');
  }

  function anySellable(p) {
    return ((p && p.skus) || []).some(function (s) { return Commerce.isSkuSellable(s); });
  }

  // Lowest price among the buyable SKUs (all SKUs when none is); null when the product has no SKU.
  function cardPrice(p) {
    return p && p.skus && p.skus.length ? Commerce.variants.priceRange(p).min : null;
  }

  function priceOf(p) {
    if (!CONFIG.showPrices) return '—';
    var amt = cardPrice(p);
    if (amt == null) return '—';
    return money(amt) + (Commerce.variants.priceRange(p).varies ? ' 起' : '');
  }

  /* ---------- Derived values ---------- */

  function cartCount() { return Commerce.cart.count(); }

  function visibleList() {
    var list;
    if (!state.cat) list = state.catalog.products.slice();
    else list = productsInCat(state.cat);

    if (state.sort === '價格低→高') list = list.slice().sort(function (a, b) { return (cardPrice(a) || 0) - (cardPrice(b) || 0); });
    if (state.sort === '價格高→低') list = list.slice().sort(function (a, b) { return (cardPrice(b) || 0) - (cardPrice(a) || 0); });
    return list;
  }

  // Cart lines are self-contained snapshots owned by the commerce layer
  // (Commerce.cart): rendering the cart never depends on the catalogue.
  // Lines saved before v0.6.0 have no `options`: their `size` string is a size value.
  function lineOptions(l) {
    var t = optionsText(l.options);
    return t || (l.size ? valueLabel('size', l.size) : '');
  }

  function cartLines() {
    return Commerce.cart.lines().map(function (l) {
      return {
        key: l.key,
        name: l.name,
        img: l.img,
        qty: l.qty,
        meta: (lineOptions(l) ? lineOptions(l) + ' · ' : '') + money(l.unitPrice),
        lineText: money(l.unitPrice * l.qty)
      };
    });
  }

  function subtotal() { return Commerce.cart.subtotal(); }

  function shipObj() {
    if (state.ship == null) return null;
    return find(state.catalog.shippingMethods, function (s) { return s.id === state.ship; });
  }

  function shipFee() {
    if (Commerce.cart.isEmpty()) return 0;
    var s = shipObj();
    return s ? s.flat_rate : 0;
  }

  /* ---------- Routing ---------- */

  // Entering checkout always starts a new attempt: step 1, no leftover
  // submit/done/error state, and a fresh idempotency key. Contact fields
  // are NOT touched here — see applyHash().
  function resetCheckout() {
    state.step = 0;
    state.done = false;
    state.errors = {};
    state.submit = { status: 'idle', key: Commerce.checkout.newKey(), error: '', order: null, paymentIssue: '' };
  }

  function applyHash() {
    var raw = location.hash.replace(/^#\/?/, '');
    var qmark = raw.indexOf('?'), query = qmark >= 0 ? raw.slice(qmark + 1) : '';
    if (qmark >= 0) raw = raw.slice(0, qmark);
    var parts = raw.split('/').filter(Boolean).map(function (s) {
      try { return decodeURIComponent(s); } catch (e) { return s; }
    });
    var seg = parts[0] || 'home';
    var prevRoute = state.route, prevSlug = state.pslug;

    if (seg === 'shop') {
      state.route = 'shop';
      state.cat = parts[1] || '';
    } else if (seg === 'product') {
      state.route = 'product';
      state.pslug = parts[1] || '';
    } else if (['checkout', 'story', 'store', 'cart', 'favourites', 'order-status'].indexOf(seg) >= 0) {
      state.route = seg;
    } else if (seg === 'search') {
      state.route = 'search';
      parseSearch(query);
    } else if (seg === 'login' || seg === 'register') {
      state.route = seg;
    } else if (seg === 'forgot-password') {
      state.route = 'forgot';
    } else if (seg === 'reset-password') {
      state.route = 'reset';
      // The reset token arrives in the fragment. Take it into memory and remove it from the address bar and history entry at once.
      if (parts[1]) {
        state.reset.token = parts[1]; state.reset.password = ''; state.reset.password2 = ''; state.reset.error = '';
        try { history.replaceState(null, '', location.pathname + location.search + '#/reset-password'); } catch (e) { /* the token stays only in memory */ }
      }
    } else if (seg === 'account') {
      var sub = parts[1];
      state.route = sub === 'orders' ? (parts[2] ? 'account-order' : 'account-orders') : (sub === 'points' ? 'account-points' : 'account');
      state.orderId = sub === 'orders' && parts[2] ? parts[2] : '';
    } else {
      state.route = 'home';
    }

    // Opening a product resets its configurator, as in the prototype.
    if (state.route === 'product' && (prevRoute !== 'product' || prevSlug !== state.pslug)) {
      state.qty = 1;
      state.sel = null;
      state.msg = '';
      state.pinfo = null;
      state.pImg = 0;
    }
    // Entering checkout (button or direct URL — same code path either way)
    // always resets the flow. See resetCheckout().
    if (state.route === 'checkout' && prevRoute !== 'checkout') { resetCheckout(); if (state.acct.signedIn) state.form.email = state.acct.email; }
    if (state.route !== 'checkout') {
      state.done = false;
      state.errors = {};
      // key: '' is how an in-flight response recognises it's been abandoned.
      state.submit = { status: 'idle', key: '', error: '', order: null, paymentIssue: '' };
    }
    if (state.route === 'order-status' && prevRoute !== 'order-status') loadOrderStatus();

    // Typed secrets never outlive their screen.
    if (prevRoute !== state.route) {
      state.auth.password = ''; state.auth.password2 = ''; state.auth.errors = {}; state.auth.error = '';
      if (prevRoute === 'reset') { state.reset.token = ''; state.reset.password = ''; state.reset.password2 = ''; state.reset.error = ''; }
      if (prevRoute === 'login') state.auth.notice = '';
      if (prevRoute === 'forgot') { state.reset.sent = false; state.reset.error = ''; }
    }
    acctRouteEffects();

    // Search: a pending debounce belongs to the page we are leaving or to the address we just read; the hash is the truth.
    if (searchTimer) { clearTimeout(searchTimer); searchTimer = 0; }
    if (state.route === 'search') {
      if (prevRoute !== 'search') { state.search.filtersOpen = false; state.search.focus = !state.search.q; }
      runSearch();
    } else if (prevRoute === 'search') {
      searchRun++;   // answers still on their way are dropped
    }

    state.cartOpen = false;
    if (prevRoute !== state.route || prevSlug !== state.pslug) window.scrollTo(0, 0);
  }

  function go(hash) {
    if (location.hash === hash) { applyHash(); render(); }
    else location.hash = hash;
  }

  /* ============================================================
     Customer account (v0.6.0). Everything about the session and the account data comes from ShopCommerce.member; this file only draws
     it. No token, storage key or request is visible here: status() is {signedIn, email}. Passwords exist only in state.auth / state.reset
     while the customer types and are emptied the moment a form is sent; they never enter a URL, a hash or any storage.
     Every string from the platform (email, order and product text, reasons) reaches the page through esc().
     ============================================================ */

  var EMAIL_RE = /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i;
  var seq = { acct: 0, list: 0, order: 0, points: 0 };   // a response older than the latest request is dropped

  var KIND_LABELS = ['訂單回饋', '訂單退回扣點', '人工調整'];
  var SHIP_LABELS = ['', '已出貨', '已送達', '已退回'];
  var SKIP_LABELS = { gone: '已下架', sold_out: '已售完', stock_limit: '庫存不足' };

  function isAcctRoute() { return state.route.indexOf('account-') === 0; }
  function dateOf(s) { return typeof s === 'string' ? s.slice(0, 10) : ''; }

  function memberErr(r) {
    if (r.reason === 'auth') return '登入已逾時，請重新登入';
    if (r.reason === 'offline') return '網路連線失敗，請稍後再試';
    return r.error || '讀取失敗，請稍後再試';
  }

  function resetAcctData() {
    seq.acct++; seq.list++; seq.order++; seq.points++;
    state.acct.profile = { status: 'idle', data: null, error: '' };
    state.acct.recent = { status: 'idle', orders: [], error: '' };
    state.acct.list = { status: 'idle', orders: [], page: 1, pageSize: 10, total: 0, error: '' };
    state.acct.order = { status: 'idle', id: '', order: null, ships: [], error: '', notice: '', busy: false };
    state.acct.points = { status: 'idle', tx: [], page: 1, pageSize: 10, total: 0, error: '' };
  }

  function loadProfile() {
    var n = ++seq.acct;
    state.acct.profile = { status: 'loading', data: null, error: '' };
    Commerce.member.loadProfile().then(function (r) {
      if (n !== seq.acct) return;
      state.acct.profile = r.ok ? { status: 'ready', data: r.profile, error: '' } : { status: 'error', data: null, error: memberErr(r) };
      render();
    });
    return n;
  }

  function loadAcctHome() {
    var n = loadProfile();
    state.acct.recent = { status: 'loading', orders: [], error: '' };
    Commerce.member.listOrders({ page: 1, pageSize: 3 }).then(function (r) {
      if (n !== seq.acct) return;
      state.acct.recent = r.ok ? { status: 'ready', orders: r.orders, error: '' } : { status: 'error', orders: [], error: memberErr(r) };
      render();
    });
  }

  function loadOrdersList(page) {
    var n = ++seq.list;
    state.acct.list.status = 'loading'; state.acct.list.error = '';
    Commerce.member.listOrders({ page: page, pageSize: state.acct.list.pageSize }).then(function (r) {
      if (n !== seq.list) return;
      state.acct.list = r.ok
        ? { status: 'ready', orders: r.orders, page: r.page, pageSize: r.pageSize, total: r.total, error: '' }
        : { status: 'error', orders: [], page: page, pageSize: state.acct.list.pageSize, total: 0, error: memberErr(r) };
      render();
    });
  }

  function loadOrderDetail(id) {
    var n = ++seq.order;
    state.acct.order = { status: 'loading', id: id, order: null, ships: [], error: '', notice: '', busy: false };
    Promise.all([Commerce.member.loadOrder(id), Commerce.member.loadOrderShipments(id)]).then(function (res) {
      if (n !== seq.order) return;
      var o = res[0], s = res[1];
      if (!o.ok) {
        state.acct.order = { status: 'error', id: id, order: null, ships: [], error: o.reason === 'not_found' ? '找不到這筆訂單' : memberErr(o), notice: '', busy: false };
      } else {
        // shipments are secondary: if only they fail, the order still shows
        state.acct.order = { status: 'ready', id: id, order: o.order, ships: s.ok ? s.shipments : [], error: '', notice: '', busy: false };
      }
      render();
    });
  }

  function loadPoints(page) {
    var n = ++seq.points;
    state.acct.points.status = 'loading'; state.acct.points.error = '';
    loadProfile();
    Commerce.member.loadPointHistory({ page: page, pageSize: state.acct.points.pageSize }).then(function (r) {
      if (n !== seq.points) return;
      state.acct.points = r.ok
        ? { status: 'ready', tx: r.transactions, page: r.page, pageSize: r.pageSize, total: r.total, error: '' }
        : { status: 'error', tx: [], page: page, pageSize: state.acct.points.pageSize, total: 0, error: memberErr(r) };
      render();
    });
  }

  // Route side effects of the account screens: guard (not signed in -> #/login, back after signing in) and data loading.
  function acctRouteEffects() {
    if (!state.acct.ready) return;   // runs again when member.ready() settles
    var r = state.route;
    if (!state.acct.signedIn) {
      if (isAcctRoute()) {
        state.returnTo = state.leaving ? '' : location.hash;
        location.replace(state.leaving ? '#/' : '#/login');
      }
      return;
    }
    if (r === 'login' || r === 'register' || r === 'forgot') { location.replace('#/account'); return; }
    state.form.email = state.acct.email;
    if (r === 'account') loadAcctHome();
    else if (r === 'account-orders') loadOrdersList(1);
    else if (r === 'account-order') loadOrderDetail(state.orderId);
    else if (r === 'account-points') loadPoints(1);
    else if (r === 'checkout' && state.acct.profile.status !== 'ready') loadProfile();
  }

  function onMemberChange(s) {
    var was = state.acct.signedIn, prevEmail = state.acct.email;
    state.acct.signedIn = s.signedIn;
    state.acct.email = s.email;
    if (s.signedIn) state.form.email = s.email;
    if (!s.signedIn) {
      resetAcctData();
      // nothing of the previous customer stays prefilled for the next person at this device
      if (was) { state.form.email = ''; state.auth.email = ''; state.reset.email = ''; }
    }
    // another customer signed in from another tab: drop the previous one's cached data and reload the screen
    var switched = was && s.signedIn && s.email && prevEmail !== s.email;   // incl. an unknown email becoming known: reload, never keep cached data under a possibly different customer
    if (switched) resetAcctData();
    if (was !== s.signedIn || switched) acctRouteEffects();
    render();
  }

  function safeReturn(h) { return /^#\/(account|checkout)(\/|$)/.test(h || '') ? h : '#/account'; }

  var AUTH_ERRORS = {
    bad_credentials: '帳號或密碼不正確。如果你曾以訪客下單、還沒有設定密碼，請先「註冊」。',
    rate_limited: '嘗試次數過多，請稍後再試',
    offline: '網路連線失敗，請稍後再試',
    disabled: '商店目前無法使用，請稍後再試',
    failed: '無法完成註冊。請確認 email 與密碼；如果你已經註冊過，請改用「登入」。'
  };

  function finishAuth(r) {
    state.auth.status = 'idle';
    if (r.ok) {
      state.auth.errors = {}; state.auth.error = ''; state.auth.password = ''; state.auth.password2 = '';
      var to = safeReturn(state.returnTo);
      state.returnTo = '';
      go(to);
      return;
    }
    var er = {};
    (r.details || []).forEach(function (d) {
      if (d.pointer === '/email') er.email = '請輸入正確的 email';
      else if (d.pointer === '/password') er.password = '密碼至少 8 個字元';
    });
    state.auth.errors = er;
    state.auth.error = Object.keys(er).length ? '' : (AUTH_ERRORS[r.reason] || AUTH_ERRORS.failed);
    render();
  }

  // 再買一次: what could and could not be added, in words (the core only returns reasons)
  function rebuyNotice(r) {
    var parts = [];
    parts.push(r.added ? '已把 ' + r.added + ' 項商品加入購物袋（價格與庫存以現在為準）。' : '沒有商品可以加入購物袋。');
    (r.skipped || []).forEach(function (s) {
      parts.push((s.title || '') + (s.label ? '（' + s.label + '）' : '') + '：' + (SKIP_LABELS[s.reason] || '無法加入'));
    });
    (r.priceChanged || []).forEach(function (c) {
      parts.push((c.title || '') + ' 價格已由 ' + money(c.from) + ' 調整為 ' + money(c.to));
    });
    return parts;
  }

  function pageCount(total, size) { return Math.max(1, Math.ceil((total || 0) / (size || 10))); }

  // Estimated tier discount at checkout: the platform's own integer formula (floor(subtotal x percent / 100)); the order decides.
  function discountEstimate(sub) {
    var p = state.acct.signedIn && state.acct.profile.status === 'ready' ? state.acct.profile.data : null;
    if (!p || !p.level || !(p.level.discountPercent > 0)) return null;
    return { name: p.level.name, percent: p.level.discountPercent, amount: Math.floor(sub * p.level.discountPercent / 100) };
  }

  /* ---------- Cart mutations ---------- */

  // Persistence, merge keys and stock limits are the commerce layer's job.
  // Returns true when the line was added.
  function addToCart(p, qty, sku, msg) {
    var r = Commerce.cart.add(p, sku, '', qty, msg, thumbOf(p));
    if (!r.ok) {
      flash(r.reason === 'sold_out' ? '這個選項已售完'
        : r.reason === 'stock_limit' ? '已達庫存上限' : '這個選項目前無法購買');
      return false;
    }
    flash('已加入購物袋 · ' + p.title);
    return true;
  }

  /* ============================================================
     Shared partials
     ============================================================ */

  function accordion(items, openIndex, action, extraClass) {
    return '<div class="' + cls('acc', extraClass) + '">' + items.map(function (f, i) {
      var open = openIndex === i;
      return '<div class="acc__item">' +
        '<a class="acc__q" href="#" data-act="' + action + '" data-a="' + i + '" ' +
           'aria-expanded="' + (open ? 'true' : 'false') + '">' +
          esc(f.q) + '<span>' + (open ? '−' : '＋') + '</span>' +
        '</a>' +
        (open ? '<p class="acc__a">' + esc(f.a) + '</p>' : '') +
      '</div>';
    }).join('') + '</div>';
  }

  function productCard(p, opts) {
    opts = opts || {};
    var href = '#/product/' + encodeURIComponent(p.slug);
    return '<div' + (opts.style ? ' style="' + opts.style + '"' : '') + '>' +
      '<div style="position:relative">' +
        '<a class="card__media" href="' + href + '" style="' + imgCss(thumbOf(p)) + '" ' +
           'aria-label="' + esc(p.title) + '"></a>' +
        (opts.fav
          ? '<button class="' + cls('fav-btn', state.fav.indexOf(p.id) >= 0 && 'is-on') + '" ' +
              'data-act="fav" data-a="' + p.id + '" ' +
              'aria-pressed="' + (state.fav.indexOf(p.id) >= 0) + '" ' +
              'aria-label="收藏 ' + esc(p.title) + '">♡</button>'
          : '') +
      '</div>' +
      '<div class="' + cls('card__foot', opts.fav && 'card__foot--shop') + '">' +
        '<div>' +
          '<div class="card__name">' + esc(p.title) + '</div>' +
          '<div class="card__price">' + esc(priceOf(p)) + '</div>' +
        '</div>' +
        (anySellable(p)
          ? '<button class="btn-add" data-act="quickAdd" data-a="' + esc(p.slug) + '">加入</button>'
          : '<button class="btn-add" disabled>售完</button>') +
      '</div>' +
    '</div>';
  }

  /* ============================================================
     Desktop views
     ============================================================ */

  function header() {
    var count = cartCount();
    var navHtml = navItems().map(function (n) {
      var active = (n.cat && state.route === 'shop' && state.cat === n.cat) ||
                   (n.route && state.route === n.route);
      var href = n.cat ? shopHref(n.cat) : '#/' + n.route;
      return '<a class="' + cls(active && 'is-active') + '" href="' + href + '">' + esc(n.label) + '</a>';
    }).join('');

    return '<header class="site-header">' +
      '<div class="header-inner">' +
        '<a class="brand" href="#/">' + esc(CONTENT.brand.name) + '</a>' +
        '<nav class="nav">' + navHtml + '</nav>' +
        '<div class="header-meta">' +
          '<a class="' + cls(state.route.indexOf('account') === 0 && 'is-active') + '" href="#/account">' + (state.acct.signedIn ? '我的' : '登入') + '</a>' +
          '<a class="' + cls(state.route === 'search' && 'is-active') + '" href="#/search">SEARCH</a>' +
          '<a href="#/favourites">FAV (' + state.fav.length + ')</a>' +
          '<a class="is-cart" href="#" data-act="openCart">CART (' + count + ')</a>' +
        '</div>' +
      '</div>' +
    '</header>';
  }

  function homeView() {
    var offsets = [0, 56, 22];
    var catalogReady = state.catalog.status === 'ready';
    var hero = heroPicks();
    var cats = shopCategories();

    return '<div class="wrap">' +
      '<section class="hero">' +
        '<a class="hero__img" href="' + productHref(hero[0]) + '" style="' + imgCss(largeOf(hero[0])) + '"' +
          (hero[0] ? ' aria-label="' + esc(hero[0].title) + '"' : ' aria-label="商品列表"') + '></a>' +
        '<div class="hero__copy">' +
          '<div class="eyebrow">' + esc(CONTENT.hero.eyebrow) + '</div>' +
          '<h1>' + lines(CONTENT.hero.title) + '</h1>' +
          '<p class="lede">' + esc(CONTENT.hero.lede) + '</p>' +
          '<a class="rule-link" href="#/shop">SHOP NOW</a>' +
        '</div>' +
        '<a class="hero__img hero__img--b" href="' + productHref(hero[1]) + '" style="' + imgCss(largeOf(hero[1])) + '"' +
          (hero[1] ? ' aria-label="' + esc(hero[1].title) + '"' : ' aria-label="商品列表"') + '></a>' +
      '</section>' +

      (cats.length
        ? '<nav class="cat-rails">' + cats.map(function (c, i) {
            return '<a class="cat-rail" href="' + shopHref(c.slug) + '"><span class="cat-rail__name">' + esc(c.name) +
              '</span><span class="cat-rail__no">' + ('0' + (i + 1)).slice(-2) + '</span></a>';
          }).join('') + '</nav>'
        : '') +

      '<section class="featured">' +
        '<div class="section-head">' +
          '<h2>' + esc(CONTENT.featuredTitle) + '</h2>' +
          '<a class="section-head__more" href="#/shop">ALL' + (catalogReady ? ' ' + state.catalog.products.length : '') + ' →</a>' +
        '</div>' +
        (catalogReady
          ? '<div class="grid-3">' +
              featuredProducts().map(function (p, i) {
                return productCard(p, { style: 'margin-top:' + (offsets[i] || 0) + 'px' });
              }).join('') +
            '</div>'
          : catalogStatusBlock()) +
      '</section>' +
    '</div>' +

    '<section class="story-teaser">' +
      '<div class="story-teaser__img" style="' + imgCss(CONTENT.storyImage) + '"></div>' +
      '<div>' +
        '<div class="eyebrow eyebrow--tight">' + esc(CONTENT.storyTeaser.eyebrow) + '</div>' +
        '<h3>' + lines(CONTENT.storyTeaser.title) + '</h3>' +
        '<p class="lede">' + esc(CONTENT.storyTeaser.lede) + '</p>' +
        '<a class="rule-link" href="#/story">READ MORE</a>' +
      '</div>' +
    '</section>' +

    '<section class="ig">' +
      '<div class="ig__head"><h3>' + esc(CONTENT.instagram.handle) + '</h3><span>FOLLOW</span></div>' +
      '<div class="ig__grid">' +
        gridPicks().map(function (p) {
          return '<div class="ig__tile" style="' + imgCss(thumbOf(p)) + '"></div>';
        }).join('') +
      '</div>' +
    '</section>' +

    '<section class="info-band"><div class="info-band__inner">' +
      '<div>' +
        '<div class="eyebrow eyebrow--tight eyebrow--clay">STORE</div>' +
        '<h4>' + esc(CONTENT.store.name) + '</h4>' +
        '<p class="lede">' + esc(CONTENT.store.address) + '<br>' + esc(CONTENT.store.hours) + '</p>' +
        '<a class="info-band__link" href="#/store">門市與配送</a>' +
      '</div>' +
      '<div>' +
        '<div class="eyebrow eyebrow--tight eyebrow--clay">FAQ</div>' +
        accordion(CONTENT.faq, state.faq, 'toggleFaq') +
      '</div>' +
    '</div></section>' +

    '<section class="newsletter">' +
      '<div>' +
        '<div class="eyebrow eyebrow--tight">NEWSLETTER</div>' +
        '<h4>' + esc(CONTENT.newsletter.title) + '</h4>' +
      '</div>' +
      '<div class="newsletter__form">' +
        '<div class="newsletter__row">' +
          '<input class="newsletter__input" data-k="email" data-act="input:email" ' +
            'value="' + esc(state.email) + '" placeholder="your@email.com" ' +
            'inputmode="email" aria-label="電子郵件">' +
          '<button class="btn-pill" data-act="subscribe">訂閱</button>' +
        '</div>' +
        '<div class="' + cls('newsletter__msg', state.emailOk && 'is-ok') + '" role="status">' +
          esc(state.emailMsg) +
        '</div>' +
      '</div>' +
    '</section>';
  }

  function shopView() {
    var ready = state.catalog.status === 'ready';
    var list = ready ? visibleList() : [];

    return '<div class="shop">' +
      '<div class="eyebrow eyebrow--muted">SHOP / ' + esc(catTitle()) + '</div>' +
      '<div class="shop__head">' +
        '<h1>' + esc(catTitle()) + '</h1>' +
        (ready ? '<div class="shop__count">' + list.length + ' 件商品</div>' : '') +
      '</div>' +
      '<div class="filter-row">' +
        '<div class="chips">' +
          chipCats().map(function (c) {
            return '<a class="' + cls('chip', state.cat === c.slug && 'is-on') + '" href="' + shopHref(c.slug) + '" ' +
              'data-act="pickCat">' + esc(c.name) + '</a>';
          }).join('') +
        '</div>' +
        '<div class="sorts">' +
          SORTS.map(function (s) {
            return '<a class="' + cls(state.sort === s && 'is-on') + '" href="#" ' +
              'data-act="setSort" data-a="' + esc(s) + '">' + esc(s) + '</a>';
          }).join('') +
        '</div>' +
      '</div>' +
      (ready
        ? '<div class="grid-3 grid-3--shop">' +
            list.map(function (p) { return productCard(p, { fav: true }); }).join('') +
          '</div>' +
          (list.length === 0 ? '<div class="empty-state">這個分類目前沒有商品。</div>' : '')
        : catalogStatusBlock()) +
    '</div>';
  }

  function productView() {
    if (state.catalog.status !== 'ready') {
      return '<div class="pdp">' + catalogStatusBlock() + '</div>';
    }
    var p = productBySlug(state.pslug);
    if (!p) {
      return '<div class="pdp"><div class="empty-state">找不到這項商品，可能已下架。<br>' +
        '<a class="rule-link" style="margin-top:16px" href="#/shop">回到商品列表</a></div></div>';
    }

    var imgs = productImages(p);
    var thumbs = imgs.length ? imgs : [null];
    var mainImg = imgUrl(thumbs[state.pImg] || thumbs[0], 'large');
    var sku = currentSku(p);
    var u = sku ? sku.price_amount : null;
    var canBuy = !!sku && Commerce.isSkuSellable(sku);
    var related = state.catalog.products.filter(function (x) { return x.id !== p.id; }).slice(0, 3);

    return '<div class="pdp">' +
      '<div class="crumbs"><a href="#/shop">SHOP</a> / ' + esc(primaryCatName(p) || '商品') + ' / ' + esc(p.title) + '</div>' +
      '<div class="pdp__cols">' +
        '<div>' +
          '<div class="pdp__main" style="' + imgCss(mainImg) + '"></div>' +
          '<div class="pdp__thumbs">' +
            thumbs.map(function (im, i) {
              var img = imgUrl(im, 'thumb');
              return '<a class="' + cls('pdp__thumb', i === state.pImg && 'is-on') + '" href="#" ' +
                'data-act="setPImg" data-a="' + i + '" style="' + imgCss(img) + '" ' +
                'aria-label="檢視圖片 ' + (i + 1) + '"></a>';
            }).join('') +
          '</div>' +
        '</div>' +
        '<div class="pdp__side">' +
          (p.subtitle ? '<div class="eyebrow eyebrow--tight">' + esc(p.subtitle) + '</div>' : '') +
          '<h1>' + esc(p.title) + '</h1>' +
          '<div class="pdp__price">' + esc(CONFIG.showPrices && u != null ? money(u) : '—') + '</div>' +
          '<p class="lede">' + esc(p.description) + '</p>' +

          optionGroups(p, 'd') +

          '<div class="pdp__group--tight" style="margin-top:28px">' +
            '<div class="field-cap">NOTE</div>' +
            '<textarea class="card-msg" data-k="msg" data-act="input:msg" ' +
              'placeholder="' + esc(CONTENT.noteLabel) + '（選填）" aria-label="' + esc(CONTENT.noteLabel) + '">' + esc(state.msg) + '</textarea>' +
          '</div>' +

          '<div class="buy-row">' +
            '<div class="stepper">' +
              '<button data-act="decQty" aria-label="減少數量">−</button>' +
              '<span class="stepper__n">' + state.qty + '</span>' +
              '<button data-act="incQty" aria-label="增加數量">＋</button>' +
            '</div>' +
            '<button class="btn-primary" data-act="addCurrent"' + (canBuy ? '' : ' disabled') + '>' +
              (canBuy ? '加入購物袋 · ' + esc(CONFIG.showPrices && u != null ? money(u * state.qty) : '—') : '已售完') + '</button>' +
          '</div>' +

          accordion(CONTENT.pinfo, state.pinfo, 'togglePInfo', 'pdp__acc') +
        '</div>' +
      '</div>' +

      (related.length
        ? '<section class="related">' +
            '<h3>你可能也喜歡</h3>' +
            '<div class="grid-3">' +
              related.map(function (r) {
                return '<div>' +
                  '<a class="card__media" href="#/product/' + encodeURIComponent(r.slug) + '" style="' + imgCss(thumbOf(r)) + '" ' +
                     'aria-label="' + esc(r.title) + '"></a>' +
                  '<div class="related__name">' + esc(r.title) + '</div>' +
                  '<div class="card__price">' + esc(priceOf(r)) + '</div>' +
                '</div>';
              }).join('') +
            '</div>' +
          '</section>'
        : '') +
    '</div>';
  }

  function submitLocked() { return state.submit.status === 'pending' || state.submit.status === 'redirecting'; }

  function field(label, key, opts) {
    opts = opts || {};
    if (key === 'email' && state.acct.signedIn && state.acct.email) opts.readonly = true;   // the account email is used for the order (the core enforces it)
    var err = state.errors[key];
    var disabled = submitLocked();
    return '<div>' +
      '<div class="field-label">' + esc(label) + '</div>' +
      '<input class="' + cls('field-input', opts.mono && 'field-input--mono', opts.date && 'field-input--date') + '" ' +
        (opts.date ? 'type="date" ' : '') +
        'data-k="' + key + '" data-act="input:form:' + key + '" ' +
        'value="' + esc(state.form[key]) + '" ' +
        (opts.placeholder ? 'placeholder="' + esc(opts.placeholder) + '" ' : '') +
        (opts.inputmode ? 'inputmode="' + opts.inputmode + '" ' : '') +
        'aria-label="' + esc(label) + '" ' +
        (opts.readonly ? 'readonly ' : '') +
        (disabled ? 'disabled ' : '') +
        (err ? 'aria-invalid="true"' : '') + '>' +
      (err ? '<div class="field-error">' + esc(err) + '</div>' : '') +
    '</div>';
  }

  function orderSummary() {
    var lines = cartLines();
    var sub = subtotal();
    var fee = shipFee();
    var disc = discountEstimate(sub);
    return '<aside class="summary">' +
      '<div class="field-cap">ORDER</div>' +
      '<div class="summary__lines">' +
        lines.map(function (l) {
          return '<div class="summary__line">' +
            '<div class="summary__thumb" style="' + imgCss(l.img) + '"></div>' +
            '<div style="flex:1">' +
              '<div class="summary__name">' + esc(l.name) + '</div>' +
              '<div class="summary__meta">' + esc(l.meta) + '</div>' +
            '</div>' +
            '<div class="summary__amt">' + esc(l.lineText) + '</div>' +
          '</div>';
        }).join('') +
      '</div>' +
      '<div class="summary__totals">' +
        '<div class="summary__row"><span>小計</span><span class="mono">' + esc(money(sub)) + '</span></div>' +
        '<div class="summary__row"><span>運費</span><span class="mono">' + esc(fee ? money(fee) : '免運') + '</span></div>' +
        (disc ? '<div class="summary__row"><span>會員折扣預估（' + esc(disc.name) + ' ' + esc(disc.percent) + '%）</span><span class="mono">−' + esc(money(disc.amount)) + '</span></div>' : '') +
        '<div class="summary__row summary__row--total"><span>合計' + (disc ? '（預估）' : '') + '</span><span class="mono">' + esc(money(sub - (disc ? disc.amount : 0) + fee)) + '</span></div>' +
        '<div class="summary__row" style="opacity:.6;font-size:11px">送出後將由系統計算實際金額</div>' +
      '</div>' +
    '</aside>';
  }

  function checkoutView() {
    if (state.submit.status === 'redirecting') {
      return '<div class="checkout"><div class="confirm">' +
        '<div class="eyebrow">ORDER CONFIRMED</div>' +
        '<h1>訂單已送出</h1>' +
        '<p class="lede" role="status" aria-live="polite">正在前往付款頁…</p>' +
      '</div></div>';
    }

    if (state.done) {
      var o = state.submit.order;
      var issue = state.submit.paymentIssue;
      var issueMsg = issue === 'no-token'
        ? '系統暫時無法建立付款連結。請以你填寫的 email 註冊會員即可查詢訂單，或與我們聯繫完成付款。'
        : issue === 'init-failed'
          ? '導向付款時發生問題。請與我們聯繫完成付款，或稍後至「訂單查詢」重新確認狀態。'
          : '我們會以 email 與你確認到貨時段。';
      return '<div class="checkout"><div class="confirm">' +
        '<div class="eyebrow">ORDER CONFIRMED</div>' +
        '<h1>謝謝你，我們已收到訂單</h1>' +
        '<p class="lede">訂單編號 ' + esc(o ? o.id : '') + '。' + esc(issueMsg) + '</p>' +
        '<a class="rule-link" href="#/">BACK TO HOME</a>' +
      '</div></div>';
    }

    var stepNames = ['收件資訊', '配送方式', '付款'];
    var locked = submitLocked();
    var hasCart = !Commerce.cart.isEmpty();
    var body = '';

    if (state.step === 0) {
      body = '<div><h2>收件資訊</h2>' +
        (state.acct.signedIn && state.acct.email
          ? '<p class="lede auth-hint">已登入為 ' + esc(state.acct.email) + '，這筆訂單會記在你的帳號下。</p>'
          : '<p class="lede auth-hint">已有帳號？<a href="#/login" data-act="loginFromCheckout">登入</a></p>') +
        '<div class="fields">' +
        field('Email', 'email', { placeholder: 'you@example.com', inputmode: 'email' }) +
        field('收件人', 'name') +
        field('手機', 'phone', { placeholder: '09xxxxxxxx', inputmode: 'tel' }) +
        field('配送地址', 'addr') +
      '</div></div>';
    } else if (state.step === 1) {
      var methods = state.catalog.shippingMethods;
      body = '<div><h2>配送方式</h2>' +
        (state.catalog.status !== 'ready'
          ? catalogStatusBlock()
          : (methods.length
            ? '<div class="ships">' +
                methods.map(function (s) {
                  return '<a class="' + cls('ship', state.ship === s.id && 'is-on') + '" href="#" ' +
                    'data-act="setShip" data-a="' + s.id + '">' +
                    '<div><div class="ship__label">' + esc(s.name) + '</div>' +
                    '<div class="ship__note">' + esc(s.carrier) + '</div></div>' +
                    '<div class="ship__fee">' + esc(s.flat_rate ? money(s.flat_rate) : '免運') + '</div>' +
                  '</a>';
                }).join('') +
              '</div>'
            : '<p class="lede" style="font-size:13px">目前沒有設定配送方式，將以免運處理。</p>')) +
        '<div style="margin-top:26px">' + field('希望到貨日', 'date', { date: true }) + '</div>' +
      '</div>';
    } else {
      body = '<div><h2>確認送出</h2>' +
        '<p class="lede" style="margin-top:6px;font-size:13px;line-height:1.9">送出後會建立訂單並導向付款頁完成付款；完成付款後我們會以 email 與您確認到貨時段。</p>' +
      '</div>';
    }

    // role=status / aria-live announces both "still working" and the
    // failure reason — the full-rerender architecture has no other way to
    // let a screen reader notice the change (see design.md Risks).
    var statusMsg = state.submit.status === 'pending' ? '送出中，請稍候…' : state.submit.error;
    var statusHtml = statusMsg
      ? '<div class="submit-status' + (state.submit.status === 'pending' ? ' is-pending' : ' is-error') + '" role="status" aria-live="polite">' +
          esc(statusMsg) +
        '</div>'
      : '';

    var showSubmitBtn = state.step !== 2 || hasCart;
    var submitLabel = state.step !== 2
      ? '下一步'
      : (state.submit.status === 'pending' ? '送出中…' : (state.submit.status === 'error' ? '重新送出' : '送出訂單'));

    return '<div class="checkout">' +
      '<div class="steps">' +
        stepNames.map(function (l, i) {
          return '<div class="' + cls('step', i === state.step && 'is-on') + '">' +
            '<span class="step__n">0' + (i + 1) + '</span>' + esc(l) + '</div>';
        }).join('') +
      '</div>' +
      '<div class="checkout__cols">' +
        '<div>' + body + statusHtml +
          '<div class="checkout__nav">' +
            (showSubmitBtn
              ? '<button class="btn-primary" data-act="nextStep"' + (locked ? ' disabled' : '') + '>' + esc(submitLabel) + '</button>'
              : '<span class="lede" style="font-size:13px">購物袋是空的</span>') +
            '<a class="' + cls('checkout__back', locked && 'is-disabled') + '" href="#" data-act="prevStep"' +
              (locked ? ' aria-disabled="true"' : '') + '>' +
              (state.step === 0 ? '回到購物' : '上一步') + '</a>' +
          '</div>' +
        '</div>' +
        orderSummary() +
      '</div>' +
    '</div>';
  }

  function storyView() {
    return '<article class="story-page">' +
      '<div class="eyebrow">' + esc(CONTENT.story.eyebrow) + '</div>' +
      '<h1>' + lines(CONTENT.story.title) + '</h1>' +
      '<div class="story-page__img" style="' + imgCss(CONTENT.storyImage) + '"></div>' +
      CONTENT.story.paragraphs.map(function (t) { return '<p>' + esc(t) + '</p>'; }).join('') +
      '<a class="rule-link" href="#/shop">VIEW COLLECTION</a>' +
    '</article>';
  }

  function storeView() {
    return '<div class="store-page">' +
      '<div class="eyebrow">STORE &amp; DELIVERY</div>' +
      '<h1>門市與配送</h1>' +
      '<div class="store-page__cols">' +
        '<div>' +
          '<div class="map-ph">MAP PLACEHOLDER</div>' +
          '<h4>' + esc(CONTENT.store.name) + '</h4>' +
          '<p class="lede">' + esc(CONTENT.store.address) + '<br>' + esc(CONTENT.store.hours) + '<br>' + esc(CONTENT.store.tel) + '</p>' +
        '</div>' +
        '<div>' + accordion(CONTENT.faq, state.faq, 'toggleFaq') + '</div>' +
      '</div>' +
    '</div>';
  }

  function favouritesView() {
    if (state.catalog.status !== 'ready') {
      return '<div class="simple-page">' +
        '<div class="eyebrow eyebrow--muted">FAVOURITES</div>' +
        '<h1>收藏</h1>' +
        catalogStatusBlock() +
      '</div>';
    }
    var list = state.catalog.products.filter(function (p) { return state.fav.indexOf(p.id) >= 0; });
    return '<div class="simple-page">' +
      '<div class="eyebrow eyebrow--muted">FAVOURITES</div>' +
      '<h1>收藏</h1>' +
      (list.length
        ? '<div class="grid-3 grid-3--shop">' +
            list.map(function (p) { return productCard(p, { fav: true }); }).join('') +
          '</div>'
        : '<div class="empty-state">還沒有收藏的商品。<br>' +
          '<a class="rule-link" style="margin-top:16px" href="#/shop">去看看商品</a></div>') +
    '</div>';
  }

  var PAY_LABELS = ['未付款', '已付款', '已退款', '部分退款'];
  var FULFILL_LABELS = ['未出貨', '已出貨', '已送達', '已退回'];

  // Items of an order: the platform's permanent snapshot (title, options, quantity, line total). `options` is null on orders
  // placed before the platform recorded them: no option text is shown for those.
  function orderItemsHtml(o) {
    var items = Array.isArray(o.items) ? o.items : [];
    if (!items.length) return '';
    return '<div class="order-items">' + items.map(function (it) {
      var opt = optionsText(it.options);
      return '<div class="order-item">' +
        '<div class="order-item__main"><span class="order-item__name">' + esc(it.product_title) + '</span>' +
          (opt ? '<span class="order-item__opt">' + esc(opt) + '</span>' : '') + '</div>' +
        '<div class="order-item__qty">× ' + esc(it.quantity) + '</div>' +
        '<div class="order-item__amt mono">' + esc(money(it.line_total)) + '</div>' +
      '</div>';
    }).join('') + '</div>';
  }

  function orderStatusView() {
    var s = state.orderStatus;
    if (s.status !== 'ready') {
      return '<div class="simple-page">' +
        '<div class="eyebrow eyebrow--muted">ORDER STATUS</div><h1>訂單查詢</h1>' +
        (s.status === 'error'
          ? '<div class="empty-state">' + esc(s.error || '查詢失敗，請稍後再試。') + '<br>' +
              '<a class="rule-link" style="margin-top:16px" href="#/">回到首頁</a></div>'
          : '<div class="empty-state">查詢中…</div>') +
      '</div>';
    }
    var o = s.order;
    return '<div class="simple-page">' +
      '<div class="eyebrow eyebrow--muted">ORDER STATUS</div>' +
      '<h1>訂單 #' + esc(o.id) + '</h1>' +
      '<div class="account-card">' +
        '<div class="account-rows">' +
          '<div class="account-row"><span>付款狀態</span><span>' + esc(PAY_LABELS[o.payment_status] || '未知') + '</span></div>' +
          '<div class="account-row"><span>出貨狀態</span><span>' + esc(FULFILL_LABELS[o.fulfillment_status] || '未知') + '</span></div>' +
          '<div class="account-row"><span>合計</span><span>' + esc(money(o.total_amount)) + '</span></div>' +
        '</div>' +
        orderItemsHtml(o) +
        '<a class="rule-link" style="margin-top:24px" href="#/">回到首頁</a>' +
      '</div>' +
    '</div>';
  }

  /* ============================================================
     Search (v0.7.0). The results page is #/search?q=...&cat=...&sort=...&stock=1&min=...&max=...&opt=key:value&page=N, so a search can
     be shared and the Back button works. The platform does the searching (Commerce.searchProducts, with its own stale-answer
     protection); this file only draws it. When the platform cannot confirm it applied the search (an older platform) the page
     filters the already loaded catalogue instead and says so: it never shows an unfiltered list as if it were a result.
     Everything read from the hash is cleaned by parseSearch(); every string reaches the page through esc().
     ============================================================ */

  var SEARCH_PAGE = 24, SEARCH_DEBOUNCE = 300;
  var SEARCH_SORTS = [['default', '推薦'], ['newest', '最新'], ['price_asc', '價格低→高'], ['price_desc', '價格高→低']];
  var searchTimer = 0, searchRun = 0, searchSig = '', optGroupCache = null;

  function clipRunes(s, n) { return Array.from(String(s == null ? '' : s)).slice(0, n).join(''); }
  function runes(s) { return Array.from(String(s)).length; }
  function plainText(s, n) { return clipRunes(String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]/g, ' '), n); }
  function cleanQ(s) { return plainText(s, 100).replace(/\s+/g, ' ').trim(); }
  function digitsOrEmpty(v) { return /^\d{1,9}$/.test(v || '') ? String(Number(v)) : ''; }

  // 'key:value' filters: the key has no colon, both parts are 1-40 characters; at most one value per key and 4 keys.
  function validOpt(o) {
    var i = String(o).indexOf(':');
    if (i < 1) return null;
    var k = o.slice(0, i), v = o.slice(i + 1);
    return k && v && runes(k) <= 40 && runes(v) <= 40 && k !== '__proto__' ? [k, v] : null;
  }
  function cleanOpts(list) {
    var seen = Object.create(null), out = [];
    list.forEach(function (o) {
      var kv = validOpt(o);
      if (!kv) return;
      if (seen[kv[0]] !== undefined) out[seen[kv[0]]] = o; else { seen[kv[0]] = out.length; out.push(o); }
    });
    return out.slice(0, 4);
  }

  // Read the query part of the hash into state.search (the criteria only: not the draft being typed).
  function parseSearch(query) {
    var u = new URLSearchParams(query), s = state.search;
    s.q = cleanQ(u.get('q'));
    s.cat = plainText(u.get('cat'), 200).trim();
    var so = u.get('sort');
    s.sort = SEARCH_SORTS.some(function (x) { return x[0] === so; }) ? so : 'default';
    s.stock = u.get('stock') === '1';
    s.min = digitsOrEmpty(u.get('min')); s.max = digitsOrEmpty(u.get('max'));
    s.opts = cleanOpts(u.getAll('opt'));
    var pg = u.get('page');
    s.page = /^\d{1,6}$/.test(pg || '') && Number(pg) >= 1 ? Number(pg) : 1;
    s.minDraft = s.min; s.maxDraft = s.max; s.priceError = '';
  }

  function searchHash(c) {
    var qs = new URLSearchParams(), q = cleanQ(c.q);
    if (q) qs.set('q', q);
    if (c.cat) qs.set('cat', c.cat);
    if (c.sort && c.sort !== 'default') qs.set('sort', c.sort);
    if (c.stock) qs.set('stock', '1');
    if (c.min !== '') qs.set('min', c.min);
    if (c.max !== '') qs.set('max', c.max);
    c.opts.forEach(function (o) { qs.append('opt', o); });
    if (c.page > 1) qs.set('page', String(c.page));
    var t = qs.toString();
    return '#/search' + (t ? '?' + t : '');
  }

  function criteria() {
    var s = state.search;
    return { q: s.q, cat: s.cat, sort: s.sort, stock: s.stock, min: s.min, max: s.max, opts: s.opts.slice(), page: 1 };
  }

  function hasCriteria(s) { return !!(cleanQ(s.q) || s.cat || s.stock || s.min !== '' || s.max !== '' || s.opts.length); }
  function filterCount(s) { return (s.cat ? 1 : 0) + (s.stock ? 1 : 0) + (s.min !== '' || s.max !== '' ? 1 : 0) + s.opts.length + (s.sort !== 'default' ? 1 : 0); }
  function searchSignature(s) { return JSON.stringify([cleanQ(s.q), s.cat, s.sort, s.stock, s.min, s.max, s.opts, s.page]); }

  function optsMap(list) {
    var m = {};
    list.forEach(function (o) { var kv = validOpt(o); if (kv) m[kv[0]] = kv[1]; });
    return m;
  }

  // Filter chips come from the loaded catalogue (there is no facets endpoint): every axis of every product with its values.
  function optionFilterGroups() {
    var src = state.catalog.products;
    if (optGroupCache && optGroupCache.src === src) return optGroupCache.groups;
    var byKey = Object.create(null), order = [];
    src.forEach(function (p) {
      Commerce.variants.axes(p, {}).forEach(function (ax) {
        if (ax.key === '__proto__' || ax.key.indexOf(':') >= 0 || runes(ax.key) > 40) return;
        var g = byKey[ax.key];
        if (!g) { g = byKey[ax.key] = { key: ax.key, values: [] }; order.push(g); }
        ax.values.forEach(function (v) { if (runes(v.value) <= 40 && g.values.indexOf(v.value) < 0) g.values.push(v.value); });
      });
    });
    var groups = order.slice(0, 6).map(function (g) { return { key: g.key, values: g.values.slice(0, 24) }; });
    optGroupCache = { src: src, groups: groups };
    return groups;
  }

  /* ----- running a search ----- */

  // The same rules as the platform, over the loaded catalogue (used only when the platform could not confirm the search).
  function clientSearch(s) {
    var terms = cleanQ(s.q).toLowerCase().split(' ').filter(Boolean).slice(0, 8);
    var min = s.min === '' ? null : Number(s.min), max = s.max === '' ? null : Number(s.max);
    var want = s.opts.map(validOpt).filter(Boolean);
    var list = s.cat ? productsInCat(s.cat) : state.catalog.products.slice();
    list = list.filter(function (p) {
      var skus = Array.isArray(p.skus) ? p.skus : [];
      var hay = [p.title, p.subtitle, p.description].concat((p.categories || []).map(function (c) { return c.name; }));
      skus.forEach(function (k) {
        hay.push(k.sku_code);
        if (k.options && typeof k.options === 'object') Object.keys(k.options).forEach(function (key) { hay.push(k.options[key]); });
      });
      hay = hay.map(function (x) { return String(x == null ? '' : x).toLowerCase(); }).join('\n');
      for (var i = 0; i < terms.length; i++) if (hay.indexOf(terms[i]) < 0) return false;
      if (s.stock || min !== null || max !== null || want.length) {
        return skus.some(function (k) {
          if (s.stock || min !== null || max !== null) { if (!Commerce.isSkuSellable(k)) return false; } else if (k.is_active === false) return false;
          if (min !== null && !(k.price_amount >= min)) return false;
          if (max !== null && !(k.price_amount <= max)) return false;
          return want.every(function (kv) { return k.options && HAS.call(k.options, kv[0]) && String(k.options[kv[0]]) === kv[1]; });
        });
      }
      return true;
    });
    function lowest(p) {
      var v = (p.skus || []).filter(function (k) { return Commerce.isSkuSellable(k) && typeof k.price_amount === 'number'; }).map(function (k) { return k.price_amount; });
      return v.length ? Math.min.apply(null, v) : null;
    }
    if (s.sort === 'newest') list.sort(function (a, b) { return b.id - a.id; });
    else if (s.sort === 'price_asc' || s.sort === 'price_desc') {
      var dir = s.sort === 'price_asc' ? 1 : -1;
      list.sort(function (a, b) {
        var x = lowest(a), y = lowest(b);
        if (x === null && y === null) return a.id - b.id;
        if (x === null) return 1;
        if (y === null) return -1;
        return x === y ? a.id - b.id : (x - y) * dir;
      });
    }
    var from = (s.page - 1) * SEARCH_PAGE;
    return { products: list.slice(from, from + SEARCH_PAGE), total: list.length };
  }

  function fallbackSearch(s) {
    if (state.catalog.status === 'ready') {
      var r = clientSearch(s);
      s.status = 'ready'; s.fallback = true; s.products = r.products; s.total = r.total;
    } else if (state.catalog.status === 'error') {
      s.status = 'error'; s.error = 'api'; s.products = []; s.total = 0;
    } else {
      s.status = 'loading'; s.waitCatalog = true;   // the catalogue is still loading: loadCatalog() runs the search again
    }
  }

  function runSearch() {
    var s = state.search, my = ++searchRun;
    s.waitCatalog = false; s.fallback = false; s.error = '';
    searchSig = searchSignature(s);
    if (!hasCriteria(s)) { s.status = 'idle'; s.products = []; s.total = 0; return; }
    if (s.min !== '' && s.max !== '' && Number(s.min) > Number(s.max)) { s.status = 'error'; s.error = 'invalid'; s.products = []; s.total = 0; return; }
    s.status = 'loading';
    Commerce.searchProducts({
      q: s.q, category: s.cat, sort: s.sort, inStock: s.stock, minPrice: s.min, maxPrice: s.max,
      options: optsMap(s.opts), page: s.page, pageSize: SEARCH_PAGE
    }).then(function (r) {
      if (my !== searchRun || state.route !== 'search') return;   // a newer search was started, or the visitor left
      if (r.ok) { s.status = 'ready'; s.products = r.products; s.total = r.total; }
      else if (r.reason === 'superseded') return;
      else if (r.reason === 'unsupported' || r.reason === 'api') fallbackSearch(s);
      else { s.status = 'error'; s.error = r.reason; s.products = []; s.total = 0; }
      if (backToLastPage(s)) return;
      renderSearchRegion();
    });
  }

  // A page past the end (an old link, or filters that shrank the list while on page 2): go to the last page that exists.
  function backToLastPage(s) {
    var last = Math.max(1, Math.ceil(s.total / SEARCH_PAGE));
    if (s.status !== 'ready' || s.products.length || !(s.total > 0) || s.page <= last) return false;   // the page strictly decreases: at most one redirect
    s.page = last;
    try { history.replaceState(null, '', location.pathname + location.search + searchHash(s)); } catch (e) { /* only the address stays */ }
    runSearch();
    renderSearchRegion();
    return true;
  }

  // The results part is redrawn on its own while the visitor types, so the text box (and a phone keyboard or an IME) is left alone.
  function renderSearchRegion() {
    var el = state.route === 'search' ? app.querySelector('[data-region="search"]') : null;
    if (el) el.innerHTML = searchRegion(state.mode === 'mobile'); else render();
  }

  // The 300 ms debounce ended (or Enter): search for what is in the box, replacing the address entry instead of adding one per pause.
  function commitSearchDraft() {
    searchTimer = 0;
    var s = state.search;
    if (state.route !== 'search') return;
    s.page = 1;
    if (searchSignature(s) === searchSig) return;
    try { history.replaceState(null, '', location.pathname + location.search + searchHash(s)); } catch (e) { /* the page still searches; only the address stays */ }
    runSearch();
    renderSearchRegion();
  }

  function navSearch(mutate) {
    var c = criteria();
    if (searchTimer) { clearTimeout(searchTimer); searchTimer = 0; }
    mutate(c);
    go(searchHash(c));
  }

  /* ----- drawing ----- */

  function searchChip(label, on, act, arg, mobile) {
    return '<button type="button" class="' + cls(mobile ? 'm-chip' : 'chip', on && 'is-on') + '" aria-pressed="' + (on ? 'true' : 'false') + '" ' +
      'data-act="' + act + '" data-a="' + esc(arg) + '">' + esc(label) + '</button>';
  }

  function searchFilters(m) {
    var s = state.search, ready = state.catalog.status === 'ready';
    var rowCls = m ? 'm-chips' : 'chips';
    var cats = ready ? shopCategories() : [];
    var out = '';
    if (cats.length) {
      out += '<div class="sf-group"><div class="field-cap">分類</div><div class="' + rowCls + '">' +
        searchChip('全部', !s.cat, 'sCat', '', m) +
        cats.map(function (c) { return searchChip(c.name, s.cat === c.slug, 'sCat', c.slug, m); }).join('') + '</div></div>';
    }
    out += '<div class="sf-group"><div class="field-cap">排序</div><div class="' + rowCls + '">' +
      SEARCH_SORTS.map(function (x) { return searchChip(x[1], s.sort === x[0], 'sSort', x[0], m); }).join('') + '</div></div>';
    out += '<div class="sf-group"><div class="field-cap">庫存</div><div class="' + rowCls + '">' +
      searchChip('只看有庫存', s.stock, 'sStock', '', m) + '</div></div>';
    out += '<div class="sf-group"><div class="field-cap">價格</div>' +
      '<form class="sf-price" data-submit="sPrice">' +
        '<input class="field-input" data-k="smin" data-act="input:smin" inputmode="numeric" maxlength="9" autocomplete="off" placeholder="最低" aria-label="最低價格" value="' + esc(s.minDraft) + '">' +
        '<span aria-hidden="true">–</span>' +
        '<input class="field-input" data-k="smax" data-act="input:smax" inputmode="numeric" maxlength="9" autocomplete="off" placeholder="最高" aria-label="最高價格" value="' + esc(s.maxDraft) + '">' +
        '<button type="submit" class="btn-primary sf-apply">套用</button>' +
      '</form>' +
      (s.priceError ? '<div class="field-error" role="alert">' + esc(s.priceError) + '</div>' : '') + '</div>';
    if (ready) {
      optionFilterGroups().forEach(function (g) {
        out += '<div class="sf-group"><div class="field-cap">' + esc(axisLabel(g.key)) + '</div><div class="' + rowCls + '">' +
          g.values.map(function (v) {
            return searchChip(valueLabel(g.key, v), s.opts.indexOf(g.key + ':' + v) >= 0, 'sOpt', g.key + ':' + v, m);
          }).join('') + '</div></div>';
      });
    }
    if (filterCount(s) > 0) out += '<div class="sf-group"><button type="button" class="rule-link" data-act="sClear">清除篩選</button></div>';
    return '<div class="' + (m ? 'sf sf--m' : 'sf') + '">' + out + '</div>';
  }

  function searchPager() {
    var s = state.search, pages = Math.max(1, Math.ceil(s.total / SEARCH_PAGE));
    if (pages <= 1) return '';
    return '<nav class="search-pager" aria-label="分頁">' +
      (s.page > 1 ? '<button type="button" class="rule-link" data-act="sPage" data-a="' + (s.page - 1) + '">‹ 上一頁</button>' : '<span></span>') +
      '<span class="search-pager__n">' + s.page + ' / ' + pages + '</span>' +
      (s.page < pages ? '<button type="button" class="rule-link" data-act="sPage" data-a="' + (s.page + 1) + '">下一頁 ›</button>' : '<span></span>') +
    '</nav>';
  }

  // Status line, results and pager: the part that changes while the visitor types.
  function searchRegion(m) {
    var s = state.search, box = m ? 'm-empty' : 'empty-state';
    if (s.status === 'idle') {
      return '<div class="' + box + '">輸入關鍵字，或選擇上方的條件開始搜尋。<br><a class="rule-link" style="margin-top:16px" href="#/shop">瀏覽全部商品</a></div>';
    }
    if (s.status === 'loading') return '<div class="' + box + '" role="status">搜尋中…</div>';
    if (s.status === 'error') {
      var msg = s.error === 'invalid' ? '搜尋條件有誤，請調整後再試（關鍵字最多 8 個詞、100 字；最低價不能高於最高價）。'
        : s.error === 'offline' ? '網路連線失敗，請檢查網路後再試。'
        : '搜尋暫時無法使用，請稍後再試。';
      return '<div class="' + box + '" role="alert">' + esc(msg) +
        (s.error === 'invalid' ? '' : '<br><button type="button" class="rule-link" style="margin-top:16px" data-act="sRetry">重新搜尋</button>') + '</div>';
    }
    var head = (cleanQ(s.q) ? '「' + esc(cleanQ(s.q)) + '」' : '') + '找到 ' + s.total + ' 件商品';
    return '<div class="' + (m ? 'm-count' : 'shop__count') + '" role="status">' + head + '</div>' +
      (s.fallback ? '<div class="search-note">目前使用簡易搜尋（只比對已載入商品的名稱、說明、分類、型號與選項），結果可能不完整。</div>' : '') +
      (s.products.length
        ? (m
          ? '<div class="m-grid m-grid--shop">' + s.products.map(function (p) { return mCard(p, { small: true, fav: true }); }).join('') + '</div>'
          : '<div class="grid-3 grid-3--shop">' + s.products.map(function (p) { return productCard(p, { fav: true }); }).join('') + '</div>')
        : '<div class="' + box + '">沒有符合的商品。' + (filterCount(s) ? '<br><button type="button" class="rule-link" style="margin-top:16px" data-act="sClear">清除篩選</button>' : '') + '</div>') +
      searchPager();
  }

  function searchForm() {
    return '<form class="search-form" role="search" data-submit="searchSubmit">' +
      '<input class="search-input" type="search" data-k="sq" data-act="input:sq" maxlength="100" autocomplete="off" enterkeyhint="search" value="' + esc(state.search.q) + '" ' +
        'placeholder="' + esc(CONTENT.searchPlaceholder) + '" aria-label="搜尋商品">' +
      '<button type="submit" class="btn-primary search-go">搜尋</button>' +
    '</form>';
  }

  function searchView() {
    return '<div class="shop search-page">' +
      '<div class="eyebrow eyebrow--muted">SEARCH</div>' +
      '<div class="shop__head"><h1>搜尋</h1></div>' +
      searchForm() + searchFilters(false) +
      '<div data-region="search" aria-live="polite">' + searchRegion(false) + '</div>' +
    '</div>';
  }

  function mSearchView() {
    var s = state.search, n = filterCount(s);
    return '<div class="m-search">' +
      '<h1 class="sr-only">搜尋</h1>' +
      searchForm() +
      '<button type="button" class="m-search__toggle" data-act="sToggleFilters" aria-expanded="' + (s.filtersOpen ? 'true' : 'false') + '">篩選' + (n ? '（' + n + '）' : '') + (s.filtersOpen ? ' ▴' : ' ▾') + '</button>' +
      (s.filtersOpen ? searchFilters(true) : '') +
      '<div data-region="search" aria-live="polite">' + searchRegion(true) + '</div>' +
    '</div>';
  }

  /* ---------- Customer account screens (v0.6.0). One responsive tree: these routes are DESKTOP_ONLY like checkout. ---------- */

  function authField(scope, label, key, opts) {
    opts = opts || {};
    var src = state[scope], err = scope === 'auth' ? state.auth.errors[key] : '';
    var pending = src.status === 'pending';
    return '<div>' +
      '<div class="field-label">' + esc(label) + '</div>' +
      '<input class="field-input" type="' + (opts.type || 'text') + '" ' +
        'data-k="' + scope + '_' + key + '" data-act="input:' + scope + ':' + key + '" ' +
        'value="' + esc(src[key]) + '" ' +
        (opts.autocomplete ? 'autocomplete="' + opts.autocomplete + '" ' : '') +
        (opts.inputmode ? 'inputmode="' + opts.inputmode + '" ' : '') +
        'aria-label="' + esc(label) + '" ' + (pending ? 'disabled ' : '') + (err ? 'aria-invalid="true"' : '') + '>' +
      (err ? '<div class="field-error">' + esc(err) + '</div>' : '') +
    '</div>';
  }

  function statusLine(text, pending) {
    return text ? '<div class="submit-status' + (pending ? ' is-pending' : ' is-error') + '" role="status" aria-live="polite">' + esc(text) + '</div>' : '';
  }

  function authShell(title, body) {
    return '<div class="simple-page auth-page">' +
      '<div class="eyebrow eyebrow--muted">ACCOUNT</div><h1>' + esc(title) + '</h1>' + body +
    '</div>';
  }

  function loginView() {
    var a = state.auth, pending = a.status === 'pending';
    return authShell('登入',
      (a.notice ? '<div class="auth-notice" role="status">' + esc(a.notice) + '</div>' : '') +
      '<form class="auth-form" data-submit="doLogin" novalidate>' +
        '<div class="fields">' +
          authField('auth', 'Email', 'email', { type: 'email', autocomplete: 'username', inputmode: 'email' }) +
          authField('auth', '密碼', 'password', { type: 'password', autocomplete: 'current-password' }) +
        '</div>' +
        '<label class="auth-check"><input type="checkbox" data-k="auth_remember" data-act="input:auth:remember"' + (a.remember ? ' checked' : '') + (pending ? ' disabled' : '') + '> 保持登入（只在自己的裝置上勾選）</label>' +
        statusLine(pending ? '登入中，請稍候…' : a.error, pending) +
        '<button class="btn-primary auth-submit" type="submit"' + (pending ? ' disabled' : '') + '>' + (pending ? '登入中…' : '登入') + '</button>' +
      '</form>' +
      '<div class="auth-links">' +
        '<a class="rule-link" href="#/register">還沒有帳號？註冊</a>' +
        (state.reset.unavailable ? '' : '<a class="rule-link" href="#/forgot-password">忘記密碼</a>') +
      '</div>');
  }

  function registerView() {
    var a = state.auth, pending = a.status === 'pending';
    return authShell('註冊',
      '<p class="lede" style="font-size:13.5px">用 email 與密碼建立帳號，就能查看訂單與點數。如果你曾用這個 email 以訪客下單，註冊後那些訂單與點數會一併出現。</p>' +
      '<form class="auth-form" data-submit="doRegister" novalidate>' +
        '<div class="fields">' +
          authField('auth', 'Email', 'email', { type: 'email', autocomplete: 'username', inputmode: 'email' }) +
          authField('auth', '密碼（至少 8 個字元）', 'password', { type: 'password', autocomplete: 'new-password' }) +
          authField('auth', '再輸入一次密碼', 'password2', { type: 'password', autocomplete: 'new-password' }) +
        '</div>' +
        '<label class="auth-check"><input type="checkbox" data-k="auth_remember" data-act="input:auth:remember"' + (a.remember ? ' checked' : '') + (pending ? ' disabled' : '') + '> 保持登入（只在自己的裝置上勾選）</label>' +
        statusLine(pending ? '註冊中，請稍候…' : a.error, pending) +
        '<button class="btn-primary auth-submit" type="submit"' + (pending ? ' disabled' : '') + '>' + (pending ? '註冊中…' : '註冊') + '</button>' +
      '</form>' +
      '<div class="auth-links"><a class="rule-link" href="#/login">已有帳號？登入</a></div>');
  }

  function forgotView() {
    var r = state.reset, pending = r.status === 'pending';
    if (r.unavailable) {
      return authShell('忘記密碼',
        '<div class="empty-state">目前無法使用忘記密碼功能，請聯絡我們協助。<br><a class="rule-link" style="margin-top:16px" href="#/login">回到登入</a></div>');
    }
    if (r.sent) {
      return authShell('忘記密碼',
        '<div class="auth-notice" role="status">如果這個 email 已有帳號，我們已寄出重設密碼的連結，請到信箱查看（連結一小時內有效）。</div>' +
        '<div class="auth-links"><a class="rule-link" href="#/login">回到登入</a></div>');
    }
    return authShell('忘記密碼',
      '<p class="lede" style="font-size:13.5px">輸入註冊時使用的 email，我們會寄出重設密碼的連結。</p>' +
      '<form class="auth-form" data-submit="doForgot" novalidate>' +
        '<div class="fields">' + authField('reset', 'Email', 'email', { type: 'email', autocomplete: 'username', inputmode: 'email' }) + '</div>' +
        statusLine(pending ? '送出中，請稍候…' : r.error, pending) +
        '<button class="btn-primary auth-submit" type="submit"' + (pending ? ' disabled' : '') + '>' + (pending ? '送出中…' : '寄送重設連結') + '</button>' +
      '</form>' +
      '<div class="auth-links"><a class="rule-link" href="#/login">回到登入</a></div>');
  }

  function resetView() {
    var r = state.reset, pending = r.status === 'pending';
    if (r.unavailable) return forgotView();
    if (!r.token) {
      return authShell('重設密碼',
        '<div class="empty-state">這個重設連結已失效或已使用。<br><a class="rule-link" style="margin-top:16px" href="#/forgot-password">重新寄送重設連結</a></div>');
    }
    return authShell('重設密碼',
      '<form class="auth-form" data-submit="doReset" novalidate>' +
        '<div class="fields">' +
          authField('reset', '新密碼（至少 8 個字元）', 'password', { type: 'password', autocomplete: 'new-password' }) +
          authField('reset', '再輸入一次新密碼', 'password2', { type: 'password', autocomplete: 'new-password' }) +
        '</div>' +
        statusLine(pending ? '送出中，請稍候…' : r.error, pending) +
        '<button class="btn-primary auth-submit" type="submit"' + (pending ? ' disabled' : '') + '>' + (pending ? '送出中…' : '設定新密碼') + '</button>' +
      '</form>');
  }

  function orderRowHtml(o) {
    return '<a class="order-row" href="#/account/orders/' + esc(o.id) + '">' +
      '<span class="order-row__id">#' + esc(o.id) + '</span>' +
      '<span class="order-row__date mono">' + esc(dateOf(o.created_at)) + '</span>' +
      '<span class="order-row__state">' + esc(o.status === 1 ? '已取消' : (PAY_LABELS[o.payment_status] || '未知')) + '</span>' +
      '<span class="order-row__amt mono">' + esc(money(o.total_amount)) + '</span>' +
    '</a>';
  }

  function pager(act, d) {
    var pages = pageCount(d.total, d.pageSize);
    if (pages <= 1) return '';
    return '<div class="pager">' +
      '<a class="' + cls('rule-link', d.page <= 1 && 'is-disabled') + '" href="#" data-act="' + act + '" data-a="' + (d.page - 1) + '"' + (d.page <= 1 ? ' aria-disabled="true"' : '') + '>上一頁</a>' +
      '<span class="mono">' + esc(d.page) + ' / ' + esc(pages) + '</span>' +
      '<a class="' + cls('rule-link', d.page >= pages && 'is-disabled') + '" href="#" data-act="' + act + '" data-a="' + (d.page + 1) + '"' + (d.page >= pages ? ' aria-disabled="true"' : '') + '>下一頁</a>' +
    '</div>';
  }

  function stateBlock(d, emptyText) {
    if (d.status === 'loading' || d.status === 'idle') return '<div class="empty-state">載入中…</div>';
    if (d.status === 'error') return '<div class="empty-state">' + esc(d.error) + '</div>';
    return emptyText ? '<div class="empty-state">' + esc(emptyText) + '</div>' : '';
  }

  // Shared by the desktop and the phone "my account" screens.
  function accountPanel() {
    var a = state.acct;
    if (!a.ready) return '<div class="empty-state">載入中…</div>';
    if (!a.signedIn) {
      return '<div class="account-card">' +
        '<h4>訪客</h4>' +
        '<p class="lede" style="font-size:13.5px">登入後可查看訂單、點數與等級。</p>' +
        '<div class="auth-actions"><a class="btn-primary auth-btn" href="#/login">登入</a><a class="rule-link" href="#/register">註冊</a></div>' +
      '</div>';
    }
    var p = a.profile, recent = a.recent, prof = '';
    if (p.status === 'ready') {
      var lv = p.data.level;
      prof = '<div class="account-rows">' +
        '<div class="account-row"><span>Email</span><span>' + esc(p.data.email || a.email) + '</span></div>' +
        '<div class="account-row"><span>會員等級</span><span>' + esc(lv ? lv.name : '尚未升級') + '</span></div>' +
        (lv && lv.discountPercent > 0 ? '<div class="account-row"><span>等級折扣</span><span>' + esc(lv.discountPercent) + '%（只折商品金額，運費不打折）</span></div>' : '') +
        '<div class="account-row"><span>點數</span><span>' + esc(p.data.points) + ' 點</span></div>' +
      '</div>' +
      '<p class="lede" style="font-size:12px;margin-top:10px">點數依實付商品金額每 100 元累積 1 點（運費不計）。</p>';
    } else {
      prof = '<div class="account-rows"><div class="account-row"><span>Email</span><span>' + esc(a.email) + '</span></div></div>' + stateBlock(p);
    }
    var ord = recent.status === 'ready'
      ? (recent.orders.length ? '<div class="order-list">' + recent.orders.map(orderRowHtml).join('') + '</div>' : '<div class="empty-state">還沒有訂單</div>')
      : stateBlock(recent);
    return '<div class="account-card">' +
      '<h4>我的帳號</h4>' + prof +
      '<div class="auth-links">' +
        '<a class="rule-link" href="#/account/orders">全部訂單</a>' +
        '<a class="rule-link" href="#/account/points">點數明細</a>' +
      '</div>' +
    '</div>' +
    '<div class="account-card" style="margin-top:20px">' +
      '<h4>最近訂單</h4>' + ord +
    '</div>' +
    '<div style="margin-top:24px"><button class="btn-primary auth-btn" data-act="doLogout">登出</button></div>';
  }

  function acctShell(eyebrow, title, body, back) {
    return '<div class="simple-page">' +
      '<div class="eyebrow eyebrow--muted">' + esc(eyebrow) + '</div><h1>' + esc(title) + '</h1>' + body +
      (back ? '<a class="rule-link" style="margin-top:28px" href="' + back + '">回到我的帳號</a>' : '') +
    '</div>';
  }

  function ordersView() {
    var l = state.acct.list;
    var body = l.status === 'ready'
      ? (l.orders.length ? '<div class="order-list">' + l.orders.map(orderRowHtml).join('') + '</div>' + pager('ordersPage', l) : '<div class="empty-state">還沒有訂單</div>')
      : stateBlock(l);
    return acctShell('ORDERS', '我的訂單', body, '#/account');
  }

  function shipmentsHtml(ships) {
    if (!ships.length) return '';
    return '<div class="order-ships"><div class="field-cap">SHIPMENTS</div>' + ships.map(function (s) {
      var items = Array.isArray(s.items) ? s.items : [];
      return '<div class="order-ship">' +
        '<div class="account-row"><span>' + esc(s.carrier || '') + '</span><span>' + esc(SHIP_LABELS[s.status] || '未知') + '</span></div>' +
        (s.tracking_number ? '<div class="order-ship__meta mono">' + esc(s.tracking_number) + '</div>' : '') +
        (s.shipped_at ? '<div class="order-ship__meta mono">' + esc(dateOf(s.shipped_at)) + '</div>' : '') +
        (items.length ? '<div class="order-ship__meta">' + esc(items.length + ' 項商品') + '</div>' : '') +
      '</div>';
    }).join('') + '</div>';
  }

  function orderDetailView() {
    var d = state.acct.order;
    if (d.status !== 'ready') return acctShell('ORDER', '訂單 #' + d.id, stateBlock(d), '#/account/orders');
    var o = d.order, unpaid = o.payment_status === 0 && o.status !== 1;
    var rows = '<div class="account-rows">' +
      '<div class="account-row"><span>下單日期</span><span>' + esc(dateOf(o.created_at)) + '</span></div>' +
      '<div class="account-row"><span>訂單狀態</span><span>' + esc(o.status === 1 ? '已取消' : '進行中') + '</span></div>' +
      '<div class="account-row"><span>付款狀態</span><span>' + esc(PAY_LABELS[o.payment_status] || '未知') + '</span></div>' +
      '<div class="account-row"><span>出貨狀態</span><span>' + esc(FULFILL_LABELS[o.fulfillment_status] || '未知') + '</span></div>' +
      (typeof o.subtotal_amount === 'number' ? '<div class="account-row"><span>商品小計</span><span>' + esc(money(o.subtotal_amount)) + '</span></div>' : '') +
      (o.discount_amount > 0 ? '<div class="account-row"><span>會員折扣' + (o.member_tier_name ? '（' + esc(o.member_tier_name) + '）' : '') + '</span><span>−' + esc(money(o.discount_amount)) + '</span></div>' : '') +
      (typeof o.shipping_fee === 'number' ? '<div class="account-row"><span>運費</span><span>' + esc(o.shipping_fee ? money(o.shipping_fee) : '免運') + '</span></div>' : '') +
      '<div class="account-row"><span>合計</span><span>' + esc(money(o.total_amount)) + '</span></div>' +
    '</div>';
    var notice = d.notice ? '<div class="auth-notice" role="status">' + d.notice.map(function (t) { return '<div>' + esc(t) + '</div>'; }).join('') + '</div>' : '';
    var buttons = '<div class="auth-actions">' +
      (unpaid ? '<button class="btn-primary auth-btn" data-act="payOrder" data-a="' + esc(o.id) + '"' + (d.busy ? ' disabled' : '') + '>' + (d.busy ? '前往付款中…' : '前往付款') + '</button>' : '') +
      '<button class="btn-primary auth-btn' + (unpaid ? ' auth-btn--ghost' : '') + '" data-act="rebuy">再買一次</button>' +
    '</div>';
    return acctShell('ORDER', '訂單 #' + o.id,
      '<div class="account-card">' + rows + orderItemsHtml(o) + shipmentsHtml(d.ships) + '</div>' + notice + buttons,
      '#/account/orders');
  }

  function pointsView() {
    var pts = state.acct.points, p = state.acct.profile;
    var head = p.status === 'ready'
      ? '<div class="account-card"><div class="account-rows">' +
          '<div class="account-row"><span>目前點數</span><span>' + esc(p.data.points) + ' 點</span></div>' +
          '<div class="account-row"><span>會員等級</span><span>' + esc(p.data.level ? p.data.level.name : '尚未升級') + '</span></div>' +
        '</div><p class="lede" style="font-size:12px;margin-top:10px">點數依實付商品金額每 100 元累積 1 點（運費不計）。</p></div>'
      : stateBlock(p);
    var list = pts.status === 'ready'
      ? (pts.tx.length
        ? '<div class="order-list">' + pts.tx.map(function (t) {
            var d = typeof t.points_delta === 'number' ? t.points_delta : 0;
            return '<div class="order-row">' +
              '<span class="order-row__date mono">' + esc(dateOf(t.created_at)) + '</span>' +
              '<span class="order-row__state">' + esc(KIND_LABELS[t.kind] || '點數異動') + (t.reason ? '：' + esc(t.reason) : '') + '</span>' +
              '<span class="order-row__amt mono">' + esc((d > 0 ? '+' : '') + d) + ' 點</span>' +
            '</div>';
          }).join('') + '</div>' + pager('pointsPage', pts)
        : '<div class="empty-state">還沒有點數紀錄</div>')
      : stateBlock(pts);
    return acctShell('POINTS', '點數明細', head + '<div style="margin-top:20px">' + list + '</div>', '#/account');
  }

  function accountView() {
    return '<div class="simple-page">' +
      '<div class="eyebrow eyebrow--muted">ACCOUNT</div>' +
      '<h1>我的</h1>' +
      accountPanel() +
      '<div class="account-card" style="margin-top:20px">' +
        '<div class="account-rows">' +
          '<div class="account-row"><span>購物袋</span><span>' + cartCount() + ' 件</span></div>' +
          '<div class="account-row"><span>收藏</span><span>' + state.fav.length + ' 件</span></div>' +
          '<div class="account-row"><span>門市</span><span>' + esc(CONTENT.store.addressShort) + '</span></div>' +
        '</div>' +
        '<a class="rule-link" style="margin-top:24px" href="#/store">門市與配送</a>' +
      '</div>' +
    '</div>';
  }

  function footer() {
    return '<footer class="site-footer"><div class="site-footer__inner">' +
      '<span>' + esc(CONTENT.brand.footer) + '</span><span>© ' + new Date().getFullYear() + '</span>' +
    '</div></footer>';
  }

  function desktopPage() {
    var main;
    switch (state.route) {
      case 'shop': main = shopView(); break;
      case 'product': main = productView(); break;
      case 'checkout': main = checkoutView(); break;
      case 'story': main = storyView(); break;
      case 'store': main = storeView(); break;
      case 'favourites': main = favouritesView(); break;
      case 'search': main = searchView(); break;
      case 'account': main = accountView(); break;
      case 'login': main = loginView(); break;
      case 'register': main = registerView(); break;
      case 'forgot': main = forgotView(); break;
      case 'reset': main = resetView(); break;
      case 'account-orders': main = ordersView(); break;
      case 'account-order': main = orderDetailView(); break;
      case 'account-points': main = pointsView(); break;
      case 'order-status': main = orderStatusView(); break;
      case 'cart': main = favouritesView(); break; // desktop uses the drawer
      default: main = homeView();
    }
    return '<div class="page">' + header() + '<main>' + main + '</main>' + footer() + '</div>';
  }

  /* ============================================================
     Mobile app views
     ============================================================ */

  function mCats() {
    return '<div class="m-cats">' + chipCats().map(function (c) {
      return '<a class="' + cls('m-chip', state.cat === c.slug && 'is-on') + '" href="' + shopHref(c.slug) + '">' +
        esc(c.name) + '</a>';
    }).join('') + '</div>';
  }

  function mCard(p, opts) {
    opts = opts || {};
    return '<div>' +
      '<a class="m-card__media" href="#/product/' + encodeURIComponent(p.slug) + '" style="' + imgCss(thumbOf(p)) + '" ' +
         'aria-label="' + esc(p.title) + '">' +
        (opts.fav
          ? '<span class="' + cls('m-fav', state.fav.indexOf(p.id) >= 0 && 'is-on') + '" ' +
              'data-act="fav" data-a="' + p.id + '" role="button" ' +
              'aria-label="收藏 ' + esc(p.title) + '">♡</span>'
          : '') +
      '</a>' +
      '<div class="' + cls('m-card__name', opts.small && 'm-card__name--shop') + '">' + esc(p.title) + '</div>' +
      '<div class="m-card__price">' + esc(priceOf(p)) + '</div>' +
    '</div>';
  }

  function mHomeView() {
    var catalogReady = state.catalog.status === 'ready';
    var mHero = heroPicks()[1];
    return mCats() +
      '<a class="m-hero" href="' + productHref(mHero) + '" style="' + imgCss(largeOf(mHero)) + '">' +
        '<div class="m-hero__cap">' +
          '<div class="eyebrow">' + esc(CONTENT.hero.eyebrow) + '</div>' +
          '<h1>' + lines(CONTENT.hero.title) + '</h1>' +
        '</div>' +
      '</a>' +
      '<div class="m-sec-head"><h2>' + esc(CONTENT.featuredTitle) + '</h2><a href="#/shop">全部 ›</a></div>' +
      (catalogReady
        ? '<div class="m-grid">' + featuredProducts().map(function (p) { return mCard(p, { fav: true }); }).join('') + '</div>'
        : catalogStatusBlock(true)) +
      '<div class="m-promo">' +
        '<div>' +
          '<div class="m-promo__t">' + esc(CONTENT.promo.title) + '</div>' +
          '<div class="m-promo__s">' + esc(CONTENT.promo.sub) + '</div>' +
        '</div>' +
        '<a class="m-promo__cta" href="#/story">' + esc(CONTENT.promo.cta) + '</a>' +
      '</div>';
  }

  function mShopView() {
    if (state.catalog.status !== 'ready') return '<h1 class="sr-only">' + esc(catTitle()) + '</h1>' + mCats() + catalogStatusBlock(true);
    var list = visibleList();
    return '<h1 class="sr-only">' + esc(catTitle()) + '</h1>' + mCats() +
      '<div class="m-count">' + list.length + ' 件商品</div>' +
      '<div class="m-grid m-grid--shop">' +
        list.map(function (p) { return mCard(p, { small: true, fav: true }); }).join('') +
      '</div>' +
      (list.length === 0 ? '<div class="m-empty">這個分類目前沒有商品。</div>' : '');
  }

  function mProductView() {
    if (state.catalog.status !== 'ready') return catalogStatusBlock(true);
    var p = productBySlug(state.pslug);
    if (!p) return '<div class="m-empty">找不到這項商品，可能已下架。</div>';

    var sku = currentSku(p);
    var u = sku ? sku.price_amount : null;

    return '<div class="m-pdp__img" style="' + imgCss(largeOf(p)) + '"></div>' +
      '<div class="m-pdp__body">' +
        (p.subtitle ? '<div class="eyebrow">' + esc(p.subtitle) + '</div>' : '') +
        '<h1>' + esc(p.title) + '</h1>' +
        '<div class="m-pdp__price">' + esc(CONFIG.showPrices && u != null ? money(u) : '—') + '</div>' +
        '<p class="lede">' + esc(p.description) + '</p>' +
        optionGroups(p, 'm') +
        '<div class="m-pdp__pad"></div>' +
      '</div>';
  }

  function mCartView() {
    var lines = cartLines();
    var sub = subtotal();
    return '<div class="m-cart">' +
      '<h1>購物袋</h1>' +
      lines.map(function (l) {
        return '<div class="m-cart__line">' +
          '<div class="m-cart__thumb" style="' + imgCss(l.img) + '"></div>' +
          '<div style="flex:1">' +
            '<div class="m-cart__name">' + esc(l.name) + '</div>' +
            '<div class="m-cart__meta">' + esc(l.meta) + '</div>' +
            '<div class="m-qty">' +
              '<button data-act="lineDec" data-a="' + esc(l.key) + '" aria-label="減少數量">−</button>' +
              '<span>' + l.qty + '</span>' +
              '<button data-act="lineInc" data-a="' + esc(l.key) + '" aria-label="增加數量">＋</button>' +
            '</div>' +
          '</div>' +
          '<div class="m-cart__amt">' + esc(l.lineText) + '</div>' +
        '</div>';
      }).join('') +
      (lines.length === 0 ? '<div class="m-empty">購物袋是空的</div>' : '') +
      '<div class="m-cart__total"><span>合計</span><span class="mono">' +
        esc(money(sub + shipFee())) + '</span></div>' +
      (lines.length
        ? '<button class="btn-primary" data-act="goCheckout" ' +
            'style="width:100%;margin-top:20px;height:50px;border-radius:100px">前往結帳</button>'
        : '') +
    '</div>';
  }

  function mFavView() {
    if (state.catalog.status !== 'ready') {
      return '<div class="m-cart"><h1>收藏</h1></div>' + catalogStatusBlock(true);
    }
    var list = state.catalog.products.filter(function (p) { return state.fav.indexOf(p.id) >= 0; });
    return '<div class="m-cart"><h1>收藏</h1></div>' +
      (list.length
        ? '<div class="m-grid m-grid--shop">' +
            list.map(function (p) { return mCard(p, { small: true, fav: true }); }).join('') +
          '</div>'
        : '<div class="m-empty">還沒有收藏的商品。</div>');
  }

  function mAccountView() {
    return '<div class="m-cart m-account">' +
      '<h1>我的</h1>' +
      accountPanel() +
      '<div class="m-cart__line"><div style="flex:1">' +
        '<div class="m-cart__name">購物袋</div></div>' +
        '<div class="m-cart__amt">' + cartCount() + ' 件</div>' +
      '</div>' +
      '<div class="m-cart__line"><div style="flex:1">' +
        '<div class="m-cart__name">收藏</div></div>' +
        '<div class="m-cart__amt">' + state.fav.length + ' 件</div>' +
      '</div>' +
      '<div class="m-cart__line"><div style="flex:1">' +
        '<div class="m-cart__name">門市與配送</div>' +
        '<div class="m-cart__meta">' + esc(CONTENT.store.addressShort + ' · ' + CONTENT.store.hoursShort) + '</div>' +
      '</div><a class="m-cart__amt" href="#/store">›</a></div>' +
    '</div>';
  }

  function mStoryView() {
    return '<div class="m-story__head">' +
        '<div class="eyebrow">' + esc(CONTENT.story.eyebrow) + '</div>' +
        '<h1>' + lines(CONTENT.story.title) + '</h1>' +
      '</div>' +
      '<div class="m-story__img" style="' + imgCss(CONTENT.storyImage) + '"></div>' +
      '<div class="m-story__body">' +
        CONTENT.story.paragraphs.map(function (t) { return '<p>' + esc(t) + '</p>'; }).join('') +
        '<a class="rule-link" href="#/shop">VIEW COLLECTION</a>' +
      '</div>';
  }

  function mStoreView() {
    return '<div class="m-store__head">' +
        '<div class="eyebrow">STORE &amp; DELIVERY</div>' +
        '<h1>門市與配送</h1>' +
      '</div>' +
      '<div class="m-store__map">MAP PLACEHOLDER</div>' +
      '<div class="m-store__card">' +
        '<div class="m-store__cardHead">' +
          '<h4>' + esc(CONTENT.store.name) + '</h4>' +
          '<a class="m-store__nav" href="#" data-act="noop">導航 ›</a>' +
        '</div>' +
        '<div class="m-store__rows">' +
          '<div class="m-store__row"><span>ADDR</span><span>' + esc(CONTENT.store.address) + '</span></div>' +
          '<div class="m-store__row"><span>HOURS</span><span>' + esc(CONTENT.store.hours) + '</span></div>' +
          '<div class="m-store__row"><span>TEL</span><span class="m-store__tel">' + esc(CONTENT.store.tel) + '</span></div>' +
        '</div>' +
      '</div>' +
      '<div class="m-store__faq">' +
        '<div class="eyebrow eyebrow--muted">FAQ</div>' +
        accordion(CONTENT.faq, state.faq, 'toggleFaq') +
      '</div>';
  }

  function currentCanBuy() {
    var p = productBySlug(state.pslug);
    return !!p && Commerce.isSkuSellable(currentSku(p));
  }

  function mobilePage() {
    var route = state.route;
    var body, activeTab = '';

    switch (route) {
      case 'shop': body = mShopView(); activeTab = 'shop'; break;
      case 'product': body = mProductView(); activeTab = 'shop'; break;
      case 'cart': body = mCartView(); break;
      case 'favourites': body = mFavView(); activeTab = 'fav'; break;
      case 'search': body = mSearchView(); activeTab = 'shop'; break;
      case 'account': body = mAccountView(); activeTab = 'me'; break;
      case 'story': body = mStoryView(); activeTab = 'home'; break;
      case 'store': body = mStoreView(); activeTab = 'home'; break;
      default: body = mHomeView(); activeTab = 'home';
    }

    var showBack = ['product', 'shop', 'cart', 'story', 'store', 'search'].indexOf(route) >= 0;

    return '<div class="phone">' +
      '<div class="app-header">' +
        (showBack
          ? '<a class="app-back" href="#/" aria-label="返回">‹</a>'
          : '<span class="app-back app-back--ghost" aria-hidden="true"></span>') +
        '<span class="app-header__brand">' + esc(CONTENT.brand.name) + '</span>' +
        '<span class="app-actions">' +
          '<a class="app-search" href="#/search" aria-label="搜尋">⌕</a>' +
          '<a class="app-cart" href="#/cart" aria-label="購物袋">' + cartCount() + '</a>' +
        '</span>' +
      '</div>' +

      '<div class="app-body" data-scroll="app-body">' + body + '</div>' +

      (route === 'product'
        ? '<div class="m-buybar">' +
            '<div class="m-stepper">' +
              '<button data-act="decQty" aria-label="減少數量">−</button>' +
              '<span>' + state.qty + '</span>' +
              '<button data-act="incQty" aria-label="增加數量">＋</button>' +
            '</div>' +
            '<button class="btn-primary" data-act="addCurrent"' + (currentCanBuy() ? '' : ' disabled') + '>' +
              (currentCanBuy() ? '加入購物袋' : '已售完') + '</button>' +
          '</div>'
        : '') +

      '<div class="tabbar">' +
        '<div class="tabbar__row">' +
          TABS.map(function (t) {
            return '<a class="' + cls('tab', activeTab === t.k && 'is-on') + '" href="' + t.href + '">' +
              '<span class="tab__icon">' + t.icon + '</span>' +
              '<span class="tab__label">' + esc(t.label) + '</span>' +
            '</a>';
          }).join('') +
        '</div>' +
      '</div>' +
    '</div>';
  }

  /* ============================================================
     Overlays
     ============================================================ */

  function cartDrawer() {
    var lines = cartLines();
    var sub = subtotal();
    var fee = shipFee();

    return '<div class="drawer-root" role="dialog" aria-modal="true" aria-label="購物袋">' +
      '<button class="drawer-scrim" data-act="closeCart" aria-label="關閉購物袋"></button>' +
      '<div class="drawer">' +
        '<div class="drawer__head">' +
          '<span class="drawer__title">購物袋 (' + cartCount() + ')</span>' +
          '<a class="drawer__close" href="#" data-act="closeCart" aria-label="關閉">×</a>' +
        '</div>' +
        '<div class="drawer__body">' +
          lines.map(function (l) {
            return '<div class="drawer__line">' +
              '<div class="drawer__thumb" style="' + imgCss(l.img) + '"></div>' +
              '<div style="flex:1">' +
                '<div class="drawer__lineTop">' +
                  '<span class="drawer__name">' + esc(l.name) + '</span>' +
                  '<a class="drawer__remove" href="#" data-act="lineRemove" data-a="' + esc(l.key) + '">REMOVE</a>' +
                '</div>' +
                '<div class="drawer__meta">' + esc(l.meta) + '</div>' +
                '<div class="drawer__qtyRow">' +
                  '<div class="qty-sq">' +
                    '<button data-act="lineDec" data-a="' + esc(l.key) + '" aria-label="減少數量">−</button>' +
                    '<span>' + l.qty + '</span>' +
                    '<button data-act="lineInc" data-a="' + esc(l.key) + '" aria-label="增加數量">＋</button>' +
                  '</div>' +
                  '<span class="drawer__amt">' + esc(l.lineText) + '</span>' +
                '</div>' +
              '</div>' +
            '</div>';
          }).join('') +
          (lines.length === 0
            ? '<div class="empty-state">購物袋是空的<br>' +
              '<a class="rule-link" style="margin-top:16px" href="#/shop" data-act="closeCart">去看看商品</a></div>'
            : '') +
        '</div>' +
        '<div class="drawer__foot">' +
          '<div class="drawer__sub"><span>小計</span><span class="mono">' + esc(money(sub)) + '</span></div>' +
          '<div class="drawer__total"><span>合計</span><span class="mono">' + esc(money(sub + fee)) + '</span></div>' +
          '<button class="btn-primary" data-act="goCheckout">前往結帳</button>' +
        '</div>' +
      '</div>' +
    '</div>';
  }

  /* ============================================================
     Render
     ============================================================ */

  // Routes the phone UI doesn't define — fall back to the (responsive) web layout.
  var DESKTOP_ONLY = ['checkout', 'order-status', 'login', 'register', 'forgot', 'reset', 'account-orders', 'account-order', 'account-points'];

  function view() {
    var useMobile = state.mode === 'mobile' && DESKTOP_ONLY.indexOf(state.route) < 0;
    return (useMobile ? mobilePage() : desktopPage()) +
      (state.cartOpen ? cartDrawer() : '') +
      (state.toast ? '<div class="toast" role="status">' + esc(state.toast) + '</div>' : '');
  }

  function render() {
    if (!booted) return;
    // Preserve caret + scroll across the re-render.
    var active = document.activeElement;
    var focusKey = active && active.dataset ? active.dataset.k : null;
    var selStart = null, selEnd = null;
    if (focusKey && 'selectionStart' in active) {
      try { selStart = active.selectionStart; selEnd = active.selectionEnd; } catch (e) { /* unsupported type */ }
    }
    var scroller = app.querySelector('[data-scroll="app-body"]');
    var scrollTop = scroller ? scroller.scrollTop : 0;

    app.innerHTML = view();

    if (focusKey) {
      var el = app.querySelector('[data-k="' + focusKey + '"]');
      if (el) {
        el.focus();
        if (selStart != null) { try { el.setSelectionRange(selStart, selEnd); } catch (e) { /* noop */ } }
      }
    }
    var newScroller = app.querySelector('[data-scroll="app-body"]');
    if (newScroller && scrollTop) newScroller.scrollTop = scrollTop;
    if (state.route === 'search' && state.search.focus) {
      state.search.focus = false;
      var sq = app.querySelector('[data-k="sq"]');
      if (sq) sq.focus();
    }
  }

  /* ============================================================
     Order submission

     The site's async flow, now talking to the `ecommerce` platform's
     guest-checkout + payment endpoints instead of a local worker. See
     (See CLAUDE.md, "Async submit".)
     state.submit.key is generated when checkout is entered (resetCheckout())
     and doubles as the Idempotency-Key request header AND as the test for
     whether a response still belongs to the current attempt.
     ============================================================ */

  var FIELD_MESSAGES = {
    email: '請填寫正確的 email',
    name: '請填寫收件人',
    phone: '請填寫正確的手機號碼',
    addr: '請填寫完整地址',
    date: '請填寫希望到貨日'
  };

  var POINTER_FIELD = {
    '/email': 'email',
    '/shipping_address/recipient_name': 'name',
    '/shipping_address/phone': 'phone',
    '/shipping_address/line1': 'addr',
    '/requested_delivery_date': 'date'
  };

  function todayStr() {
    var d = new Date();
    var mm = ('0' + (d.getMonth() + 1)).slice(-2);
    var dd = ('0' + d.getDate()).slice(-2);
    return d.getFullYear() + '-' + mm + '-' + dd;
  }

  function submitOrder() {
    if (Commerce.cart.isEmpty()) {
      flash('購物袋是空的');
      go('#/shop');
      return;
    }

    var key = state.submit.key;
    state.submit.status = 'pending';
    state.submit.error = '';
    render();

    // No amounts are sent: the platform is sole authority for computing the price.
    Commerce.checkout.placeOrder({ key: key, form: state.form, shipId: state.ship }).then(function (r) {
      handleCheckoutResponse(key, r);
    });
  }

  function handleCheckoutResponse(key, r) {
    // The visitor may have already left checkout (or retried, minting a new
    // key) by the time this resolves. An expired response never touches the
    // screen or the route — except a created order, whose cart the commerce
    // layer has already cleared.
    var expired = key !== state.submit.key;

    if (r.kind === 'created') {
      if (expired) {
        flash('訂單已送出 · 單號 ' + r.order.id);
        return;
      }
      state.submit.order = r.order;

      // The access token can legitimately be absent even on success (docs §5):
      // saying "your order failed" here would be the actual lie.
      if (!r.token) {
        state.submit.paymentIssue = 'no-token';
        state.submit.status = 'idle';
        state.done = true;
        render();
        window.scrollTo(0, 0);
        return;
      }

      initiatePayment(key, r.token);
      return;
    }

    if (expired) return;
    handleCheckoutError(r);
  }

  function initiatePayment(key, token) {
    Commerce.checkout.startPayment(token).then(function (res) {
      var expired = key !== state.submit.key;

      if (res.kind !== 'failed') {
        if (expired) { flash('訂單已送出，請至付款頁完成付款'); return; }
        state.submit.status = 'redirecting';
        render();
        Commerce.checkout.redirectToPayment(res);
        return;
      }

      if (expired) return;
      state.submit.paymentIssue = 'init-failed';
      state.submit.status = 'idle';
      state.done = true;
      render();
      window.scrollTo(0, 0);
    });
  }

  // A 422 pointing at /items/N or /cart means the server rejected a line
  // (sold out, deactivated, unknown SKU). Re-read the catalogue, let the
  // cart store drop what can't be bought, and tell the visitor plainly.
  function recoverFromCartRejection() {
    state.submit.status = 'idle';
    state.submit.error = '';
    Commerce.loadCatalog().then(function (r) {
      var rc = { removed: 0, soldOut: 0 };
      if (r.ok) {
        state.catalog.products = r.products;
        state.catalog.shippingMethods = r.shippingMethods;
        state.catalog.categories = r.categories;
        state.catalog.featuredSlugs = r.featuredSlugs;
        state.catalog.status = 'ready';
        rc = Commerce.cart.reconcile(r.products);
      }
      if (Commerce.cart.isEmpty()) {
        flash('購物袋中的商品已售完或下架，請重新挑選');
        go('#/shop');
        return;
      }
      state.step = 2;
      state.submit.status = 'error';
      state.submit.error = (rc.soldOut || rc.removed)
        ? '部分商品已售完或下架，已從購物袋移除，請確認後重新送出'
        : '部分商品庫存不足，已更新購物袋數量，請確認後重新送出';
      render();
    });
  }

  function handleCheckoutError(r) {
    var status = r.status, code = r.code, details = r.details || [];

    if (status === 422 && code === 'validation_failed' && details.length) {
      state.submit.status = 'idle';
      state.submit.error = '';
      var handledField = false, sendToShop = false, sendToShip = false;

      details.forEach(function (d) {
        var f = POINTER_FIELD[d.pointer];
        if (f) {
          state.errors[f] = FIELD_MESSAGES[f] || d.message || '請確認這個欄位';
          state.step = (f === 'date') ? 1 : 0;
          handledField = true;
        } else if (d.pointer === '/shipping_method_id') {
          sendToShip = true;
        } else if (d.pointer === '/cart' || /^\/items\//.test(d.pointer)) {
          sendToShop = true;
        }
      });

      if (sendToShop) { recoverFromCartRejection(); return; }
      if (sendToShip) { state.step = 1; flash('請重新選擇配送方式'); }
      if (!handledField && !sendToShip) state.submit.error = r.message || '請確認輸入內容';
      render();
      return;
    }

    if (status === 422 && code === 'checkout_unavailable') {
      state.submit.status = 'error';
      state.submit.error = '目前無法為此帳號完成結帳，請與我們聯繫';
      render();
      return;
    }

    if (status === 429) {
      state.submit.status = 'error';
      state.submit.error = '請求過於頻繁，請稍後再試';
      render();
      return;
    }

    // 404 unknown_publishable_key, 500/503, network failure, timeout: unknown
    // or configuration-level failure, retryable from the visitor's POV.
    state.submit.status = 'error';
    state.submit.error = '訂單送出失敗，請檢查網路連線後重試';
    render();
  }

  function loadOrderStatus() {
    state.orderStatus = { status: 'loading', order: null, error: '' };
    Commerce.checkout.loadOrderStatus().then(function (r) {
      if (state.route !== 'order-status') return; // visitor moved on — don't fight the current screen
      if (r.ok) {
        state.orderStatus = { status: 'ready', order: r.order, error: '' };
      } else if (r.reason === 'no_token') {
        state.orderStatus = {
          status: 'error', order: null,
          error: '找不到這筆訂單的存取資訊。若要查詢歷史訂單，請以下單時填寫的 email 註冊會員。'
        };
      } else {
        state.orderStatus = { status: 'error', order: null, error: r.error };
      }
      render();
    });
  }

  /* ============================================================
     Actions
     ============================================================ */

  var actions = {
    // Search page (v0.7.0). Every change builds the new address from the current criteria and navigates there; applyHash() reads it back.
    searchSubmit: function () { navSearch(function () {}); },
    sCat: function (slug) { navSearch(function (c) { c.cat = slug || ''; }); },
    sSort: function (v) { navSearch(function (c) { c.sort = v; }); },
    sStock: function () { navSearch(function (c) { c.stock = !c.stock; }); },
    sOpt: function (o) {
      navSearch(function (c) {
        var kv = validOpt(o || '');
        if (!kv) return;
        if (c.opts.indexOf(o) >= 0) { c.opts = c.opts.filter(function (x) { return x !== o; }); return; }
        c.opts = c.opts.filter(function (x) { var y = validOpt(x); return y && y[0] !== kv[0]; });
        if (c.opts.length < 4) c.opts.push(o);
      });
    },
    sPrice: function () {
      var s = state.search, lo = String(s.minDraft).trim(), hi = String(s.maxDraft).trim();
      if ((lo && !/^\d{1,9}$/.test(lo)) || (hi && !/^\d{1,9}$/.test(hi))) { s.priceError = '價格請輸入整數'; render(); return; }
      if (lo && hi && Number(lo) > Number(hi)) { s.priceError = '最低價不能高於最高價'; render(); return; }
      navSearch(function (c) { c.min = digitsOrEmpty(lo); c.max = digitsOrEmpty(hi); });
    },
    sClear: function () { navSearch(function (c) { c.cat = ''; c.sort = 'default'; c.stock = false; c.min = ''; c.max = ''; c.opts = []; }); },
    sPage: function (n) { var pg = Number(n); if (pg >= 1) navSearch(function (c) { c.page = pg; }); },
    sRetry: function () { applyHash(); render(); },
    sToggleFilters: function () { state.search.filtersOpen = !state.search.filtersOpen; render(); },

    openCart: function () { state.cartOpen = true; render(); },
    closeCart: function () { state.cartOpen = false; render(); },

    // Dead links that exist for visual affordance only (e.g. mStoreView's
    // "導航 ›"). A plain `href="#"` with no data-act would slip past the
    // click delegate's preventDefault check and blank out the hash/route —
    // this gives it something to bind to instead.
    noop: function () {},

    // The href does the navigating; this re-renders when the hash is unchanged.
    pickCat: function () { render(); },

    setSort: function (s) { state.sort = s; render(); },
    setOpt: function (ref) {
      var p = productBySlug(state.pslug), ij = String(ref).split('.');
      if (!p || ij.length !== 2) return;
      chooseOption(p, parseInt(ij[0], 10), parseInt(ij[1], 10));
      render();
    },
    setPImg: function (i) { state.pImg = parseInt(i, 10) || 0; render(); },
    setShip: function (id) { state.ship = parseInt(id, 10); render(); },

    incQty: function () { state.qty += 1; render(); },
    decQty: function () { state.qty = Math.max(1, state.qty - 1); render(); },

    toggleFaq: function (i) { i = +i; state.faq = state.faq === i ? null : i; render(); },
    togglePInfo: function (i) { i = +i; state.pinfo = state.pinfo === i ? null : i; render(); },

    fav: function (id) {
      id = parseInt(id, 10);
      var i = state.fav.indexOf(id);
      if (i >= 0) state.fav.splice(i, 1); else state.fav.push(id);
      render();
    },

    quickAdd: function (slug) {
      var p = productBySlug(slug);
      if (!p) return;
      // A product whose choice is more than a size goes to its page: a silent default colour would be a guess.
      var axs = Commerce.variants.axes(p, {});
      if (axs.length > 1 || (axs.length === 1 && axs[0].key !== 'size')) { go(productHref(p)); return; }
      var sku = Commerce.variants.resolve(p, Commerce.variants.defaultSelection(p)).sku;
      if (!sku || !Commerce.isSkuSellable(sku)) { flash('這項商品目前已售完'); return; }
      addToCart(p, 1, sku, '');
      render();
    },

    addCurrent: function () {
      var p = productBySlug(state.pslug);
      if (!p) return;
      var added = addToCart(p, state.qty, currentSku(p), state.msg);
      state.cartOpen = added && state.mode === 'desktop';
      render();
    },

    lineInc: function (key) { Commerce.cart.inc(key); render(); },
    lineDec: function (key) { Commerce.cart.dec(key); render(); },
    lineRemove: function (key) { Commerce.cart.remove(key); render(); },

    goCheckout: function () {
      if (Commerce.cart.isEmpty()) { flash('購物袋是空的'); return; }
      // applyHash() resets the flow on entering checkout — same path as a
      // direct #/checkout URL, so both starts land in the same state.
      go('#/checkout');
    },

    prevStep: function () {
      if (submitLocked()) return;
      if (state.step === 0) { go('#/shop'); return; }
      state.step -= 1;
      state.errors = {};
      render();
    },

    nextStep: function () {
      if (submitLocked()) return;
      var f = state.form, er = {};

      if (state.step === 0) {
        if (!/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(f.email)) er.email = FIELD_MESSAGES.email;
        if (!f.name.trim()) er.name = FIELD_MESSAGES.name;
        if (!/^09\d{8}$/.test(f.phone.replace(/[\s-]/g, ''))) er.phone = FIELD_MESSAGES.phone;
        if (f.addr.trim().length < 6) er.addr = FIELD_MESSAGES.addr;
      }

      if (state.step === 1) {
        if (state.catalog.status === 'ready' && state.catalog.shippingMethods.length && state.ship == null) {
          flash('請選擇配送方式');
          return;
        }
        if (!f.date) er.date = FIELD_MESSAGES.date;
        else if (!/^\d{4}-\d{2}-\d{2}$/.test(f.date)) er.date = '日期格式不正確';
        else if (f.date < todayStr()) er.date = '到貨日不能是過去的日期';
      }

      state.errors = er;
      if (Object.keys(er).length) { render(); return; }

      if (state.step < 2) { state.step += 1; render(); return; }

      submitOrder();
    },

    /* ---- customer account (v0.6.0) ---- */

    doLogin: function () {
      var a = state.auth;
      if (a.status === 'pending') return;
      var er = {};
      if (!EMAIL_RE.test(a.email.trim())) er.email = '請輸入正確的 email';
      if (!a.password) er.password = '請輸入密碼';
      a.errors = er; a.error = ''; a.notice = '';
      if (Object.keys(er).length) { render(); return; }
      a.status = 'pending';
      Commerce.member.login({ email: a.email.trim(), password: a.password, remember: a.remember }).then(finishAuth);
      a.password = '';   // the core has the value now; nothing here keeps it
      render();
    },

    doRegister: function () {
      var a = state.auth;
      if (a.status === 'pending') return;
      var er = {};
      if (!EMAIL_RE.test(a.email.trim())) er.email = '請輸入正確的 email';
      if (a.password.length < 8) er.password = '密碼至少 8 個字元';
      else if (a.password !== a.password2) er.password2 = '兩次輸入的密碼不一致';
      a.errors = er; a.error = ''; a.notice = '';
      if (Object.keys(er).length) { render(); return; }
      a.status = 'pending';
      Commerce.member.register({ email: a.email.trim(), password: a.password, remember: a.remember }).then(finishAuth);
      a.password = ''; a.password2 = '';
      render();
    },

    doForgot: function () {
      var r = state.reset;
      if (r.status === 'pending') return;
      if (!EMAIL_RE.test(r.email.trim())) { r.error = '請輸入正確的 email'; render(); return; }
      r.status = 'pending'; r.error = '';
      Commerce.member.requestPasswordReset(r.email.trim()).then(function (res) {
        r.status = 'idle';
        if (res.ok) { r.sent = true; r.email = ''; }
        else if (res.reason === 'unavailable') r.unavailable = true;   // no reset on this platform yet: the link to this screen disappears
        else r.error = res.reason === 'rate_limited' ? '嘗試次數過多，請稍後再試' : (res.reason === 'offline' ? '網路連線失敗，請稍後再試' : '請輸入正確的 email');
        render();
      });
      render();
    },

    doReset: function () {
      var r = state.reset;
      if (r.status === 'pending') return;
      if (r.password.length < 8) { r.error = '密碼至少 8 個字元'; render(); return; }
      if (r.password !== r.password2) { r.error = '兩次輸入的密碼不一致'; render(); return; }
      r.status = 'pending'; r.error = '';
      Commerce.member.completePasswordReset({ token: r.token, password: r.password }).then(function (res) {
        r.status = 'idle';
        if (res.ok) {
          r.token = '';
          if (res.signedIn) { go('#/account'); return; }
          state.auth.notice = '密碼已更新，請用新密碼登入。';
          go('#/login');
          return;
        }
        r.error = res.reason === 'invalid_token' ? '這個重設連結已失效或已使用，請重新申請。'
          : res.reason === 'weak_password' ? '密碼至少 8 個字元'
          : res.reason === 'rate_limited' ? '嘗試次數過多，請稍後再試'
          : res.reason === 'offline' ? '網路連線失敗，請稍後再試'
          : '目前無法重設密碼，請聯絡我們協助。';
        if (res.reason === 'unavailable') r.unavailable = true;
        render();
      });
      r.password = ''; r.password2 = '';
      render();
    },

    doLogout: function () {
      state.leaving = true;
      Commerce.member.logout().then(function () {
        state.leaving = false;
        go('#/');
        flash('已登出');
      });
    },

    loginFromCheckout: function () { state.returnTo = '#/checkout'; },

    ordersPage: function (n) { n = parseInt(n, 10); if (n >= 1) loadOrdersList(n); render(); },
    pointsPage: function (n) { n = parseInt(n, 10); if (n >= 1) loadPoints(n); render(); },

    rebuy: function () {
      var d = state.acct.order;
      if (d.status !== 'ready') return;
      if (state.catalog.status !== 'ready') { d.notice = ['商品資料還在載入，請稍後再試。']; render(); return; }
      d.notice = rebuyNotice(Commerce.cart.addFromOrder(d.order, state.catalog.products));
      render();
    },

    payOrder: function (id) {
      var d = state.acct.order;
      if (d.busy) return;
      d.busy = true; d.notice = '';
      render();
      Commerce.member.startPayment(id).then(function (r) {
        if (r.kind === 'failed') {
          d.busy = false; d.notice = ['暫時無法建立付款連結，請稍後再試，或與我們聯繫。'];
          render();
          return;
        }
        Commerce.checkout.redirectToPayment(r);   // leaves the page
      });
    },

    retryCatalog: function () { loadCatalog(); render(); },

    subscribe: function () {
      var ok = /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(state.email);
      state.emailOk = ok;
      state.emailMsg = ok ? CONTENT.newsletter.success : '請輸入有效的 email';
      if (ok) state.email = '';
      render();
    }
  };

  /* ============================================================
     Wiring
     ============================================================ */

  app.addEventListener('click', function (e) {
    var el = e.target.closest('[data-act]');
    if (!el) return;

    var act = el.dataset.act;
    if (act.indexOf('input:') === 0) return; // inputs handled below

    var fn = actions[act];
    if (!fn) return;

    // Let real links navigate; swallow the click for "#" placeholders and buttons.
    var href = el.getAttribute('href');
    var isRealLink = href && href !== '#';
    if (!isRealLink) e.preventDefault();

    fn(el.dataset.a);
  });

  // Forms are handled here (the core cancels every native submit, so Enter in a password field can never put it in the address bar).
  app.addEventListener('submit', function (e) {
    e.preventDefault();
    var f = e.target && e.target.closest ? e.target.closest('[data-submit]') : null;
    var fn = f && actions[f.dataset.submit];
    if (fn) fn();
  });

  app.addEventListener('input', function (e) {
    var el = e.target.closest('[data-act]');
    if (!el) return;
    var parts = el.dataset.act.split(':');
    if (parts[0] !== 'input') return;

    var val = el.type === 'checkbox' ? el.checked : el.value;

    if (parts[1] === 'form') {
      state.form[parts[2]] = val;
      if (state.errors[parts[2]]) { delete state.errors[parts[2]]; render(); }
      return; // no re-render needed while typing
    }

    if (parts[1] === 'auth' || parts[1] === 'reset') {
      var scope = state[parts[1]];
      scope[parts[2]] = val;
      if (scope.errors && scope.errors[parts[2]]) { delete scope.errors[parts[2]]; render(); }
      return;
    }

    // Search page: typing changes the draft only; 300 ms after the last key the results follow (the box itself is never redrawn).
    if (parts[1] === 'sq') {
      state.search.q = plainText(val, 100);
      if (searchTimer) clearTimeout(searchTimer);
      searchTimer = setTimeout(commitSearchDraft, SEARCH_DEBOUNCE);
      return;
    }
    if (parts[1] === 'smin' || parts[1] === 'smax') {
      state.search[parts[1] === 'smin' ? 'minDraft' : 'maxDraft'] = String(val);
      return;
    }

    if (parts[1] === 'email') { state.email = val; return; }
    if (parts[1] === 'msg') { state.msg = val; return; }
  });

  window.addEventListener('hashchange', function () { applyHash(); render(); });

  window.addEventListener('resize', function () {
    // The layout follows the viewport, and nothing else can pin it.
    var next = window.innerWidth < MOBILE_BP ? 'mobile' : 'desktop';
    if (next === state.mode) return;
    state.mode = next;
    render();
  });

  /* ---------- Boot ---------- */

  document.documentElement.style.setProperty('--accent', CONFIG.accent);
  resetAcctData();
  loadCatalog();

  // Customer session: member.js restores it (one refresh) at load; the screens follow status changes.
  Commerce.member.onChange(onMemberChange);
  Commerce.member.ready().then(function (st) {
    state.acct.ready = true; state.acct.signedIn = st.signedIn; state.acct.email = st.email;
    if (st.signedIn) state.form.email = st.email;
    acctRouteEffects();
    render();
  });

  // Content changes after boot (a slow first response, a revalidation, a preview) swap the copy and repaint.
  Commerce.content.onChange(function () { applyPlatformContent(); render(); });

  // First paint: wait for the content request, but at most CONTENT_BUDGET_MS, so the defaults are not shown and then
  // replaced when the network is healthy, and a dead API never blocks the page.
  function boot() {
    if (booted) return;
    booted = true;
    applyPlatformContent(); // never throws (falls back to the defaults)
    // A visitor bounced back from an off-site payment page with no more
    // specific return target lands here with a stored order-access token —
    // route them to the order-status check rather than the homepage.
    if (!location.hash) location.replace(Commerce.checkout.getOrderToken() ? '#/order-status' : '#/');
    applyHash();
    render();
  }
  Promise.race([
    Commerce.content.ready(CONTENT_KEYS),
    new Promise(function (resolve) { setTimeout(resolve, CONTENT_BUDGET_MS); })
  ]).then(boot, boot);
})();
