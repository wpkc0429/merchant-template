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
   Content values only ever enter the page through esc() (text), never as HTML. The one exception is the text of the policy pages
   (legal-privacy, legal-returns, legal-delivery): formatted text, put on the page by ShopCommerce.content.richText().

   Product/SKU/shipping/category/image data comes from the `ecommerce`
   platform's public storefront API at runtime — a network dependency, not a
   build dependency; the site ships as-is with no bundler and no package.json.
   ============================================================ */
(function () {
  'use strict';

  /* ---------- Layers ---------- */

  var Commerce = window.ShopCommerce;   // locked commerce layer (public/commerce/)
  var DEFAULTS = window.SHOP_CONTENT;   // default copy and design constants (content.js)
  var PAY = DEFAULTS.orderPage;         // what the order pages say about paying and refunds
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
    { k: 'home', icon: 'home', label: '首頁', href: '#/' },
    { k: 'shop', icon: 'grid', label: '探索', href: '#/shop' },
    { k: 'fav', icon: 'heart', label: '收藏', href: '#/favourites' },
    { k: 'me', icon: 'user', label: '我的', href: '#/account' }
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
    pageNote: '',   // stays until it is closed: the outcome of a cancel or an order whose page was left meanwhile
    pageNoteTo: null,   // { href, label }: a link in it
    // Search page (v0.7.0): the criteria come from the hash (#/search?q=...); q is also the text being typed.
    search: { q: '', cat: '', sort: 'default', stock: false, min: '', max: '', opts: [], page: 1, status: 'idle', products: [], total: 0, error: '', fallback: false, waitCatalog: false, filtersOpen: false, minDraft: '', maxDraft: '', priceError: '', focus: false },
    email: '',
    emailMsg: '',
    emailOk: false,
    form: newForm(),
    errors: {},
    // status: idle | pending | redirecting | error. `key` doubles as the
    // Idempotency-Key sent with guest checkout AND as the test for whether
    // an in-flight response still belongs to the current checkout attempt
    // (see handleCheckoutResponse). `order` holds the server's authoritative
    // amounts once an order exists, for the confirmation screen.
    // `paymentIssue`: '' | 'no-token' | 'init-failed' — see initiatePayment().
    // `token` is that order's own access token (memory only): the confirm screen pays with it, whatever is stored by then.
    // `shown` is the total that was on the screen when the order was sent.
    submit: { status: 'idle', key: '', error: '', order: null, token: '', paymentIssue: '', shown: null },
    bagNotes: [],     // what the site changed in the bag, until the visitor has read it (noteChanges)
    noteEdit: null,   // { key, text, error }: the line of the bag whose note is being changed
    paying: '',   // '' | 'busy' | 'failed': opening the payment page for an order that already exists
    // Catalog: products + shipping methods sourced from the platform API.
    // status: idle | loading | ready | error. Fetched once at boot — see
    // loadCatalog().
    hero: { i: 0, stop: false },   // the opening of the home page: which product, stopped by the visitor
    catalog: { status: 'idle', products: [], shippingMethods: [], categories: [], featuredSlugs: [], error: '' },
    // Populated by loadOrderStatus() for the #/order-status route.
    orderStatus: { status: 'idle', order: null, error: '' },
    // Customer account (v0.6.0): the session itself lives in ShopCommerce.member; this is only what the screens show.
    acct: { ready: false, signedIn: false, email: '', profile: null, recent: null, list: null, order: null, points: null },
    auth: { email: '', password: '', password2: '', remember: false, status: 'idle', error: '', errors: {}, notice: '' },
    reset: { email: '', token: '', password: '', password2: '', status: 'idle', error: '', sent: false, unavailable: false },
    verify: { status: 'idle', email: '', sending: false, note: '', error: '' },   // #/verify-email and the notice on the account page
    addr: null,       // address book, see resetAddr()
    addrPick: '',     // checkout: id of the saved address in the form ('' = typed by hand)
    addrFilled: false,   // a saved address was put in the checkout form: it goes when the member signs out
    legal: '',        // #/legal/<at>: which policy page
    legalFrom: '',    // while one is open: the route it was opened from (see LEGAL_BACK), which goes on as if it had not been left
    legalBack: '',    // and which page was opened first: its link in the checkout gets the focus on the way back
    legalBusy: false, // 重新載入 was pressed
    returnTo: '',     // where to go after signing in (only #/account... or #/checkout)
    // The platform shows this member nothing before the mailbox is verified (status().needsVerification). Off on every other platform.
    // from: the page to go back to afterwards, when the customer left it to verify.
    mailbox: { on: false, from: '', busy: false, note: '' },
    forgotOk: false,   // 忘記密碼 opened from the verification page, also while somebody is signed in
    leaving: false,   // a sign-out is in progress (do not remember the page as a return target)
    orderId: ''
  };

  function newForm() { return { email: '', name: '', phone: '', addr: '', date: '', promo: '' }; }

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
  // The last three are the policy pages (LEGAL): documents of the platform's `page` type, not in the schema and without a default.
  var CONTENT_KEYS = ['global', 'home', 'story', 'faq', 'product-info', 'legal-privacy', 'legal-returns', 'legal-delivery'];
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

  // A sentence that stays on every page until it is closed.
  function tell(text, to) {
    state.pageNote = text; state.pageNoteTo = to || null;
    render();
    bkAnnounce(unsureSay(text));
  }

  function untell(text) {
    if (text && state.pageNote === text) { state.pageNote = ''; state.pageNoteTo = null; }
  }

  // Gone after two seconds: only for the answer to a press on the same screen, or for what the page or the bag says as well. Anything else
  // the visitor has to know is said with tell() or on the page.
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
        checkShip();
        if (state.ship == null && !state.errors.ship && state.catalog.shippingMethods.length) {
          state.ship = state.catalog.shippingMethods[0].id;
          syncPicked();
        }
        // Drop cart lines that don't belong to this catalogue (stale / other shop / sold out).
        if (state.route === 'search' && state.search.waitCatalog) runSearch();
        var rc = Commerce.cart.reconcile(r.products);
        noteChanges(rc);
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
        '<br><a class="rule-link" href="#" data-act="retryCatalog">重新載入</a></div>';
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

  /* What the site itself changed in the bag (a price, a quantity, a product that is gone) stays on the bag and the checkout until the
     visitor has read it. A second change of the same line joins the first: the visitor compares with what they last saw. */
  function noteChanges(rc) {
    var list = rc && rc.changes || [];
    if (!list.length) return;
    list.forEach(function (c) {
      var was = find(state.bagNotes, function (n) { return n.key === c.key && !n.removed; });
      function join(k) { var a = was && was[k], b = c[k]; return a && b ? { from: a.from, to: b.to } : b || a || null; }
      var n = { key: c.key, name: c.name + (c.variant ? '（' + c.variant + '）' : ''), removed: c.removed, qty: join('qty'), price: join('price') };
      state.bagNotes = state.bagNotes.filter(function (x) { return x !== was; }).concat(n);
    });
    if (bagNoteTexts().length) bkAnnounce('購物袋有變動。' + bagNoteTexts().join(''));
  }
  function bagNoteTexts() {
    return state.bagNotes.reduce(function (out, n) {
      var name = '「' + n.name + '」';
      if (n.draft) return out.concat('「' + n.draft + '」剛才在另一個分頁改過或移除，你還沒儲存的' + CONTENT.noteLabel + '沒有保留。');
      if (n.other) return submitLocked() ? out : out.concat('購物袋剛才在另一個分頁改過，請再確認內容與金額。');
      if (n.removed) return out.concat(name + '已售完或下架，已從購物袋移除。');
      if (n.price && n.price.from !== n.price.to && CONFIG.showPrices) out.push(name + '的價格從 ' + money(n.price.from) + ' 改為 ' + money(n.price.to) + '。');
      if (n.qty && n.qty.from !== n.qty.to) out.push(name + '庫存不足，數量從 ' + n.qty.from + ' 改為 ' + n.qty.to + '。');
      return out;
    }, []);
  }
  function bagNote() {
    var list = bagNoteTexts();
    return !list.length ? '' : '<div class="auth-notice bag-note" tabindex="-1" data-bag-note><strong>購物袋有變動</strong><ul>' +
      list.map(function (t) { return '<li>' + esc(t) + '</li>'; }).join('') + '</ul><button type="button" class="rule-link" data-act="bagNoteOk">知道了</button></div>';
  }
  // The bag as text, to see whether it is another one: what an order is made of, and with prices also what the visitor reads.
  function bagSig(prices) {
    return JSON.stringify(Commerce.cart.lines().map(function (l) { return [l.skuId, l.msg, l.qty].concat(prices ? l.unitPrice : []); }));
  }
  var drawnBag = null;   // the bag on the screen, see render()
  // Another tab changed the bag. Only the checkout says so: there somebody may be about to send what they read a minute ago. While an order
  // is on its way it is said with the answer. Other news about a line (its stock) is only drawn.
  function bagElsewhere() {
    var other = inCheckout() && !state.done && !Commerce.cart.isEmpty() &&
      drawnBag !== null && drawnBag !== bagSig(true) && !find(state.bagNotes, function (n) { return n.other; });
    if (other) state.bagNotes = state.bagNotes.concat({ other: true });
    if (dropLostEdit() || (other && !submitLocked())) bkAnnounce(bagNoteTexts().join(''));
    render();
  }
  // The line whose note is being changed is not in the bag any more: the text goes with it, or it would open again on a later line like it.
  function dropLostEdit() {
    var e = state.noteEdit;
    if (!e || find(Commerce.cart.lines(), function (l) { return l.key === e.key; })) return false;
    state.noteEdit = null;
    if (!find(state.bagNotes, function (n) { return n.key === e.key && n.removed; })) state.bagNotes = state.bagNotes.concat({ draft: e.name });
    return true;
  }

  // The note of a line in the bag: the text with a way to change it, or the field to do so. i = its place in the bag.
  function lineNote(l, i, css) {
    var e = state.noteEdit;
    if (!e || e.key !== l.key) {
      return !l.note ? '' : '<div class="' + css + '">' + esc(l.note) + '</div>' +
        '<button type="button" class="rule-link line-note__edit" data-act="noteEdit" data-a="' + esc(l.key) + '" data-k="line-note-' + i + '"' + (orderOnWay() ? ' disabled' : '') + ' aria-label="修改 ' + esc(l.name) + ' 的' + esc(CONTENT.noteLabel) + '">修改' + esc(CONTENT.noteLabel) + '</button>';
    }
    return '<div class="line-note"><textarea class="card-msg" data-k="line-note" data-act="input:linenote" maxlength="' + NOTE_MAX + '" aria-label="' + esc(l.name) + ' 的' + esc(CONTENT.noteLabel) + '"' +
        (e.error ? ' aria-invalid="true" aria-describedby="line-note-error"' : '') + '>' + esc(e.text) + '</textarea>' +
      (e.error ? '<p class="field-error" id="line-note-error" role="alert">' + esc(e.error) + '</p>' : '') +
      '<div class="line-note__acts"><button type="button" class="rule-link" data-act="noteSave">儲存</button><button type="button" class="rule-link" data-act="noteCancel">取消</button></div></div>';
  }

  function cartLines() {
    return Commerce.cart.lines().map(function (l) {
      return {
        key: l.key,
        name: l.name,
        img: l.img,
        qty: l.qty,
        full: typeof l.max === 'number' && l.qty >= l.max,   // no more in stock
        meta: (lineOptions(l) ? lineOptions(l) + ' · ' : '') + money(l.unitPrice),
        note: l.msg ? CONTENT.noteLabel + '：' + l.msg : '',   // what the shopper wrote on the product page
        lineText: money(l.unitPrice * l.qty)
      };
    });
  }

  function subtotal() { return Commerce.cart.subtotal(); }

  function shipObj() {
    if (state.ship == null) return null;
    return find(state.catalog.shippingMethods, function (s) { return s.id === state.ship; });
  }

  // Before the checkout the fee is that of one of several ways: say which.
  function shipName() { var s = shipObj(); return s && state.catalog.shippingMethods.length > 1 ? '（' + esc(s.name) + '）' : ''; }

  function shipFee() {
    if (Commerce.cart.isEmpty()) return 0;
    var s = shipObj();
    return s ? s.flat_rate : 0;
  }

  // The fee is known only once the delivery methods are loaded and one of them is chosen (or the site truly has none). Until then no
  // order may be sent: it would be made without a delivery method, at a price nobody saw.
  function feeKnown() {
    return state.catalog.status === 'ready' && (!state.catalog.shippingMethods.length || !!shipObj());
  }
  function feeText() {
    if (state.catalog.status === 'error') return '還不知道';
    if (state.catalog.status !== 'ready') return '讀取中…';
    if (!feeKnown()) return '請先選擇配送方式';
    return shipFee() ? money(shipFee()) : '免運';
  }
  function totalLabel(estimated) { return feeKnown() ? '合計' + (estimated ? '（預估）' : '') : '合計（未含運費）'; }

  // On the checkout, or reading a policy page that was opened from it: the checkout goes on behind that page.
  function inCheckout() { return state.route === 'checkout' || state.legalFrom === 'checkout'; }

  // The chosen delivery is not in the list that was just read: ask again, never send an id the site no longer has.
  function checkShip() {
    if (state.ship == null || shipObj()) return;
    state.ship = null;
    if (inCheckout()) state.errors.ship = '請重新選擇配送方式';
  }

  // The platform's limit for what is written on a product (characters there; the field's own maxlength is never looser).
  var NOTE_MAX = 500;
  function noteTooLong(l) { return '「' + ((l && l.name) || '商品') + '」的' + CONTENT.noteLabel + '超過 ' + NOTE_MAX + ' 字。請打開購物袋把它改短，再重新送出。'; }

  /* ---------- Routing ---------- */

  // An order that was sent and has no clear answer yet stays open in the core (checkout.attempt()), also over a reload and in the other
  // tabs. Entering checkout again goes on with its key, so sending the same order again gets the first one back and never makes a second.
  var UNSURE = '還不確定剛才的訂單有沒有成立。', SAME_AGAIN = '內容不變再送出一次，不會變成兩筆訂單。', TRY_LEFT = UNSURE + '請回到結帳，' + SAME_AGAIN;
  var LOOK_FIRST = UNSURE + '請先查看 email 信箱或會員中心的訂單，確定沒有成立再重新下單。';
  // What the order without an answer was made of, by its key: "send the same again" is no advice once the bag is another one.
  var MOVED = UNSURE + '購物袋的內容和剛才送出的不一樣了，請先查看 email 信箱或會員中心的訂單，確定沒有成立再重新下單。';
  var sentBag = { key: '', sig: '' };
  function unsureSay(text) { return (text === TRY_LEFT || text === UNSURE + SAME_AGAIN) && sentBag.key && sentBag.key === unsureKey && sentBag.sig !== bagSig() ? MOVED : text; }
  var sending = 0;   // orders on their way, also when the checkout was left meanwhile
  function orderOnWay() { return submitLocked() || sending > 0; }
  var MADE_THERE = '你在另一個分頁送出的訂單已經成立。', NEW_HERE = '在這裡送出，會是另一筆新訂單。', MAYBE_THERE = '你可能已經在另一個分頁送出訂單。';

  // The key of an order that has no clear answer, as far as this page knows. The core can end that attempt without telling what became of the
  // order: this page was frozen (back/forward cache) while another tab got its answer. Checkout then has another key, and says once where to look.
  var unsureKey = '', unsureLost = false;   // lost: the core does not know it any more
  function forgetUnsure() { unsureKey = ''; unsureLost = false; }

  // Entering checkout starts clean: no leftover submit/done/error state, and a
  // fresh idempotency key unless an order is still open (see above). Contact
  // fields are NOT touched here — see applyHash().
  function resetCheckout() {
    var t = Commerce.checkout.attempt(), open = t.maybe && !t.busy, look = unsureKey && unsureKey !== t.key;
    state.done = false;
    state.errors = {};
    state.submit = { status: t.busy ? 'pending' : 'idle', key: t.key,
      error: look ? LOOK_FIRST : open ? UNSURE + SAME_AGAIN : '', order: null, token: '', paymentIssue: '' };
    if (look && state.route !== 'checkout') return;   // on a policy page nobody has read it yet
    if (open) { unsureKey = t.key; unsureLost = false; }
    else if (!t.busy) forgetUnsure();
    if (state.pageNote === TRY_LEFT || (look && state.pageNote === LOOK_FIRST)) { state.pageNote = ''; state.pageNoteTo = null; }   // the page says it now
  }

  // The order without an answer was made after all, in another tab: nothing here may go on with its key, or call it uncertain.
  function madeElsewhere() {
    if (unsureKey && !unsureLost && !Commerce.checkout.attempt(unsureKey).maybe) forgetUnsure();   // that order is known now
    if (state.pageNote === TRY_LEFT) { state.pageNote = ''; state.pageNoteTo = null; }
    if (state.submit.key && !state.done && !submitLocked() && !Commerce.checkout.attempt(state.submit.key).maybe) {
      resetCheckout();
      state.submit.error = MADE_THERE + (Commerce.cart.isEmpty() ? '' : NEW_HERE);   // the bag follows the other tab: what was ordered there is gone here too
      bkAnnounce(state.submit.error);
    }
    render();
  }

  var bkFrag = '';

  function applyHash() {
    var raw = location.hash.replace(/^#\/?/, '');
    var qmark = raw.indexOf('?'), query = qmark >= 0 ? raw.slice(qmark + 1) : '';
    if (qmark >= 0) raw = raw.slice(0, qmark);
    var parts = raw.split('/').filter(Boolean).map(function (s) {
      try { return decodeURIComponent(s); } catch (e) { return s; }
    });
    var seg = parts[0] || 'home';
    var prevRoute = state.route, prevSlug = state.pslug, prevLegal = state.legal, asked = state.verify.status === 'password';

    if (seg === 'shop') {
      state.route = 'shop';
      state.cat = parts[1] || '';
    } else if (seg === 'product') {
      state.route = 'product';
      state.pslug = parts[1] || '';
    } else if (['checkout', 'story', 'store', 'cart', 'favourites', 'order-status'].indexOf(seg) >= 0) {
      state.route = seg;
    } else if (seg === 'legal') {
      state.route = 'legal';
      state.legal = parts[1] || '';
    } else if (seg === 'search') {
      state.route = 'search';
      parseSearch(query);
    } else if (seg === 'booking') {
      state.route = parts[1] === 'manage' ? 'booking-manage' : 'booking';
      // A credential in the fragment is taken into memory and removed from the address bar and the history entry at once.
      if (state.route === 'booking-manage' && parts[2]) {
        bkFrag = parts[2];
        try { history.replaceState(null, '', location.pathname + location.search + '#/booking/manage'); } catch (e) { /* it stays only in memory */ }
      }
    } else if (seg === 'login' || seg === 'register') {
      state.route = seg;
    } else if (seg === 'forgot-password') {
      state.route = 'forgot';
    } else if (seg === 'verify-email') {
      state.route = 'verify';   // the token of the link never gets here: the core took it out of the address (member.confirmEmail)
    } else if (seg === 'reset-password') {
      state.route = 'reset';
      // The reset token arrives in the fragment. Take it into memory and remove it from the address bar and history entry at once.
      if (parts[1]) {
        state.reset.token = parts[1]; state.reset.password = ''; state.reset.password2 = ''; state.reset.error = '';
        try { history.replaceState(null, '', location.pathname + location.search + '#/reset-password'); } catch (e) { /* the token stays only in memory */ }
      }
    } else if (seg === 'account') {
      var sub = parts[1];
      state.route = sub === 'orders' ? (parts[2] ? 'account-order' : 'account-orders') : (sub === 'points' ? 'account-points' : (sub === 'bookings' ? 'account-bookings' : (sub === 'addresses' ? 'account-addresses' : 'account')));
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
    // Reading a policy page is no leaving: coming back finds the form, the messages and an order on its way as they were. What leaving a screen
    // drops is dropped when the visitor goes somewhere else from there. (Passwords, tokens and booking credentials always go, see below.)
    var reading = state.route === 'legal', from = prevRoute === 'legal' ? state.legalFrom : prevRoute;
    var fromLegal = state.route === 'checkout' && prevRoute === 'legal' && from === 'checkout';
    if (fromLegal) { state.submit.news = null; if (state.submit.error === LOOK_FIRST) forgetUnsure(); if (state.legalBack) state.bk.focus = '.summary__go [data-legal="' + state.legalBack + '"]'; }
    state.legalFrom = reading ? from : '';
    if (!reading) state.legalBack = '';
    else if (prevRoute !== 'legal') state.legalBack = legalDef(state.legal) ? state.legal : '';
    if (state.route === 'legal' && app.innerHTML && (prevRoute !== 'legal' || prevLegal !== state.legal)) state.bk.focus = 'h1';

    // Entering checkout (button or direct URL — same code path either way)
    // always resets the flow. See resetCheckout().
    if (state.route === 'checkout' && prevRoute !== 'checkout' && !fromLegal) { state.toast = ''; resetCheckout(); if (state.acct.signedIn) state.form.email = state.acct.email; }
    if (state.route !== 'checkout' && !(reading && from === 'checkout')) {
      var news = state.submit.news;   // came in while a policy page was open, and may not have been seen there
      if (news) { state.pageNote = news.left; state.pageNoteTo = news.leftTo; }
      state.done = false;
      state.errors = {};
      // key: '' is how an in-flight response recognises it's been abandoned.
      state.submit = { status: 'idle', key: '', error: '', order: null, token: '', paymentIssue: '' };
    }
    if (state.route === 'order-status' && prevRoute !== 'order-status') loadOrderStatus();
    if (state.bk.keepFlow && !reading && BK_AUTH_ROUTES.indexOf(state.route) < 0) state.bk.keepFlow = false;   // wandered off instead of signing in
    if (state.route === 'booking') bkEnter(from);
    if (prevRoute === 'booking-manage' && state.route !== 'booking-manage') bkClearToken();
    if (state.route === 'booking-manage') { var ft = bkFrag; bkFrag = ''; if (prevRoute !== 'booking-manage' || ft) bkManageEnter(ft); }
    if (from === 'account-bookings' && state.route !== 'account-bookings' && !reading) { state.bk.act = null; state.bk.outcome = null; }

    if (from === 'account-addresses' && state.route !== 'account-addresses' && !reading) { state.addr.edit = null; state.addr.del = 0; state.addr.notice = ''; }

    // Typed secrets never outlive their screen.
    if (prevRoute !== state.route) {
      state.auth.password = ''; state.auth.password2 = ''; state.auth.errors = {}; state.auth.error = '';
      if (prevRoute === 'reset') { state.reset.token = ''; state.reset.password = ''; state.reset.password2 = ''; state.reset.error = ''; }
      if (prevRoute === 'login') state.auth.notice = '';
      if (prevRoute === 'forgot') { state.reset.sent = false; state.reset.error = ''; }
      state.verify = newVerify('idle');
    }
    if (prevRoute !== state.route) {
      state.forgotOk = state.route === 'forgot' && prevRoute === 'verify' && asked;
      state.mailbox.note = '';
      if (state.route !== 'verify' && (state.route !== 'account' || prevRoute.indexOf('account-') === 0)) state.mailbox.from = '';   // went somewhere else
    }
    if (state.route === 'verify') openVerify(prevRoute === 'verify');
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
    if (saveNote() === false) state.cartOpen = state.route !== 'cart' || state.mode !== 'mobile';   // leaving the bag, or any way into checkout: a note that cannot be saved is looked at first
    if (prevRoute !== state.route) state.paying = '';
    if (prevRoute !== state.route || prevSlug !== state.pslug || prevLegal !== state.legal) { state.toTop = true; window.scrollTo(0, 0); }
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
  var seq = { acct: 0, list: 0, order: 0, points: 0, addr: 0 };   // a response older than the latest request is dropped

  var KIND_LABELS = ['訂單回饋', '訂單退回扣點', '人工調整'];
  var SHIP_LABELS = ['', '已出貨', '已送達', '已退回'];
  var SKIP_LABELS = { gone: '已下架', sold_out: '已售完', stock_limit: '庫存不足' };

  function isAcctRoute() { return state.route.indexOf('account-') === 0; }
  function dateOf(s) { return typeof s === 'string' ? s.slice(0, 10) : ''; }

  function memberErr(r) {
    if (r.reason === 'auth') return '登入已逾時，請重新登入';
    if (r.reason === 'offline') return '網路連線失敗，請稍後再試';
    if (r.reason === 'email_not_verified') return '請先驗證你的 email。';
    return r.error || '讀取失敗，請稍後再試';
  }

  function resetAcctData() {
    seq.acct++; seq.list++; seq.order++; seq.points++;
    state.acct.profile = { status: 'idle', data: null, error: '' };
    state.acct.recent = { status: 'idle', orders: [], error: '' };
    state.acct.list = { status: 'idle', orders: [], page: 1, pageSize: 10, total: 0, error: '' };
    state.acct.order = { status: 'idle', id: '', order: null, ships: [], error: '', notice: '', busy: false };
    state.acct.points = { status: 'idle', tx: [], page: 1, pageSize: 10, total: 0, error: '' };
    resetAddr();
  }

  /* ---- address book (member-address-book). `on` turns true with the first list the platform gives; until then nothing on any screen
     mentions addresses, and a platform without the feature is asked once per page load. ---- */

  function resetAddr() {
    seq.addr++;
    if (state.addrFilled) { state.form.name = ''; state.form.phone = ''; state.form.addr = ''; }   // came from this member's book
    state.addrPick = ''; state.addrFilled = false;
    state.addr = { on: false, status: 'idle', list: [], error: '', edit: null, del: 0, busy: false, notice: '' };
  }

  function loadAddresses(then) {
    var n = ++seq.addr, d = state.addr;
    d.status = 'loading'; d.error = '';
    Commerce.member.listAddresses().then(function (r) {
      if (n !== seq.addr) return;
      if (r.ok) { d.on = true; d.status = 'ready'; d.list = r.addresses; }
      else if (r.reason === 'off') { d.on = false; d.status = 'off'; d.list = []; }
      else { d.status = 'error'; d.error = memberErr(r); }
      if (then) then();
      var at = document.activeElement;
      if (d.notice && at && at.hasAttribute && at.hasAttribute('data-addr-notice')) state.bk.focus = '[data-addr-notice]';   // the redraw must not lose it
      render();
    });
  }

  // One line for the checkout's single address field, in the order a Taiwanese address is written.
  function addrLine(a) {
    return [a.postalCode, a.country + a.city + a.line1, a.line2].filter(Boolean).join(' ');
  }
  function pickedAddr() { return state.addrPick ? find(state.addr.list, function (a) { return String(a.id) === state.addrPick; }) : null; }

  // The saved address is copied into the ordinary fields: what the shopper sees there is what the order gets, whatever happens to the book.
  function pickAddr(id) {
    state.addrPick = id;
    var a = pickedAddr();
    if (!a) state.addrPick = '';
    state.addrFilled = !!a || state.addrFilled;
    state.form.name = a ? a.name : ''; state.form.phone = a ? a.phone : '';
    state.form.addr = '';
    ['name', 'phone', 'addr'].forEach(function (k) { delete state.errors[k]; });
    syncPicked();
  }
  // A pick-up shop is not a street address: the field holds the saved address only while the parcel goes to a street.
  function syncPicked() { var a = pickedAddr(); if (a) state.form.addr = toStore() ? '' : addrLine(a); }

  function prefillDefault() {
    if (state.route !== 'checkout' || submitLocked()) return;
    if (state.addrPick) { pickAddr(state.addrPick); if (state.addrPick) return; }   // changed since: show it as it is now; deleted since: gone from the form too
    var f = state.form;
    if (f.name.trim() || f.phone.trim() || f.addr.trim()) return;   // never over what somebody typed
    var a = find(state.addr.list, function (x) { return x.isDefault; });
    if (a) pickAddr(String(a.id));
  }

  // The phone and address rules are the checkout's own, so a saved address can always be used there.
  function checkPhone(v) { return /^09\d{8}$/.test(v.replace(/[\s-]/g, '')); }

  function openAddr(id) {
    var a = find(state.addr.list, function (x) { return x.id === id; });
    var form = a ? Object.assign({}, a) : { id: 0, label: '', name: '', phone: '', line1: '', line2: '', city: '', postalCode: '', country: '', isDefault: false };
    state.addr.edit = { form: form, wasDefault: !!(a && a.isDefault), extra: !!(a && (a.line2 || a.city || a.postalCode || a.country)), errors: {}, error: '', busy: false };
    state.addr.notice = ''; state.addr.del = 0;
    state.bk.focus = '#ad-name';
  }

  // The outcome of a save or delete. here = the shopper still looks at the form or question it belongs to; if not, whatever they do now is
  // left alone and the sentence waits on the address page. (Signing out replaces state.addr: then there is nobody to tell.)
  function addrDone(text, here) {
    var d = state.addr;
    d.notice = text;
    if (here) { d.edit = null; d.del = 0; state.bk.focus = '[data-addr-notice]'; }
  }
  function reloadAddresses() { loadAddresses(state.route === 'checkout' ? prefillDefault : undefined); }

  function saveAddr() {
    var d = state.addr, e = d.edit;
    if (!e || e.busy) return;
    var f = e.form, er = {};
    if (!f.name.trim()) er.name = FIELD_MESSAGES.name;
    if (!checkPhone(f.phone)) er.phone = FIELD_MESSAGES.phone;
    if (f.line1.trim().length < (e.extra ? 1 : 6)) er.line1 = FIELD_MESSAGES.addr;
    e.errors = er; e.error = '';
    if (Object.keys(er).length) { render(); focusError(); return; }
    e.busy = true;
    render();
    Commerce.member.saveAddress(f).then(function (r) {
      e.busy = false;
      if (d !== state.addr) return;   // signed out, or another member
      var here = d.edit === e;
      if (r.ok) { addrDone('地址已儲存。', here); reloadAddresses(); render(); return; }
      if (r.maybeSent) { addrDone('連線中斷，不確定有沒有存好。請看下面的清單，沒有的話再存一次。', here); reloadAddresses(); render(); return; }
      if (!here) { addrDone('剛才的地址沒有存好，請再試一次。', false); render(); return; }
      if (r.reason === 'not_found') { f.id = 0; e.wasDefault = false; e.error = '這個地址已經被刪除了。要保留的話，再按一次儲存，會存成新的地址。'; }
      else if (r.reason === 'limit') e.error = '地址已經存到上限，請先刪除用不到的地址。';
      else if (r.reason === 'invalid') {
        Object.keys(r.fields).forEach(function (k) { e.errors[k] = '這個欄位有不能使用的內容，請修改。'; });
        if (!Object.keys(r.fields).length) e.error = '請確認輸入內容';
      } else e.error = memberErr(r);
      render(); focusError();
    });
  }

  function deleteAddr() {
    var d = state.addr, id = d.del;
    if (!id || d.busy) return;
    d.busy = true;
    render();
    Commerce.member.deleteAddress(id).then(function (r) {
      d.busy = false;
      if (d !== state.addr) return;   // signed out, or another member
      var here = d.del === id;
      if (r.ok || r.reason === 'not_found') { addrDone('地址已刪除。', here); reloadAddresses(); }
      else if (r.maybeSent) { addrDone('連線中斷，不確定有沒有刪除。請看下面的清單。', here); reloadAddresses(); }
      else addrDone(here ? memberErr(r) : '剛才的地址沒有刪除，請再試一次。', here);
      render();
    });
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

  // An answer that changed nothing has to be seen too, or the button "check again" seems to do nothing.
  function stillNone(d, asked) {
    if (!asked || !isUnpaid(d.order)) return;
    goneToPay(d.order.id);
    if (!d.cancelNote) { d.cancelNote = PAY.stillNone; state.bk.focus = '[data-cancel-note]'; }
  }

  // asked: the visitor pressed "check again".
  function loadOrderDetail(id, asked) {
    var n = ++seq.order;
    state.acct.order = { status: 'loading', id: id, order: null, ships: [], error: '', notice: '', busy: false };
    Promise.all([Commerce.member.loadOrder(id), Commerce.member.loadOrderShipments(id)]).then(function (res) {
      if (n !== seq.order) return;
      var o = res[0], s = res[1];
      if (!o.ok) {
        state.acct.order = { status: 'error', id: id, order: null, ships: [], error: o.reason === 'not_found' ? '找不到這筆訂單' : memberErr(o), again: o.reason !== 'not_found', notice: '', busy: false };
      } else {
        // shipments are secondary: if only they fail, the order still shows
        state.acct.order = { status: 'ready', id: id, order: o.order, ships: s.ok ? s.shipments : [], error: '', notice: '', busy: false };
        stillNone(state.acct.order, asked);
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
    if (r === 'login' || r === 'register' || (r === 'forgot' && !state.forgotOk)) { location.replace('#/account'); return; }
    state.form.email = state.acct.email;
    if (state.mailbox.on) {   // the other member routes are closed: only look whether it was verified meanwhile
      if (isAcctRoute()) state.mailbox.from = location.hash;
      if (r === 'account' || r === 'checkout' || isAcctRoute()) Commerce.member.loadProfile();
      return;
    }
    if (r === 'account') { loadAcctHome(); if (!state.addr.on && state.addr.status !== 'loading') loadAddresses(); }   // signing in runs this twice
    else if (r === 'account-orders') loadOrdersList(1);
    else if (r === 'account-order') loadOrderDetail(state.orderId);
    else if (r === 'account-points') loadPoints(1);
    else if (r === 'account-bookings') bkLoadMine();
    else if (r === 'account-addresses') loadAddresses(function () { if (state.addr.status === 'off' && state.route === 'account-addresses') location.replace('#/account'); });
    else if (r === 'checkout') { if (state.acct.profile.status !== 'ready') loadProfile(); loadAddresses(prefillDefault); }
  }

  // The previous member's order leaves the screen with them; the core dropped its access token already.
  // An answer still on its way (orderFor) is for them too.
  var orderFor = 0;
  function forgetOrder() {
    orderFor++;
    forgetUnsure();
    sentBag = { key: '', sig: '' };
    state.noteEdit = null; state.bagNotes = []; state.msg = '';
    state.pageNote = ''; state.pageNoteTo = null; state.paying = '';
    sentToPay = Object.create(null);
    if (inCheckout()) resetCheckout();   // whoever is here now never gets that order back
    if (state.route === 'order-status') loadOrderStatus();
  }

  // Nothing that was typed into the checkout, and no delivery choice, is left for whoever is here next. It is a new object: an order on its way
  // keeps what was sent.
  function forgetForm() {
    state.form = newForm();
    state.addrPick = ''; state.addrFilled = false;
    state.email = ''; state.emailMsg = '';
    state.ship = state.catalog.status === 'ready' && state.catalog.shippingMethods.length ? state.catalog.shippingMethods[0].id : null;
    delete state.errors.ship;
  }

  // The customer session changed (sign-in, sign-out, expiry, another tab). However it ended, nobody can know who is here next: an expired
  // session and a sign-out in another tab are treated like one here. A guest who signs in keeps what was typed.
  function onMemberChange(s) {
    var was = state.acct.signedIn, prevEmail = state.acct.email;
    var had = state.mailbox.on;
    state.acct.signedIn = s.signedIn;
    state.acct.email = s.email;
    state.mailbox.on = s.needsVerification === true;
    if (state.mailbox.on && !had && isAcctRoute()) state.mailbox.from = location.hash;
    var switched = was && s.signedIn && s.email && prevEmail !== s.email;   // incl. an unknown email becoming known: reload, never keep cached data under a possibly different customer
    var emptied = was && !s.signedIn && !state.leaving && inCheckout() && ['name', 'phone', 'addr', 'date', 'promo'].some(function (k) { return state.form[k]; });
    if (was && (!s.signedIn || (switched && prevEmail))) forgetForm();
    if (s.signedIn) state.form.email = s.email;
    if (!s.signedIn) {
      state.mailbox.from = ''; state.mailbox.note = '';
      resetAcctData();
      // nothing of the previous customer stays prefilled for the next person at this device
      if (was) { forgetOrder(); state.auth.email = ''; state.reset.email = ''; bkResetAll(); if (state.route === 'booking') bkEnter('booking'); }
    }
    // another customer signed in from another tab: drop the previous one's cached data and reload the screen
    if (switched) { state.form.promo = ''; if (prevEmail) forgetOrder(); resetAcctData(); bkResetAll(); if (state.route === 'booking') bkEnter('booking'); }   // a guest signing in (was false) keeps the flow; a different member never inherits it
    if (emptied) { state.pageNote = '你已經登出，結帳填寫的資料已清除。'; state.pageNoteTo = { href: '#/login', label: '登入' }; bkAnnounce(state.pageNote); }
    if (was !== s.signedIn || switched) acctRouteEffects();
    else if (had && !state.mailbox.on) mailboxDone();
    render();
  }

  /* ---- the mailbox has to be verified first (status().needsVerification). The account pages show one screen for it; the bag, checkout and
     the order link of a guest work as always. ---- */

  // Verified, here or somewhere else: on with what the customer was doing.
  function mailboxDone() {
    var to = state.mailbox.from;
    state.mailbox.note = '';
    if (state.route === 'account' && to) { go(to); return; }
    if (state.route !== 'verify') acctRouteEffects();
  }

  function mailboxCheck() {
    var m = state.mailbox;
    if (m.busy) return;
    m.busy = true; m.note = '';
    render();
    Commerce.member.loadProfile({ again: true }).then(function (r) {
      m.busy = false;
      if (m.on) {
        m.note = r.reason === 'email_not_verified' ? '目前還沒有完成驗證。請打開驗證信裡的連結；沒有收到信的話，可以重寄一次。' : memberErr(r);
        state.bk.focus = '[data-mailbox-note]';
      }
      render();
      if (!m.on && state.acct.signedIn) mailboxArrived();
    });
  }

  // The button that was pressed is gone with its page: the heading of the new one gets the focus (render() keeps it there), and the news is read out.
  function mailboxArrived() {
    var h = app.querySelector('h1');
    if (h) { h.setAttribute('tabindex', '-1'); h.focus(); }
    bkAnnounce('可以繼續了。' + (h ? h.textContent : ''));
  }

  function mailboxView() {
    var m = state.mailbox;
    return '<div class="account-card"><h4>請先驗證 email</h4>' +
      '<div class="account-rows"><div class="account-row"><span>Email</span><span>' + esc(state.acct.email) + '</span></div></div>' +
      '<p class="lede auth-hint">請打開寄到這個信箱的驗證信，點信裡的連結。驗證之後，就能查看訂單、點數與會員資料。' + (cartCount() ? '購物袋裡的商品都還在，也可以先結帳。' : '') + '</p>' +
      (m.note ? '<div class="auth-notice" role="status" tabindex="-1" data-mailbox-note>' + esc(m.note) + '</div>' : '') +
      '<div class="auth-actions"><button class="btn-primary auth-btn" type="button" data-act="mailboxCheck"' + (m.busy ? ' disabled' : '') + '>' + (m.busy ? '確認中…' : '我已經驗證了') + '</button></div>' +
      '<div class="verify-ask">' + resendBlock() + '</div></div>' +
      '<div><button class="btn-primary auth-btn auth-btn--ghost" data-act="doLogout">登出</button></div>';
  }

  /* ---- e-mail verification (m4). Dark platform: the confirm answers 404 and the visitor lands on the home page, as for any unknown address. ---- */

  function newVerify(status) { return { status: status, email: '', sending: false, note: '', error: '' }; }

  // Opening the link only shows the button: programs that check links in mails open pages too, and they must not verify an address.
  // again: the page was open already. A new link starts over (an answer for the older one is then ignored); without one nothing changes.
  function openVerify(again) {
    Promise.all([Commerce.member.confirmEmail({ peek: true }), Commerce.member.ready()]).then(function (res) {
      if (state.route !== 'verify') return;
      if (res[0].reason === 'waiting') { state.verify = newVerify('ask'); render(); }
      else if (!again && state.verify.status === 'idle') location.replace(state.acct.signedIn ? '#/account' : '#/');
    });
  }

  // withPassword: the platform wants the account's password too (nobody is signed in here, or somebody else is).
  function verifyEmail(withPassword) {
    var v = state.verify, a = state.auth, pw = a.password;
    if (withPassword ? v.status !== 'password' : v.status !== 'ask' && v.status !== 'retry') return;
    a.errors = {};
    if (withPassword && !pw) { a.errors = { password: '請輸入密碼' }; v.error = ''; render(); focusError(); return; }
    v.status = 'pending';
    a.password = '';   // the core has the value now; nothing here keeps it
    render();
    Commerce.member.confirmEmail(withPassword ? { password: pw } : undefined).then(function (r) {
      if (v !== state.verify || state.route !== 'verify') return;
      if (r.reason === 'password_needed' || (withPassword && (r.reason === 'offline' || r.reason === 'rate_limited'))) {
        v.status = 'password';
        v.error = r.reason !== 'password_needed' ? AUTH_ERRORS[r.reason] : (withPassword ? '還沒有完成驗證。密碼可能不正確，或需要過一段時間再試。這個連結還可以繼續使用。' : '');
        state.bk.focus = '[data-k="auth_password"]';
        render();
        return;
      }
      if (r.ok) { v.status = 'ok'; v.other = !!withPassword && state.acct.signedIn; }   // other: maybe not the account that is signed in here
      else if (r.reason === 'unavailable') { location.replace('#/'); return; }
      else v.status = r.reason === 'invalid_token' || r.reason === 'no_token' ? 'invalid' : 'retry';
      v.error = v.status === 'retry' ? AUTH_ERRORS[r.reason] : ''; v.note = '';
      if (state.acct.signedIn) loadProfile();   // says whether this member's address is verified by now
      state.bk.focus = '[data-verify-note]';
      render();
    });
  }

  function resendVerify() {
    var v = state.verify;
    if (v.sending) return;
    v.sending = true; v.error = ''; v.note = '';
    render();
    Commerce.member.resendVerification(v.email).then(function (r) {
      if (v !== state.verify) return;
      v.sending = false;
      if (r.ok) v.note = '如果這個 email 有還沒驗證的帳號，驗證信會寄到信箱，請打開信裡的連結。短時間內重複申請不會再寄；沒有收到新的信時，請用已經收到的最後一封。';
      else v.error = { invalid: '請輸入正確的 email', rate_limited: '操作太頻繁，請稍後再試。', unavailable: '目前無法寄送驗證信，請稍後再試，或聯絡我們協助。' }[r.reason] || AUTH_ERRORS.offline;
      if (r.ok) state.bk.focus = '[data-resend-note]';
      render();
      if (!r.ok) focusError();
    });
  }

  function safeReturn(h) { return /^#\/(account|checkout|booking)(\/|$)/.test(h || '') ? h : '#/account'; }

  var AUTH_ERRORS = {
    bad_credentials: '帳號或密碼不正確。如果你曾以訪客下單、還沒有設定密碼，請先「註冊」。',
    rate_limited: '嘗試次數過多，請稍後再試',
    offline: '網路連線失敗，請稍後再試',
    disabled: '商店目前無法使用，請稍後再試',
    failed: '無法完成註冊。請確認 email 與密碼；如果你已經註冊過，請改用「登入」。'
  };

  function finishAuth(r) {
    state.auth.status = 'idle';
    state.auth.wrong = r.reason === 'bad_credentials' ? (state.auth.wrong || 0) + 1 : 0;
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
    state.auth.error = Object.keys(er).length ? '' : (AUTH_ERRORS[r.reason] || AUTH_ERRORS.failed) + (state.auth.wrong >= 3 ? wrongAgainHint() : '');
    render();
  }

  // The platform may stop accepting a password for a while after too many wrong ones, and deliberately answers as for a wrong password.
  // So this is said after three in a row whatever the cause, and never that an account is locked (or exists).
  function wrongAgainHint() {
    return state.reset.unavailable ? '已經連續幾次不正確，請過一段時間再試，或聯絡我們協助。' : '已經連續幾次不正確，請過一段時間再試，或用「忘記密碼」重新設定。';
  }

  // The lines of this order are in the bag already: from here only the way to checkout, or they would be added once more.
  function boughtAgain(d) { return !!d.rebought && cartCount() > 0; }
  function rebuyButton(d, ghost) {
    return boughtAgain(d) ? '<a class="btn-primary auth-btn' + ghost + '" href="#/checkout" data-rebought>前往結帳</a>'
      : '<button class="btn-primary auth-btn' + ghost + '" type="button" data-act="rebuy">再買一次</button>';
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
    untell(emptiedNote);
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

  // Line icons, drawn here so no icon font and no request is needed. Always next to a text or inside a link that has an aria-label.
  var ICONS = {
    search: '<circle cx="10.5" cy="10.5" r="6"/><path d="M15 15l5 5"/>',
    heart: '<path d="M12 19.5C7.5 16.4 4 13.3 4 9.6 4 7 6 5.2 8.2 5.2c1.6 0 3 .9 3.8 2.3.8-1.4 2.2-2.3 3.8-2.3C18 5.2 20 7 20 9.6c0 3.700-3.500 6.800-8 9.900z"/>',
    bag: '<path d="M5.500 8.500h13l1 11h-15z"/><path d="M9 8.500V7.300a3 3 0 0 1 6 0v1.200"/>',
    back: '<path d="M14.500 6l-6 6 6 6"/>',
    home: '<path d="M4 11.200 12 4.500l8 6.700V19.500h-5.500v-5h-5v5H4z"/>',
    grid: '<rect x="4.500" y="4.500" width="6" height="6" rx="1.500"/><rect x="13.500" y="4.500" width="6" height="6" rx="1.500"/><rect x="4.500" y="13.500" width="6" height="6" rx="1.500"/><rect x="13.500" y="13.500" width="6" height="6" rx="1.500"/>',
    user: '<circle cx="12" cy="8.500" r="3.700"/><path d="M4.800 19.500c.9-3.600 3.700-5.400 7.200-5.400s6.300 1.800 7.200 5.400"/>',
    pause: '<path d="M9 7v10M15 7v10"/>',
    play: '<path d="M9 6.500v11l8-5.500z"/>',
    clock: '<circle cx="12" cy="12" r="7.500"/><path d="M12 7.800V12l3 2"/>'
  };
  function icon(name) { return '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">' + ICONS[name] + '</svg>'; }
  function iconCount(n) { return n ? '<b class="icon-count">' + n + '</b>' : ''; }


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
          (bkEnabled() ? '<a class="' + cls(state.route.indexOf('booking') === 0 && 'is-active') + '" href="#/booking">預約</a>' : '') +
          '<a class="' + cls('icon-link', state.route === 'search' && 'is-active') + '" href="#/search" aria-label="搜尋">' + icon('search') + '</a>' +
          '<a class="' + cls('icon-link', state.route === 'favourites' && 'is-active') + '" href="#/favourites" aria-label="收藏，' + state.fav.length + ' 件">' + icon('heart') + iconCount(state.fav.length) + '</a>' +
          '<a class="icon-link is-cart" href="#" data-act="openCart" aria-label="購物袋，' + count + ' 件">' + icon('bag') + iconCount(count) + '</a>' +
        '</div>' +
      '</div>' +
    '</header>';
  }

  /* The home page is ONE page for phone and desk; styles.css lays it out. Every block without data leaves no gap. */

  function homeCats() {   // shelves with a photograph; a shop with only one or two top categories shows what is inside them
    var top = shopCategories(), list = top;
    if (top.length < 3) {
      var kids = [];
      top.forEach(function (c) { (c.children || []).forEach(function (k) { if (productsInCat(k.slug).length) kids.push(k); }); });
      if (kids.length > top.length) list = kids;
    }
    var used = {};
    return list.slice(0, 8).map(function (c) {
      var has = productsInCat(c.slug).filter(function (p) { return thumbOf(p); });
      var p = find(has, function (x) { return !used[x.id]; }) || has[0];
      if (p) used[p.id] = 1;
      return { slug: c.slug, name: c.name, img: p ? largeOf(p) : null };
    });
  }

  // The opening shows up to four products with a photograph; they are not repeated below while there are enough others.
  function homePicks() {
    var ready = state.catalog.status === 'ready', all = ready ? state.catalog.products : [];
    var picked = ready ? state.catalog.featuredSlugs.map(productBySlug).filter(Boolean) : [];
    var line = picked.concat(all.filter(function (p) { return picked.indexOf(p) < 0; }));
    var slides = line.filter(largeOf).slice(0, 4);
    var shown = all.length - slides.length >= 4 ? slides : slides.slice(0, 1);
    var rest = function (p) { return shown.indexOf(p) < 0; };
    var first = picked.filter(rest).slice(0, 4);
    if (first.length < 2) first = line.filter(rest).slice(0, 4);
    return { slides: slides, first: first, more: all.filter(function (p) { return rest(p) && first.indexOf(p) < 0; }).slice(0, 4) };
  }

  /* The opening. Every slide is in the page; changing one only moves classes, so nothing is redrawn and the cross-fade is not cut. It goes
     on by itself every 7 seconds until the visitor touches it, presses pause, or asks the system for less motion. */
  var still = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };
  function heroShow(i) {
    state.hero.i = i;
    app.querySelectorAll('[data-slide]').forEach(function (el) {
      var on = Number(el.getAttribute('data-slide')) === i;
      el.classList.toggle('is-on', on);
      if (el.tagName === 'BUTTON') el.setAttribute('aria-pressed', String(on));
      if (el.tagName === 'A') { if (on) { el.removeAttribute('tabindex'); el.removeAttribute('aria-hidden'); } else { el.setAttribute('tabindex', '-1'); el.setAttribute('aria-hidden', 'true'); } }
    });
  }
  if (window.setInterval) window.setInterval(function () {
    var n = app.querySelectorAll('.hm-hero__pick').length;
    if (n < 2 || state.hero.stop || still.matches || document.hidden || state.cartOpen || app.querySelector('.hm-hero:hover, .hm-hero:focus-within')) return;
    heroShow((state.hero.i + 1) % n);
  }, 7000);

  function heroStopLook() {
    var b = app.querySelector('.hm-hero__pause'), h = app.querySelector('.hm-hero');
    if (h) h.classList.toggle('is-stopped', state.hero.stop);
    if (b) { b.setAttribute('aria-pressed', String(state.hero.stop)); b.innerHTML = icon(state.hero.stop ? 'play' : 'pause'); }
  }

  function heroBlock(slides, wait) {
    var at = state.hero.i < slides.length ? state.hero.i : 0;
    var on = function (i, base) { return cls(base, i === at && 'is-on'); };
    return '<section class="' + cls('hm-hero', !slides.length && !wait && 'hm-hero--plain', wait && 'is-waiting', state.hero.stop && 'is-stopped') + '">' +
      (slides.length ? '<div class="hm-hero__stage" aria-hidden="true">' +
        slides.map(function (p, i) { return '<span class="' + on(i, 'hm-hero__air') + '" data-slide="' + i + '" style="' + imgCss(thumbOf(p) || largeOf(p)) + '"></span>'; }).join('') +
        slides.map(function (p, i) { return '<span class="' + on(i, 'hm-hero__pic') + '" data-slide="' + i + '" style="' + imgCss(largeOf(p)) + '"></span>'; }).join('') +
        '<span class="hm-hero__veil"></span></div>' : '') +
      '<div class="hm-hero__in">' +
        '<div class="hm-hero__text">' +
          (CONTENT.hero.eyebrow ? '<p class="hm-hero__small">' + esc(CONTENT.hero.eyebrow) + '</p>' : '') +
          '<h1>' + lines(CONTENT.hero.title) + '</h1>' +
          (CONTENT.hero.lede ? '<p class="hm-hero__lede">' + esc(CONTENT.hero.lede) + '</p>' : '') +
          '<a class="hm-btn" href="#/shop">看所有商品</a>' +
        '</div>' +
        (slides.length ? '<div class="hm-hero__show">' +
          '<div class="hm-hero__names">' + slides.map(function (p, i) {
            return '<a class="' + on(i, 'hm-hero__what') + '" data-slide="' + i + '" href="' + productHref(p) + '"' + (i === at ? '' : ' tabindex="-1" aria-hidden="true"') + '><b>' + esc(p.title) + '</b><span>' + esc(priceOf(p)) + '</span><i aria-hidden="true">→</i></a>';
          }).join('') + '</div>' +
          (slides.length > 1 ? '<div class="hm-hero__picks">' + slides.map(function (p, i) {
            return '<button class="' + on(i, 'hm-hero__pick') + '" data-act="heroPick" data-a="' + i + '" data-slide="' + i + '" aria-pressed="' + (i === at) + '" aria-label="看 ' + esc(p.title) + '"><i></i></button>';
          }).join('') + '<button class="hm-hero__pause" data-act="heroPause" aria-pressed="' + state.hero.stop + '" aria-label="停止自動換圖">' + icon(state.hero.stop ? 'play' : 'pause') + '</button></div>' : '') +
        '</div>' : '') +
      '</div>' +
    '</section>';
  }

  function homeCard(p) {
    var on = state.fav.indexOf(p.id) >= 0;
    return '<li class="hm-card">' +
      '<a class="hm-card__link" href="' + productHref(p) + '">' +
        '<span class="hm-card__pic"' + (thumbOf(p) ? ' style="' + imgCss(largeOf(p) || thumbOf(p)) + '"' : '') + '>' + (anySellable(p) ? '' : '<span class="hm-card__tag">售完</span>') + '</span>' +
        '<span class="hm-card__name card__name">' + esc(p.title) + '</span>' +
        (p.subtitle ? '<span class="hm-card__sub">' + esc(p.subtitle) + '</span>' : '') +
        '<span class="hm-card__price card__price">' + esc(priceOf(p)) + '</span>' +
      '</a>' +
      '<button class="' + cls('hm-card__fav', on && 'is-on') + '" data-act="fav" data-a="' + p.id + '" aria-pressed="' + on + '" aria-label="收藏 ' + esc(p.title) + '">' + icon('heart') + '</button>' +
    '</li>';
  }

  function productGrid(list, extra) { return '<ul class="' + cls('hm-grid grid-3--shop', extra) + '">' + list.map(homeCard).join('') + '</ul>'; }

  function homeShelf(title, list, more) {
    return '<section class="hm-sec"><div class="hm-head"><h2>' + esc(title) + '</h2>' + (more || '') + '</div><ul class="hm-grid">' + list.map(homeCard).join('') + '</ul></section>';
  }

  // The photograph of the story: the shop's own, or a second photograph of a product. The grey drawing of the template is never shown to customers.
  function storyPic() {
    if (CONTENT.storyImage !== 'assets/story.png') return CONTENT.storyImage;
    var p = find(state.catalog.status === 'ready' ? state.catalog.products : [], function (x) { return productImages(x).length > 1; });
    return p ? imgUrl(productImages(p)[1], 'large') : '';
  }

  // A way to the shop only when the address has been filled in (the default text is in brackets).
  function mapHref() {
    var a = CONTENT.store.address;
    return a && !/^[（(]/.test(a) ? 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(a) : '';
  }

  function homeView() {
    var ready = state.catalog.status === 'ready', wait = state.catalog.status === 'loading' || state.catalog.status === 'idle', picks = homePicks(), cats = homeCats();
    var all = '<a class="hm-more" href="#/shop">' + (ready ? '看全部 ' + state.catalog.products.length + ' 件' : '看全部') + '</a>';
    var story = storyPic();

    return '<div class="hm">' +
      heroBlock(picks.slides, wait) +

      (cats.length > 1
        ? '<nav class="' + cls('hm-sec hm-cats', !cats.some(function (c) { return c.img; }) && 'hm-cats--names') + '" aria-label="商品分類"><ul>' + cats.map(function (c) {
            return '<li><a href="' + shopHref(c.slug) + '">' + (cats.some(function (x) { return x.img; }) ? '<span class="hm-cats__pic"' + (c.img ? ' style="' + imgCss(c.img) + '"' : '') + '></span>' : '') + '<span>' + esc(c.name) + '</span></a></li>';
          }).join('') + '</ul></nav>'
        : '') +

      (ready ? (picks.first.length ? homeShelf(CONTENT.featuredTitle, picks.first, all) : '') : '<section class="hm-sec">' + catalogStatusBlock() + '</section>') +

      (CONTENT.promo.title
        ? '<section class="hm-promo"><div><h2>' + esc(CONTENT.promo.title) + '</h2><p>' + esc(CONTENT.promo.sub) + '</p></div>' +
            '<a class="hm-btn hm-btn--line" href="#/story">' + esc(CONTENT.promo.cta) + '</a></section>'
        : '') +

      (picks.more.length > 1 ? homeShelf('更多商品', picks.more, picks.first.length ? '' : all) : '') +

      '<section class="' + cls('hm-story', !story && 'hm-story--text') + '">' +
        (story ? '<div class="hm-story__pic" style="' + imgCss(story) + '"></div>' : '') +
        '<div class="hm-story__text">' +
          (CONTENT.storyTeaser.eyebrow ? '<p class="hm-hero__small">' + esc(CONTENT.storyTeaser.eyebrow) + '</p>' : '') +
          '<h2>' + lines(CONTENT.storyTeaser.title) + '</h2>' +
          '<p>' + esc(CONTENT.storyTeaser.lede) + '</p>' +
          '<a class="hm-more" href="#/story">看品牌介紹</a>' +
        '</div>' +
      '</section>' +

      '<section class="hm-help">' +
        '<div class="hm-help__faq"><h2>常見問題</h2>' + accordion(CONTENT.faq, state.faq, 'toggleFaq') + '</div>' +
        '<div class="hm-help__store"><h2>' + esc(CONTENT.store.name) + '</h2>' +
          '<dl class="facts"><div><dt>地址</dt><dd>' + esc(CONTENT.store.address) + '</dd></div><div><dt>時間</dt><dd>' + esc(CONTENT.store.hours) + '</dd></div>' +
            '<div><dt>電話</dt><dd>' + esc(CONTENT.store.tel) + '</dd></div><div><dt>社群</dt><dd>' + esc(CONTENT.instagram.handle) + '</dd></div></dl>' +
          '<a class="hm-more" href="#/store">門市與配送</a></div>' +
      '</section>' +
    '</div>';
  }

  function shopView() {
    var ready = state.catalog.status === 'ready';
    var list = ready ? visibleList() : [];

    return '<div class="shop">' +
      '<div class="shop__head">' +
        '<h1>' + esc(state.cat ? catTitle() : '所有商品') + '</h1>' +
        (ready ? '<div class="shop__count">' + list.length + ' 件商品</div>' : '') +
      '</div>' +
      '<div class="filter-row">' +
        '<nav class="chips" aria-label="分類">' +
          chipCats().map(function (c) {
            return '<a class="' + cls('chip', state.cat === c.slug && 'is-on') + '" href="' + shopHref(c.slug) + '" ' + (state.cat === c.slug ? 'aria-current="page" ' : '') +
              'data-act="pickCat">' + esc(c.name) + '</a>';
          }).join('') +
        '</nav>' +
        '<div class="sorts" role="group" aria-label="排序">' +
          SORTS.map(function (s) {
            return '<button type="button" class="' + cls(state.sort === s && 'is-on') + '" aria-pressed="' + (state.sort === s) + '" ' +
              'data-act="setSort" data-a="' + esc(s) + '">' + esc(s) + '</button>';
          }).join('') +
        '</div>' +
      '</div>' +
      (ready
        ? (list.length ? productGrid(list) : '<div class="empty-state">這個分類目前沒有商品。<br><a class="rule-link" href="#/shop">看所有商品</a></div>')
        : catalogStatusBlock()) +
    '</div>';
  }

  function productView() {
    if (state.catalog.status !== 'ready') {
      return '<div class="pdp">' + catalogStatusBlock() + '</div>';
    }
    var p = productBySlug(state.pslug);
    if (!p) {
      return '<div class="pdp"><div class="empty-state"><h1>找不到這項商品</h1>可能已經下架。<br>' +
        '<a class="rule-link" href="#/shop">回到商品列表</a></div></div>';
    }

    var imgs = productImages(p);
    var thumbs = imgs.length ? imgs : [null];
    var mainImg = imgUrl(thumbs[state.pImg] || thumbs[0], 'large');
    var sku = currentSku(p);
    var u = sku ? sku.price_amount : null;
    var canBuy = !!sku && Commerce.isSkuSellable(sku);
    var related = state.catalog.products.filter(function (x) { return x.id !== p.id; }).slice(0, 4);

    var cat = primaryCatName(p), catNode = find(p.categories || [], function (x) { return x.slug !== SHOP_SETTINGS.featuredCategory; });
    return '<div class="pdp">' +
      '<nav class="crumbs" aria-label="所在位置"><a href="#/shop">所有商品</a>' + (cat ? '<a href="' + shopHref(catNode.slug) + '">' + esc(cat) + '</a>' : '') + '</nav>' +
      '<div class="pdp__cols">' +
        '<div class="pdp__pics">' +
          '<div class="pdp__main" role="img" aria-label="' + esc(p.title) + '" style="' + imgCss(mainImg) + '"></div>' +
          (thumbs.length > 1 ? '<div class="pdp__thumbs">' +
            thumbs.map(function (im, i) {
              return '<button type="button" class="' + cls('pdp__thumb', i === state.pImg && 'is-on') + '" ' +
                'data-act="setPImg" data-a="' + i + '" style="' + imgCss(imgUrl(im, 'thumb')) + '" ' +
                'aria-pressed="' + (i === state.pImg) + '" aria-label="看第 ' + (i + 1) + ' 張照片"></button>';
            }).join('') +
          '</div>' : '') +
        '</div>' +
        '<div class="pdp__side">' +
          '<h1>' + esc(p.title) + '</h1>' +
          (p.subtitle ? '<p class="pdp__sub">' + esc(p.subtitle) + '</p>' : '') +
          '<div class="pdp__price">' + esc(CONFIG.showPrices && u != null ? money(u) : '—') + '</div>' +

          optionGroups(p, 'd') +

          '<div class="buy-row">' +
            '<div class="stepper">' +
              '<button data-act="decQty" aria-label="減少數量">−</button>' +
              '<span class="stepper__n">' + state.qty + '</span>' +
              '<button data-act="incQty" aria-label="增加數量">＋</button>' +
            '</div>' +
            '<button class="btn-primary" data-act="addCurrent"' + (canBuy ? '' : ' disabled') + '>' +
              (canBuy ? '加入購物袋' + (state.qty > 1 && CONFIG.showPrices && u != null ? '，' + esc(money(u * state.qty)) : '') : '已售完') + '</button>' +
          '</div>' +

          (p.description ? '<p class="pdp__desc">' + esc(p.description) + '</p>' : '') +

          '<label class="pdp__note"><span class="field-cap">' + esc(CONTENT.noteLabel) + '（可以不填）</span>' +
            '<textarea class="card-msg" data-k="msg" data-act="input:msg" maxlength="' + NOTE_MAX + '" aria-label="' + esc(CONTENT.noteLabel) + '">' + esc(state.msg) + '</textarea>' +
          '</label>' +

          accordion(CONTENT.pinfo, state.pinfo, 'togglePInfo', 'pdp__acc') +
        '</div>' +
      '</div>' +

      (related.length ? '<section class="related"><h2>看看其他商品</h2>' + productGrid(related) + '</section>' : '') +
    '</div>';
  }

  function submitLocked() { return state.submit.status === 'pending' || state.submit.status === 'redirecting'; }

  function field(label, key, opts) {
    opts = opts || {};
    if (key === 'email' && state.acct.signedIn && state.acct.email) opts.readonly = true;   // the account email is used for the order (the core enforces it)
    var err = state.errors[key];
    var disabled = submitLocked();
    return '<div' + (opts.wide ? ' class="is-wide"' : '') + '>' +
      '<label class="field-label" for="f-' + key + '">' + esc(label) + '</label>' +
      '<input class="' + cls('field-input', opts.mono && 'field-input--mono', opts.date && 'field-input--date') + '" ' +
        (opts.date ? 'type="date" ' : '') +
        'id="f-' + key + '" ' + (opts.auto ? 'autocomplete="' + opts.auto + '" ' : '') +
        (opts.date ? 'min="' + todayStr() + '" ' : '') +
        'data-k="' + key + '" data-act="input:form:' + key + '" ' +
        'value="' + esc(state.form[key]) + '" ' +
        (opts.placeholder ? 'placeholder="' + esc(opts.placeholder) + '" ' : '') +
        (opts.inputmode ? 'inputmode="' + opts.inputmode + '" ' : '') +
        (opts.readonly ? 'readonly ' : '') +
        (disabled ? 'disabled ' : '') +
        (err ? 'aria-invalid="true" aria-describedby="e-' + key + '"' : '') + '>' +
      (err ? '<div class="field-error" id="e-' + key + '">' + esc(err) + '</div>' : '') +
    '</div>';
  }

  // The total on the screen: what the visitor agrees to when the order is sent.
  function shownTotal() {
    var sub = subtotal(), disc = discountEstimate(sub);
    return sub - (disc ? disc.amount : 0) + shipFee();
  }

  function orderSummary(foot) {
    var lines = cartLines();
    var sub = subtotal();
    var disc = discountEstimate(sub);
    return '<aside class="summary">' +
      '<h2>訂單內容</h2>' +
      '<div class="summary__lines">' +
        lines.map(function (l) {
          return '<div class="summary__line">' +
            '<div class="summary__thumb" style="' + imgCss(l.img) + '"></div>' +
            '<div style="flex:1">' +
              '<div class="summary__name">' + esc(l.name) + '</div>' +
              '<div class="summary__meta">' + esc(l.meta) + ' × ' + esc(l.qty) + '</div>' + (l.note ? '<div class="summary__meta summary__note">' + esc(l.note) + '</div>' : '') +
            '</div>' +
            '<div class="summary__amt">' + esc(l.lineText) + '</div>' +
          '</div>';
        }).join('') +
      '</div>' +
      '<div class="summary__totals">' +
        '<div class="summary__row"><span>小計</span><span class="mono">' + esc(money(sub)) + '</span></div>' +
        '<div class="summary__row"><span>運費</span><span class="mono">' + esc(feeText()) + '</span></div>' +
        (disc ? '<div class="summary__row"><span>會員折扣預估（' + esc(disc.name) + ' ' + esc(disc.percent) + '%）</span><span class="mono">−' + esc(money(disc.amount)) + '</span></div>' : '') +
        '<div class="summary__row summary__row--total"><span>' + totalLabel(disc) + '</span><span class="mono">' + esc(money(shownTotal())) + '</span></div>' +
      '</div>' + (foot || '') +
    '</aside>';
  }

  // The delivery decides what the address field asks for: a street, or the name of the shop where the parcel is picked up.
  function toStore() { var s = shipObj(); return !!s && /超商|門市|自取/.test(s.name); }

  // What is taken off besides a discount code is one amount from the platform. It is the member level's own only when there is a level and no
  // bundle promotion on the order; anything else gets the neutral name.
  function discountLabel(tier, bundles) { return tier && !bundles ? '會員折扣（' + esc(tier) + '）' : '其他折扣'; }

  function totalDiffers(st) { return !!st.order && st.shown != null && typeof st.order.total === 'number' && st.order.total !== st.shown; }

  // The amounts of an order that was just created with a discount code, or whose total is not the one that was shown: the first moment they
  // are known, so they are shown before paying.
  function amountsReview(o, shown) {
    function row(label, text) { return '<div class="account-row"><span>' + label + '</span><span>' + esc(text) + '</span></div>'; }
    if (!o.promo) {
      var off = o.subtotal + o.shipFee - o.total;
      return '<div class="account-rows order-review">' + row('商品小計', money(o.subtotal)) + (off > 0 ? row('折扣', '−' + money(off)) : '') +
        row('運費', o.shipFee ? money(o.shipFee) : '免運') + row('剛才顯示的合計', money(shown)) + row('應付金額', money(o.total)) + '</div>';
    }
    var rest = o.discount - o.promo.discount;
    return '<div class="account-rows order-review">' +
      row('商品小計', money(o.subtotal)) +
      (rest > 0 ? row(discountLabel(o.tier, o.bundles), '−' + money(rest)) : '') +
      (o.promo.applied ? row('折扣碼折抵（' + esc(o.promo.code) + '）', '−' + money(o.promo.discount)) : '') +
      row('運費', o.shipFee ? money(o.shipFee) : '免運') +
      row('應付金額', money(o.total)) + '</div>';
  }

  /* Was the payment page of this order opened before? Then it may be paid while the platform does not know it yet: the notice of the payment
     company can be late, or lost. No answer of the platform says so, and the core has no such state. What is known here:
     - tokenAtLoad: this tab had the order already when the page was loaded. After an order the page is only left for the payment page (or
       reloaded by the visitor, which looks the same). loadOrderStatus() learns the number of that order.
     - sentToPay, by number: that one; the orders this page sent to the payment page itself (the browser showed the page again as it was
       left); the one written into the history entry (loaded again by going back); one that came back for a second try of the checkout;
       one whose state the visitor asked for again and that is still unpaid: who asks thinks it is paid.
     A member who opens an unpaid order from the list, in a new tab or on another device, is not known: PAY.lag warns there too. */
  var tokenAtLoad = Commerce.checkout.getOrderToken(), sentToPay = Object.create(null);
  function isUnpaid(o) { return o.payment_status === 0 && o.status !== 1; }
  function goneToPay(id) { if (id != null) sentToPay[id] = true; }
  function mayBePaid(o) { return isUnpaid(o) && !!sentToPay[o.id]; }
  function leaveToPay(id, r) {
    goneToPay(id);
    try { history.replaceState({ sentToPay: id }, ''); } catch (e) { /* going back then shows the order like any unpaid one */ }
    Commerce.checkout.redirectToPayment(r);
  }

  // The unpaid order on its page: what is known, and the two ways on. An order that may be paid is looked up first; paying is the smaller
  // button then. act: 'payAgain' (guest) or 'payOrder' (member).
  function recheckSmall() { return '<button class="btn-primary auth-btn auth-btn--ghost" type="button" data-act="recheckOrder">' + esc(PAY.recheck) + '</button>'; }   // the order could not be read
  function payText(o) {
    var maybe = mayBePaid(o);
    return '<p class="pay-text"><strong>' + esc(maybe ? PAY.noResult : PAY.unpaid) + '</strong>' + esc(maybe ? PAY.noResultText : PAY.lag) + '</p>';
  }
  function payButtons(o, act, busy, off) {
    var maybe = mayBePaid(o), dis = busy || off ? ' disabled' : '';
    function button(a, label, ghost) { return '<button class="btn-primary auth-btn' + (ghost ? ' auth-btn--ghost' : '') + '" type="button" data-act="' + a + '" data-a="' + esc(o.id) + '"' + dis + '>' + esc(label) + '</button>'; }
    var pay = button(act, busy ? PAY.paying : maybe ? PAY.payNotYet : PAY.pay, maybe), again = button('recheckOrder', PAY.recheck, !maybe);
    return maybe ? again + pay : pay + again;
  }

  // The way to the payment page right after the checkout. look: the order may be paid already, so its page is the way to go and paying is second.
  function payAgain(look) {
    var busy = state.paying === 'busy';
    return '<div class="pay-again' + (look ? ' pay-again--look' : '') + '">' + (look ? '<a class="btn-primary auth-btn" href="#/order-status">' + esc(PAY.check) + '</a>' : '') +
      '<button class="btn-primary' + (look ? ' auth-btn auth-btn--ghost' : '') + '" type="button" data-act="payAgain"' + (busy ? ' disabled' : '') + '>' + esc(busy ? PAY.paying : look ? PAY.payNotYet : PAY.pay) + '</button>' + payFailed() + '</div>';
  }
  function payFailed() {
    return (state.paying === 'failed' ? '<p class="field-error" role="alert">目前打不開付款頁，請稍後再試，或與我們聯絡。訂單已經保留。</p>' : '');
  }

  // Checkout: which saved address to use. Only for a member with saved addresses.
  function addrChoice() {
    var d = state.addr;
    if (!state.acct.signedIn || !d.on || !d.list.length) return '';
    return '<div class="addr-choice"><label class="field-label" for="f-saved">已存的地址</label>' +
      '<select class="field-input" id="f-saved" data-k="saved" data-act="input:saved"' + (submitLocked() ? ' disabled' : '') + '>' +
        '<option value=""' + (state.addrPick ? '' : ' selected') + '>自己填寫</option>' +
        d.list.map(function (a) {
          return '<option value="' + a.id + '"' + (state.addrPick === String(a.id) ? ' selected' : '') + '>' + esc((a.label ? a.label + '：' : '') + a.name + '，' + addrLine(a)) + '</option>';
        }).join('') +
      '</select></div>';
  }

  // Said where the delivery methods would be, while nobody knows them. The order cannot be sent meanwhile.
  function shipGate() {
    return state.catalog.status === 'error'
      ? '<div class="submit-status is-error" role="alert" tabindex="-1" data-ship-gate>目前讀不到配送方式與運費，暫時不能送出訂單。 <a class="rule-link" href="#" data-act="retryCatalog">重新讀取</a></div>'
      : '<div class="submit-status" role="status" tabindex="-1" data-ship-gate>正在讀取配送方式與運費，請稍候…</div>';
  }

  // One page: who, how it is sent, what it costs. Nothing is asked twice and the total stands on the button.
  function checkoutView() {
    var st = state.submit, o = st.order, locked = submitLocked();
    function notice(title, text, more) {
      return '<div class="checkout"><div class="confirm" role="status"><h1>' + title + '</h1><p class="lede">' + esc(text) + '</p>' + (more || '') + '</div></div>';
    }
    // This tab still waits for its answer while another one got the order, and the bag with it: nothing to show but that.
    if (st.status === 'pending' && Commerce.cart.isEmpty()) return notice('送出中，請稍候…', '');
    if (st.status === 'redirecting') return notice('訂單成立了', '正在前往付款頁，請不要關閉視窗。');
    var see = Commerce.checkout.getOrderToken() && Commerce.checkout.getOrderToken() === st.token ? '<a class="rule-link" href="#/order-status">查看這筆訂單</a>' : '';
    if (state.done && st.paymentIssue === 'review') {
      var old = !!sentToPay[o.id], look = old && !!see;   // it came back for a second try: paid already, perhaps
      return notice('訂單成立了', '訂單編號 ' + o.id + '。' + (!o.promo ? '實際金額和剛才顯示的不同，請確認後再付款。' : o.promo.applied ? '折扣碼已經套用，請確認金額後前往付款。' : '折扣碼沒有套用到這筆訂單，下面是沒有折抵的金額。確認要購買再前往付款。') + (old ? PAY.maybePaid : ''),
        amountsReview(o, st.shown) + payAgain(look) + (look ? '' : '<a class="rule-link" href="#/order-status">查看這筆訂單</a>'));
    }
    if (state.done && st.paymentIssue === 'order_cancelled') return notice('訂單已取消', '訂單編號 ' + o.id + '。' + PAY_GONE, SHOP_AGAIN + see);
    if (state.done && st.paymentIssue === 'token_expired') return notice('訂單成立了', '訂單編號 ' + o.id + '。' + LINK_OVER, linkOver());
    if (state.done && st.paymentIssue === 'order_not_payable') return notice('訂單成立了', '訂單編號 ' + o.id + '。' + PAY_NONE, see || '<a class="rule-link" href="#/">回到首頁</a>');
    if (state.done && (st.paymentIssue === 'left' || st.paymentIssue === 'unsure')) {
      return notice('訂單成立了', '訂單編號 ' + o.id + '。' + (st.paymentIssue === 'left' ? PAY.left : PAY.unsure + PAY.maybePaid), payAgain(!!see));
    }
    if (state.done) {
      return st.paymentIssue === 'no-token'
        ? notice('訂單成立了', '訂單編號 ' + (o ? o.id : '') + '。系統暫時無法建立付款連結。請以你填寫的 email 註冊會員查詢訂單，或與我們聯絡完成付款。', '<a class="rule-link" href="#/">回到首頁</a>')
        : notice('訂單成立了', '訂單編號 ' + (o ? o.id : '') + '。' + '這筆訂單還沒付款，剛才沒能打開付款頁。', payAgain() + '<a class="rule-link" href="#/order-status">查看這筆訂單</a>');
    }
    if (Commerce.cart.isEmpty()) return '<div class="checkout"><h1 tabindex="-1">結帳</h1>' + bagNote() + '<div class="empty-state">購物袋是空的。<br>' +
      (st.error === LOOK_FIRST || (st.key && !locked && Commerce.checkout.attempt(st.key).maybe) ? '<p role="status">' + LOOK_FIRST + '</p>' : st.error === MADE_THERE || st.error === MAYBE_THERE ? '<p role="status">' + st.error + '</p>' : '') + (Commerce.checkout.getOrderToken() ? '<a class="rule-link" href="#/order-status">查看剛才的訂單</a><br>' : '') + '<a class="rule-link" href="#/shop">看所有商品</a></div></div>';

    var methods = state.catalog.shippingMethods, disc = discountEstimate(subtotal()), ready = state.catalog.status === 'ready';
    return '<div class="checkout">' +
      '<h1 tabindex="-1">結帳</h1>' + bagNote() +
      '<div class="checkout__cols">' +
        '<form id="checkout-form" class="checkout__form" data-submit="placeOrder" novalidate>' +
          '<fieldset><legend>收件資料</legend>' +
            (state.acct.signedIn && state.acct.email
              ? '<p class="lede auth-hint">已登入為 ' + esc(state.acct.email) + '，這筆訂單會記在你的帳號下。</p>'
              : '<p class="lede auth-hint">已有帳號？<a href="#/login" data-act="loginFromCheckout">登入</a></p>') +
            (state.mailbox.on ? '<p class="lede auth-hint">你的 email 還沒有驗證。可以先完成結帳；驗證之後，才能使用已存的地址，也才能在會員中心看到訂單。<a href="#/account" data-act="mailboxLeave" data-a="#/checkout">去驗證 email</a></p>' : '') +
            addrChoice() +
            '<div class="fields fields--2">' +
              field('收件人', 'name', { auto: 'name' }) +
              field('手機', 'phone', { placeholder: '0912345678', inputmode: 'tel', auto: 'tel' }) +
              field('Email', 'email', { placeholder: 'you@example.com', inputmode: 'email', auto: 'email', wide: true }) +
            '</div></fieldset>' +
          '<fieldset><legend>配送方式</legend>' +
            (!ready
              ? shipGate()
              : (methods.length
                ? '<div class="ships">' + methods.map(function (s) {
                    return '<button type="button" class="' + cls('ship', state.ship === s.id && 'is-on') + '" data-act="setShip" data-a="' + s.id + '" aria-pressed="' + (state.ship === s.id) + '"' + (locked ? ' disabled' : '') + '>' +
                      '<span><span class="ship__label">' + esc(s.name) + '</span>' + (s.carrier ? '<span class="ship__note">' + esc(s.carrier) + '</span>' : '') + '</span>' +
                      '<span class="ship__fee">' + esc(s.flat_rate ? money(s.flat_rate) : '免運') + '</span></button>';
                  }).join('') + '</div>' + (state.errors.ship ? '<div class="field-error" role="alert">' + esc(state.errors.ship) + '</div>' : '')
                : '<p class="lede">目前沒有設定配送方式，將以免運處理。</p>')) +
            '<div class="fields">' +
              field(toStore() ? '取貨門市' : '配送地址', 'addr', { auto: toStore() ? 'off' : 'street-address', placeholder: toStore() ? '門市名稱' : '' }) +
              field('希望到貨日（可以不填）', 'date', { date: true }) +
            '</div></fieldset>' +
          (Commerce.checkout.promoEnabled()
            ? '<fieldset><legend>折扣碼</legend><div class="fields">' + field('折扣碼（可以不填）', 'promo', { auto: 'off' }) + '</div>' +
                '<p class="lede auth-hint">現在顯示的合計還沒有扣掉折扣碼。訂單成立後會先顯示折抵後的金額，確認了再付款。</p></fieldset>'
            : '') +
        '</form>' +
        orderSummary('<div class="summary__go">' +
          (st.error ? '<div class="submit-status is-error" role="alert">' + esc(unsureSay(st.error)) + '</div>' : '') +
          '<button class="btn-primary" type="submit" form="checkout-form"' + (locked || !ready ? ' disabled' : '') + '>' +
            (st.status === 'pending' ? '送出中，請稍候…' : (st.status === 'error' ? '重新送出' : '送出訂單') + (feeKnown() ? '，' + esc(money(shownTotal())) : '')) + '</button>' +
          '<p>按下後訂單就成立，接著到付款頁付款。' + (disc ? '折扣為預估，以訂單成立時的金額為準。' : '') + '</p>' + legalLinks('送出前可以先看：') + '</div>') +
      '</div>' +
    '</div>';
  }

  function storyView() {
    var pic = storyPic();
    return '<article class="story-page">' +
      (CONTENT.story.eyebrow ? '<p class="hm-hero__small">' + esc(CONTENT.story.eyebrow) + '</p>' : '') +
      '<h1>' + lines(CONTENT.story.title) + '</h1>' +
      (pic ? '<div class="story-page__img" style="' + imgCss(pic) + '"></div>' : '') +
      CONTENT.story.paragraphs.map(function (t) { return '<p>' + esc(t) + '</p>'; }).join('') +
      '<a class="hm-btn" href="#/shop">看所有商品</a>' +
    '</article>';
  }

  function storeView() {
    var map = mapHref();
    return '<div class="store-page">' +
      '<h1>門市與配送</h1>' +
      '<div class="store-page__cols">' +
        '<section><h2>' + esc(CONTENT.store.name) + '</h2>' +
          '<dl class="facts"><div><dt>地址</dt><dd>' + esc(CONTENT.store.address) + '</dd></div><div><dt>時間</dt><dd>' + esc(CONTENT.store.hours) + '</dd></div>' +
            '<div><dt>電話</dt><dd>' + esc(CONTENT.store.tel) + '</dd></div></dl>' +
          (map ? '<a class="hm-btn hm-btn--line" href="' + esc(map) + '" target="_blank" rel="noopener noreferrer">在地圖上看</a>' : '') + '</section>' +
        '<section><h2>常見問題</h2>' + accordion(CONTENT.faq, state.faq, 'toggleFaq') + '</section>' +
      '</div>' +
    '</div>';
  }

  /* ---------- Policy pages: privacy, returns, delivery ---------- */

  // The keys are fixed by the platform, the titles are the owner's (`name` is the fallback). No default copy: a page nobody published does not exist here.
  var LEGAL = [
    { at: 'privacy', key: 'legal-privacy', name: '隱私權政策' },
    { at: 'returns', key: 'legal-returns', name: '退換貨政策' },
    { at: 'delivery', key: 'legal-delivery', name: '配送說明' }
  ];

  function legalDef(at) { return find(LEGAL, function (l) { return l.at === at; }); }

  // The published page { at, title, summary, body }, or null. Published means there is something to read in the body.
  function legalPage(l) {
    var p = l && Commerce.content.page(l.key), body = p && str(p.content.body, '');
    if (!body || !(/<img\b/i.test(body) || body.replace(/<[^<>]*>|&nbsp;|&#160;|&#xa0;/gi, '').trim())) return null;
    return { at: l.at, title: p.title.trim() || l.name, summary: str(p.content.summary, '').trim(), body: body };
  }

  function legalLinks(lead) {
    var list = LEGAL.map(legalPage).filter(Boolean);
    if (!list.length) return '';
    return '<nav class="legal-links" aria-label="網站政策">' + (lead ? '<span>' + esc(lead) + '</span>' : '') + list.map(function (p) {
      return '<a href="#/legal/' + p.at + '" data-legal="' + p.at + '" data-k="' + (lead ? 'pay-' : 'foot-') + p.at + '"' + (state.route === 'legal' && state.legal === p.at ? ' aria-current="page"' : '') + '>' + esc(p.title) + '</a>';
    }).join('') + '</nav>';
  }

  // Where the page was opened, if there is something to go on with.
  var LEGAL_BACK = { checkout: ['#/checkout', '回到結帳'], booking: ['#/booking', '回到預約'], 'account-addresses': ['#/account/addresses', '回到收件地址'], 'account-bookings': ['#/account/bookings', '回到我的預約'] };

  // What became of an order or booking that was sent just before this page was opened. It stays in sight while the text is read.
  function legalNews() {
    var st = state.submit, n = null;
    if (state.legalFrom === 'checkout') n = st.news || (submitLocked() ? (st.order ? orderMade(st.order, 'paying') : { text: '訂單送出中，請不要關閉視窗。結果會顯示在這裡。' }) : null);
    else if (state.legalFrom === 'booking' && state.bk.done) n = { text: '預約已送出。請回到預約，把管理憑證存下來。', to: { href: '#/booking', label: '回到預約' } };
    if (!n) return '';
    return '<div class="legal__news" role="status"><p>' + esc(unsureSay(n.text)) + '</p>' + (n.to ? '<a href="' + n.to.href + '" data-k="legal-news">' + esc(n.to.label) + '</a>' : '') + '</div>';
  }

  // Not read is not the same as not there: only a list that was read can say that a page does not exist.
  function legalView() {
    var l = legalDef(state.legal), p = legalPage(l), how = Commerce.content.status(), title, body;
    if (p) {
      title = p.title;
      body = (p.summary ? '<p class="lede legal__lede">' + esc(p.summary) + '</p>' : '') + '<div class="legal__body" data-legal-body></div>';
    } else if (l && (state.legalBusy || how === 'loading')) {
      title = l.name;
      body = '<p class="lede" role="status">讀取中…</p>';
    } else if (l && how === 'failed') {
      title = '目前無法讀取';
      body = '<p class="lede">「' + esc(l.name) + '」現在讀不到，可能是網路或系統暫時有狀況。請稍後再試一次。</p><button type="button" class="rule-link" data-act="retryLegal">重新載入</button>';
    } else {
      title = '找不到這個頁面';
      body = '<p class="lede">這個網址目前沒有內容。</p>';
    }
    var back = LEGAL_BACK[state.legalFrom] || ['#/', '回到首頁'];
    if (state.legalFrom === 'checkout' && state.done) back = ['#/checkout', '訂單已經成立，查看這筆訂單'];
    return '<article class="simple-page legal">' + legalNews() + '<h1 tabindex="-1">' + esc(title) + '</h1>' + body +
      '<p class="legal__back"><a class="rule-link" href="' + back[0] + '" data-k="legal-back">' + back[1] + '</a>' +
        (state.legalFrom !== 'checkout' && Commerce.checkout.getOrderToken() ? '<a class="rule-link" href="#/order-status" data-k="legal-order">查看剛才的訂單</a>' : '') + '</p></article>';
  }

  // Before a redraw: the text on the screen, the link or table in it that has the focus, how far the tables are scrolled, and where it stands.
  var legalText = null;   // { el, made }: the text as it was built last
  function holdLegal() {
    var el = legalText && app.querySelector('[data-legal-body]'), a = document.activeElement;
    if (!el || el !== legalText.el) return null;
    return { el: el, focus: a && a !== el && el.contains(a) ? a : null, left: wideBoxes(el).map(function (b) { return b.scrollLeft; }), top: el.getBoundingClientRect().top };
  }
  function wideBoxes(el) { return Array.prototype.slice.call(el.querySelectorAll('.legal__wide')); }

  // After it: the text of the policy page. richText() builds it from the allowed elements only. The same text as before is put back as the
  // very elements that were there, so nobody loses the place they were at.
  function fillLegal(held) {
    var el = state.route === 'legal' ? app.querySelector('[data-legal-body]') : null, p = el && legalPage(legalDef(state.legal));
    if (!p) { legalText = null; return; }
    Commerce.content.richText(el, p.body);
    // "#part" would leave the page: addresses with # are this site's own routes, and the parts have no names here.
    Array.prototype.forEach.call(el.querySelectorAll('a[href^="#"]'), function (a) { if (a.getAttribute('href').indexOf('#/') !== 0) a.removeAttribute('href'); });
    var made = el.innerHTML, same = !!held && !state.toTop && legalText.made === made;
    if (same) { el.parentNode.replaceChild(held.el, el); el = held.el; }
    else {
      Array.prototype.forEach.call(el.querySelectorAll('table'), function (t) {
        var box = document.createElement('div');
        box.className = 'legal__wide';
        t.parentNode.insertBefore(box, t);
        box.appendChild(t);
      });
    }
    legalText = { el: el, made: made };
    // A table wider than the screen scrolls in a box of its own, also with the keyboard.
    wideBoxes(el).forEach(function (box, i) {
      var wide = box.scrollWidth > box.clientWidth;
      [['tabindex', '0'], ['role', 'group'], ['aria-label', '表格，可以左右捲動']].forEach(function (a) { if (wide) box.setAttribute(a[0], a[1]); else box.removeAttribute(a[0]); });
      if (same) box.scrollLeft = held.left[i];
    });
    if (same && held.focus) held.focus.focus({ preventScroll: true });
    return same;
  }

  // A notice that came in above the text must not push the line that is being read away.
  function steadyLegal(held, scroller) {
    var by = held.el.getBoundingClientRect().top - held.top;
    if (held.top >= 0 || Math.abs(by) < 1) return;
    if (scroller) scroller.scrollTop += by; else window.scrollBy(0, by);
  }

  function favouritesView() {
    if (state.catalog.status !== 'ready') {
      return '<div class="simple-page">' +
        '<h1>收藏</h1>' +
        catalogStatusBlock() +
      '</div>';
    }
    var list = state.catalog.products.filter(function (p) { return state.fav.indexOf(p.id) >= 0; });
    return '<div class="simple-page">' +
      '<h1>收藏</h1>' +
      (list.length
        ? productGrid(list)
        : '<div class="empty-state">還沒有收藏的商品。<br>' +
          '<a class="rule-link" href="#/shop">去看看商品</a></div>') +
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
        '<h1 tabindex="-1">訂單查詢</h1>' +
        (s.status === 'over'
          ? '<div class="empty-state" role="alert" tabindex="-1" data-link-over>' + esc(s.error) + linkOver() + '<br><a class="rule-link" href="#/">回到首頁</a></div>'
          : s.status === 'error'
          ? '<div class="empty-state" role="alert">' + esc(s.error || '查詢失敗，請稍後再試。') + '<br>' + recheckSmall() + '<br>' +
              '<a class="rule-link" href="#/">回到首頁</a></div>'
          : '<div class="empty-state">查詢中…</div>') +
      '</div>';
    }
    var o = s.order;
    return '<div class="simple-page">' +
      '<h1 tabindex="-1">訂單 #' + esc(o.id) + '</h1>' + orderNotes(s) +
      (s.payGone ? (s.notice ? '<div class="auth-notice" role="status">' + s.notice.map(function (t) { return '<div>' + esc(t) + '</div>'; }).join('') + (cartCount() && !boughtAgain(s) ? '<div><a class="rule-link" href="#/checkout">前往結帳</a></div>' : '') + '</div>' : '') +
        '<div class="auth-actions" style="margin-bottom:18px">' + rebuyButton(s, '') + '</div>' : '') +
      '<div class="account-card">' +
        '<div class="account-rows">' +
          (o.status === 1 ? '<div class="account-row"><span>訂單狀態</span><span>已取消</span></div>' : '') +
          '<div class="account-row"><span>付款狀態</span><span>' + esc(payLabel(o)) + '</span></div>' +
          refundRows(o) +
          '<div class="account-row"><span>出貨狀態</span><span>' + esc(FULFILL_LABELS[o.fulfillment_status] || '未知') + '</span></div>' +
          (o.promo_code ? promoRow(o) : '') +
          '<div class="account-row"><span>合計</span><span>' + esc(money(o.total_amount)) + '</span></div>' +
        '</div>' +
        orderItemsHtml(o) +
        (isUnpaid(o) && !s.noPay ? '<div class="pay-again">' + payText(o) + '<div class="auth-actions">' + payButtons(o, 'payAgain', state.paying === 'busy', s.cancelling) + '</div>' + payFailed() + '</div>' : '') +
        (cancelBlock(s) ? '<div class="order-cancel">' + cancelBlock(s) + '</div>' : '') +
        '<a class="rule-link" href="#/">回到首頁</a>' +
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
      return '<div class="' + box + '">輸入關鍵字，或選擇上方的條件開始搜尋。<br><a class="rule-link" href="#/shop">瀏覽全部商品</a></div>';
    }
    if (s.status === 'loading') return '<div class="' + box + '" role="status">搜尋中…</div>';
    if (s.status === 'error') {
      var msg = s.error === 'invalid' ? '搜尋條件有誤，請調整後再試（關鍵字最多 8 個詞、100 字；最低價不能高於最高價）。'
        : s.error === 'offline' ? '網路連線失敗，請檢查網路後再試。'
        : '搜尋暫時無法使用，請稍後再試。';
      return '<div class="' + box + '" role="alert">' + esc(msg) +
        (s.error === 'invalid' ? '' : '<br><button type="button" class="rule-link" data-act="sRetry">重新搜尋</button>') + '</div>';
    }
    var head = (cleanQ(s.q) ? '「' + esc(cleanQ(s.q)) + '」' : '') + '找到 ' + s.total + ' 件商品';
    return '<div class="' + (m ? 'm-count' : 'shop__count') + '" role="status">' + head + '</div>' +
      (s.fallback ? '<div class="search-note">目前使用簡易搜尋（只比對已載入商品的名稱、說明、分類、型號與選項），結果可能不完整。</div>' : '') +
      (s.products.length
        ? (m
          ? productGrid(s.products) : productGrid(s.products))
        : '<div class="' + box + '">沒有符合的商品。' + (filterCount(s) ? '<br><button type="button" class="rule-link" data-act="sClear">清除篩選</button>' : '') + '</div>') +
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
      '<h1>' + esc(title) + '</h1>' + body +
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
      '<p class="lede">用 email 與密碼建立帳號，就能查看訂單與點數。如果你曾用這個 email 以訪客下單，註冊後那些訂單與點數會一併出現。</p>' +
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
        '<div class="empty-state">目前無法使用忘記密碼功能，請聯絡我們協助。<br><a class="rule-link" href="#/login">回到登入</a></div>');
    }
    if (r.sent) {
      return authShell('忘記密碼',
        '<div class="auth-notice" role="status">如果這個 email 已有帳號，重設密碼的連結會寄到信箱，請到信箱查看（連結一小時內有效）。短時間內申請太多次不會再寄；沒有收到新的信時，請用已經收到的最後一封。</div>' +
        '<div class="auth-links"><a class="rule-link" href="#/login">回到登入</a></div>');
    }
    return authShell('忘記密碼',
      '<p class="lede">輸入註冊時使用的 email，我們會寄出重設密碼的連結。</p>' +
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
        '<div class="empty-state">這個重設連結已失效或已使用。<br><a class="rule-link" href="#/forgot-password">重新寄送重設連結</a></div>');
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

  // 重寄驗證信: a button for the signed-in member, an address field for anybody else.
  function resendBlock() {
    var v = state.verify;
    var sent = v.note ? '<div class="auth-notice" role="status" tabindex="-1" data-resend-note>' + esc(v.note) + '</div>' : '';
    if (sent && !state.mailbox.on) return sent;
    return sent + '<form class="auth-form" data-submit="resendVerify" novalidate>' +
      (state.acct.signedIn ? '' : '<div class="fields"><div><label class="field-label" for="verify-email">Email</label>' +
        '<input class="field-input" id="verify-email" data-k="verify_email" type="email" autocomplete="username" inputmode="email" data-act="input:verify:email" value="' + esc(v.email) + '"' + (v.sending ? ' disabled' : '') + '></div></div>') +
      (v.error ? '<div class="submit-status is-error" role="alert">' + esc(v.error) + '</div>' : '') +
      '<button class="btn-primary auth-btn' + (state.route === 'verify' ? '' : ' auth-btn--ghost') + '" type="submit"' + (v.sending ? ' disabled' : '') + '>' + (v.sending ? '送出中…' : '重寄驗證信') + '</button></form>';
  }

  function verifyView() {
    var v = state.verify, p = state.acct.profile, st = v.status;
    if (st === 'invalid' && state.acct.signedIn && p.status === 'ready' && p.data.emailVerified === true) st = 'ok';   // the link was used before
    function note(t, extra) { return '<div class="auth-notice" role="status" tabindex="-1" data-verify-note>' + t + '</div>' + (extra || ''); }
    if (st === 'ok') return authShell('驗證 email', note(v.other ? '這個連結的 email 已經驗證完成。' : '你的 email 已經驗證完成。', (v.other && state.acct.email ? '<p class="lede auth-hint">你目前登入的是 ' + esc(state.acct.email) + '。</p>' : '') + '<div class="auth-actions"><a class="btn-primary auth-btn" href="' + (state.acct.signedIn ? (state.mailbox.from && !state.mailbox.on ? esc(state.mailbox.from) + '">繼續' : '#/account">我的帳號') : '#/login">登入') + '</a></div>'));
    if (st === 'password') return authShell('驗證 email', '<p class="lede">' + (state.acct.signedIn && state.acct.email ? '你目前登入的是 ' + esc(state.acct.email) + '。請輸入收到這封驗證信的 email 的帳號密碼。' : '請輸入這個 email 的帳號密碼，完成驗證。') + '</p>' +
      '<form class="auth-form" data-submit="verifyPassword" novalidate><div class="fields">' + authField('auth', '密碼', 'password', { type: 'password', autocomplete: state.acct.signedIn ? 'off' : 'current-password' }) + '</div>' +   // signed in: not the password kept for this account
        (v.error ? '<div class="submit-status is-error" role="alert">' + esc(v.error) + '</div>' : '') +
        '<button class="btn-primary auth-submit" type="submit">完成驗證</button></form>' +
      (state.reset.unavailable ? '' : '<p class="lede auth-hint">不知道密碼，或帳號不是你建立的，請用「忘記密碼」設定新的密碼。設定完成後，email 也會一起完成驗證。</p>' +
        '<div class="auth-links"><a class="rule-link" href="#/forgot-password">忘記密碼</a></div>'));
    if (st === 'invalid') return authShell('驗證 email', note('這個驗證連結已失效或已使用。如果剛才已經驗證過，可以直接登入；還沒驗證的話，請重新寄一封驗證信。', resendBlock()));
    if (st === 'retry') return authShell('驗證 email', note(esc(v.error), '<div class="auth-actions"><button class="btn-primary auth-btn" type="button" data-act="verifyNow">再試一次</button></div>'));
    if (st === 'ask') return authShell('驗證 email', '<p class="lede">按下面的按鈕，完成 email 驗證。</p><div class="auth-actions"><button class="btn-primary auth-btn" type="button" data-act="verifyNow">確認驗證</button></div>');
    if (st === 'idle') return authShell('驗證 email', '<div class="empty-state">載入中…</div>');
    return authShell('驗證 email', '<div class="empty-state" role="status">驗證中，請稍候…</div>');
  }

  function orderRowHtml(o) {
    return '<a class="order-row" href="#/account/orders/' + esc(o.id) + '">' +
      '<span class="order-row__id">#' + esc(o.id) + '</span>' +
      '<span class="order-row__date mono">' + esc(dateOf(o.created_at)) + '</span>' +
      '<span class="order-row__state">' + esc((o.status === 1 ? '已取消' : payLabel(o)) + (owesRefund(o) ? '，退款處理中' : '')) + '</span>' +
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
    if (d.status === 'error') return '<div class="empty-state"' + (d.again ? ' role="alert">' : '>') + esc(d.error) + (d.again ? '<br>' + recheckSmall() : '') + '</div>';
    return emptyText ? '<div class="empty-state">' + esc(emptyText) + '</div>' : '';
  }

  // Shared by the desktop and the phone "my account" screens.
  function accountPanel() {
    var a = state.acct;
    if (!a.ready) return '<div class="empty-state">載入中…</div>';
    if (!a.signedIn) {
      return '<div class="account-card">' +
        '<h4>訪客</h4>' +
        '<p class="lede">登入後可查看訂單、點數與等級。</p>' +
        '<div class="auth-actions"><a class="btn-primary auth-btn" href="#/login">登入</a><a class="rule-link" href="#/register">註冊</a></div>' +
      '</div>';
    }
    if (state.mailbox.on) return mailboxView();
    var p = a.profile, recent = a.recent, prof = '';
    if (p.status === 'ready') {
      var lv = p.data.level;
      prof = '<div class="account-rows">' +
        '<div class="account-row"><span>Email</span><span>' + esc(p.data.email || a.email) + '</span></div>' +
        '<div class="account-row"><span>會員等級</span><span>' + esc(lv ? lv.name : '尚未升級') + '</span></div>' +
        (lv && lv.discountPercent > 0 ? '<div class="account-row"><span>等級折扣</span><span>' + esc(lv.discountPercent) + '%（只折商品金額，運費不打折）</span></div>' : '') +
        '<div class="account-row"><span>點數</span><span>' + esc(p.data.points) + ' 點</span></div>' +
      '</div>' +
      '<p class="lede" style="margin-top:10px">點數依實付商品金額每 100 元累積 1 點（運費不計）。</p>';
    } else {
      prof = '<div class="account-rows"><div class="account-row"><span>Email</span><span>' + esc(a.email) + '</span></div></div>' + stateBlock(p);
    }
    var ord = recent.status === 'ready'
      ? (recent.orders.length ? '<div class="order-list">' + recent.orders.map(orderRowHtml).join('') + '</div>' : '<div class="empty-state">還沒有訂單</div>')
      : stateBlock(recent);
    return '<div class="account-card">' +
      '<h4>我的帳號</h4>' + prof +
      (p.status === 'ready' && p.data.emailVerified === false
        ? '<div class="verify-ask"><div class="auth-notice">你的 email 還沒有驗證。請到信箱打開驗證信裡的連結。</div>' + resendBlock() + '</div>' : '') +
      '<div class="auth-links">' +
        '<a class="rule-link" href="#/account/orders">全部訂單</a>' +
        '<a class="rule-link" href="#/account/points">點數明細</a>' +
        (state.addr.on ? '<a class="rule-link" href="#/account/addresses">收件地址</a>' : '') +
        (bkModuleOn() ? '<a class="rule-link" href="#/account/bookings">我的預約</a>' : '') +
      '</div>' +
    '</div>' +
    '<div class="account-card" style="margin-top:20px">' +
      '<h4>最近訂單</h4>' + ord +
    '</div>' +
    '<div><button class="btn-primary auth-btn" data-act="doLogout">登出</button></div>';
  }

  function acctShell(eyebrow, title, body, back) {
    if (state.mailbox.on) { eyebrow = 'ACCOUNT'; title = '我的'; body = mailboxView(); back = ''; }   // verify first: every account page shows the same
    return '<div class="simple-page">' +
      '<div class="eyebrow eyebrow--muted">' + esc(eyebrow) + '</div><h1 tabindex="-1">' + esc(title) + '</h1>' + body +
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
    return '<div class="order-ships"><h2>出貨紀錄</h2>' + ships.map(function (s) {
      var items = Array.isArray(s.items) ? s.items : [];
      return '<div class="order-ship">' +
        '<div class="account-row"><span>' + esc(s.carrier || '') + '</span><span>' + esc(SHIP_LABELS[s.status] || '未知') + '</span></div>' +
        (s.tracking_number ? '<div class="order-ship__meta mono">' + esc(s.tracking_number) + '</div>' : '') +
        (s.shipped_at ? '<div class="order-ship__meta mono">' + esc(dateOf(s.shipped_at)) + '</div>' : '') +
        (items.length ? '<div class="order-ship__meta">' + esc(items.length + ' 項商品') + '</div>' : '') +
      '</div>';
    }).join('') + '</div>';
  }

  // discount_amount is everything taken off the goods; the discount code's share of it is promo_discount_amount (only on orders with a code).
  function discountRows(o) {
    var promo = o.promo_code ? o.promo_discount_amount || 0 : 0, rest = (o.discount_amount || 0) - promo;
    return (rest > 0 ? '<div class="account-row"><span>' + discountLabel(o.member_tier_name, Array.isArray(o.promotions) && o.promotions.length > 0) + '</span><span>−' + esc(money(rest)) + '</span></div>' : '') +
      (o.promo_code ? promoRow(o) : '');
  }
  function promoRow(o) { return '<div class="account-row"><span>折扣碼折抵（' + esc(o.promo_code) + '）</span><span>−' + esc(money(o.promo_discount_amount || 0)) + '</span></div>'; }

  /* ---- cancelling an order (customer-order-cancel). The question itself is the core's dialog (Commerce.checkout.confirmCancel); here are
     the button, the reasons it is not offered and what came of it. An older platform sends no can_cancel: then none of this shows. ---- */
  var CANCEL_BLOCKED = '此訂單無法自行取消（或距離配送時間太近），請聯絡本站。';
  function blockedText(reason) {
    if (reason === 'shipped') return '訂單已出貨，無法取消。如需協助請聯絡本站。';
    if (reason === 'order_changed') return '訂單狀態剛剛有變動，請重新整理後再試。';
    return reason && reason !== 'already_cancelled' ? CANCEL_BLOCKED : '';
  }
  // How far a refund is (`refund` of a single order). null = the platform says nothing about it: the older refund_state is used, as before.
  // The amount is what was returned so far, never "all of it"; amount and date are missing when the site did not record them.
  function refundOf(o) {
    var r = o.refund;
    if (!r || (r.status !== 'processing' && r.status !== 'refunded')) return null;
    return { done: r.status === 'refunded', amount: Number.isSafeInteger(r.refunded_amount) && r.refunded_amount > 0 ? r.refunded_amount : 0,
      on: /^\d{4}-\d{2}-\d{2}$/.test(r.refunded_on) ? r.refunded_on : '' };
  }
  // The platform owes a refund (1) or closed it (2) also for an order that is not cancelled, for example one that was paid twice. It does not
  // say why, so neither does the page.
  function owesRefund(o) { var r = refundOf(o); return r ? !r.done : o.refund_state === 1; }
  // Money came in although the platform says "unpaid": it never marks a cancelled order as paid, it only owes the refund then (1), and that is
  // closed as returned (2) or as not owed (3).
  function paidLate(o) { return o.status === 1 && o.payment_status === 0 && (!!refundOf(o) || o.refund_state > 0); }
  function payLabel(o) { return paidLate(o) ? PAY.received : PAY_LABELS[o.payment_status] || '未知'; }
  function refundRows(o) {
    var r = refundOf(o);
    if (!r && o.status !== 1 && (o.refund_state === 1 || o.refund_state === 2)) r = { done: o.refund_state === 2 };   // a cancelled one has its banner
    function row(k, v) { return '<div class="account-row"><span>' + k + '</span><span>' + esc(v) + '</span></div>'; }
    return !r ? '' : row('退款狀態', r.done ? '已退款' : '退款處理中') +
      (r.amount ? row(r.done ? '已退金額' : '目前已退金額', money(r.amount)) : '') + (r.on ? row('最近退款日期', r.on) : '');
  }
  function refundText(o) {
    var r = refundOf(o);
    if (r) return o.status === 1 && !r.done ? '已取消，退款處理中' : '';
    return o.status !== 1 ? '' : (o.refund_state === 1 ? '已取消，退款處理中' : (o.refund_state === 2 ? '已取消，款項已退回' : ''));
  }
  function refundBanner(o) {
    var t = [refundOf(o) ? '' : refundText(o),   // the rows of the order say it
      !owesRefund(o) ? '' : paidLate(o) ? PAY.paidLate : o.status !== 1 ? PAY.owed : ''].filter(Boolean);
    return t.length ? '<div class="auth-notice">' + t.map(function (x) { return '<div>' + esc(x) + '</div>'; }).join('') + '</div>' : '';
  }
  // Nobody paid in time and the platform cancelled the order by itself. Only this code means it: without it nothing is guessed.
  function timedOut(o) { return o.status === 1 && o.cancel_reason_code === 'unpaid_timeout'; }
  var SHOP_AGAIN = '<div><a class="rule-link" href="#/shop">重新選購</a></div>';
  function cancelNote(d) { return d.cancelNote ? '<div class="auth-notice" role="status" tabindex="-1" data-cancel-note>' + esc(d.cancelNote) + (d.payGone && !timedOut(d.order) ? SHOP_AGAIN : '') + '</div>' : ''; }
  // Above the order: what just happened, why it was cancelled, and the refund (unless the first one says that already).
  function orderNotes(d) {
    return cancelNote(d) + (timedOut(d.order) ? '<div class="auth-notice">超過付款期限，系統已自動取消' + SHOP_AGAIN + '</div>' : '') + (d.cancelNote && !d.payGone ? '' : refundBanner(d.order));
  }
  // The payment page could not be opened. The platform refuses an order that was cancelled meanwhile, so the order is read again: when it is
  // cancelled, the page shows it as it is now.
  var PAY_GONE = '這張訂單已取消，請重新下單。';
  var PAY_NONE = '這張訂單不用再付款。';
  // The link of a guest's order lasts a day. After that the order is in the member account of the same e-mail.
  var LINK_OVER = '這個訂單連結已經失效。';
  function linkOver() {
    return state.acct.signedIn
      ? '<p class="link-over">訂單可以在「我的訂單」查看；找不到的話，請與我們聯絡。</p><a class="rule-link" href="#/account/orders">我的訂單</a>'
      : '<p class="link-over">請用下單時填寫的 email 登入或註冊會員，就能查看訂單；也可以與我們聯絡。</p><a class="rule-link" href="#/login">登入</a> <a class="rule-link" href="#/register">註冊會員</a>';
  }
  function linkOverState(text) { state.bk.focus = '[data-link-over]'; return { status: 'over', order: null, error: text || LINK_OVER }; }
  function showPayGone(d, order) { d.order = order; d.cancelNote = PAY_GONE; d.payGone = true; d.notice = ''; state.bk.focus = '[data-cancel-note]'; }
  function cancelBlock(d) {
    var o = d.order;
    if (o.status === 1) return '';
    if (o.can_cancel === true) return '<button class="btn-primary auth-btn auth-btn--ghost" type="button" data-cancel-btn data-act="cancelOrder"' + (d.cancelling || d.busy ? ' disabled' : '') + '>取消訂單</button>';
    var t = o.can_cancel === false ? blockedText(o.cancel_blocked_reason) : '';
    return t && t !== d.cancelNote ? '<p class="lede auth-hint">' + t + '</p>' : '';
  }
  var OTHER_ORDER = '這個頁面剛才顯示的是另一筆訂單，已經重新載入，沒有取消任何訂單。請確認訂單編號後再操作。';
  function cancelText(r) {
    if (r.kind === 'cancelled') return r.order.refund_state === 1 ? '訂單已取消，退款將由本站處理。' : '訂單已取消。';
    if ((r.kind === 'blocked' || r.kind === 'refused') && r.order && r.order.status === 1) return refundText(r.order) || '訂單已取消。';   // somebody else was first
    if (r.kind === 'other_order') return OTHER_ORDER;
    if (r.kind === 'blocked') return blockedText(r.order.cancel_blocked_reason) || CANCEL_BLOCKED;
    if (r.kind === 'refused') return r.reason === 'already_cancelled' ? '訂單已取消。' : blockedText(r.reason);
    if (r.kind === 'not_cancelled') return '連線中斷，訂單目前沒有取消。請稍後重新整理，確認狀態後再試一次。';
    if (r.kind === 'unknown') return '連線中斷，還不確定訂單有沒有取消。請稍後重新整理查看訂單狀態，先不要重複操作。';
    return { rate_limited: '操作太頻繁，請稍後再試。', token_expired: '這個連結已失效，請登入會員或聯絡本站。', not_found: '找不到這筆訂單' }[r.reason] || memberErr(r);
  }
  function cancelCurrent() {
    var member = state.route === 'account-order', d = member ? state.acct.order : state.orderStatus;
    if (d.status !== 'ready' || d.cancelling || d.busy || (!member && state.paying === 'busy')) return;
    d.cancelling = true; d.cancelNote = ''; d.payGone = false;
    render();
    var id = String(d.order.id);
    Commerce.checkout.confirmCancel(id, { guest: !member }).then(function (r) {
      d.cancelling = false;
      if (r.order) d.order = Object.assign({}, d.order, { refund: null }, r.order);   // the answer of a cancel has no `refund`: what was read before it is out of date
      if (d !== (member ? state.acct.order : state.orderStatus) || state.route !== (member ? 'account-order' : 'order-status')) {   // the visitor moved on
        if (r.kind === 'dismissed') return;
        state.pageNoteTo = null; state.pageNote = '訂單 #' + id + '：' + cancelText(r);
        state.bk.focus = '[data-page-note]';
        if (member && state.route === 'account-order' && state.orderId === id) loadOrderDetail(id);   // came back to it: it was read before this answer
        if (!member && state.route === 'order-status') loadOrderStatus();
        render();
        return;
      }
      if (r.reason === 'token_expired' && !member) { state.orderStatus = linkOverState(); render(); return; }
      if (r.kind === 'other_order' && !member) { loadOrderStatus(cancelText(r)); render(); return; }
      if (r.kind !== 'dismissed') { d.cancelNote = cancelText(r); d.notice = ''; }
      state.bk.focus = r.kind === 'dismissed' ? '[data-cancel-btn]' : '[data-cancel-note]';
      render();
    });
  }

  function orderDetailView() {
    var d = state.acct.order;
    if (d.status !== 'ready') return acctShell('ORDER', '訂單 #' + d.id, stateBlock(d), '#/account/orders');
    var o = d.order, unpaid = isUnpaid(o);
    var rows = '<div class="account-rows">' +
      '<div class="account-row"><span>下單日期</span><span>' + esc(dateOf(o.created_at)) + '</span></div>' +
      '<div class="account-row"><span>訂單狀態</span><span>' + esc(o.status === 1 ? '已取消' : '進行中') + '</span></div>' +
      '<div class="account-row"><span>付款狀態</span><span>' + esc(payLabel(o)) + '</span></div>' +
      refundRows(o) +
      '<div class="account-row"><span>出貨狀態</span><span>' + esc(FULFILL_LABELS[o.fulfillment_status] || '未知') + '</span></div>' +
      (typeof o.subtotal_amount === 'number' ? '<div class="account-row"><span>商品小計</span><span>' + esc(money(o.subtotal_amount)) + '</span></div>' : '') +
      discountRows(o) +
      (typeof o.shipping_fee === 'number' ? '<div class="account-row"><span>運費</span><span>' + esc(o.shipping_fee ? money(o.shipping_fee) : '免運') + '</span></div>' : '') +
      '<div class="account-row"><span>合計</span><span>' + esc(money(o.total_amount)) + '</span></div>' +
    '</div>';
    var notice = d.notice ? '<div class="auth-notice" role="status">' + d.notice.map(function (t) { return '<div>' + esc(t) + '</div>'; }).join('') + '</div>' : '';
    var buttons = (unpaid ? payText(o) : '') + '<div class="auth-actions">' +
      (unpaid ? payButtons(o, 'payOrder', d.busy, d.cancelling) : '') +
      rebuyButton(d, unpaid ? ' auth-btn--ghost' : '') +
      cancelBlock(d) +
    '</div>';
    return acctShell('ORDER', '訂單 #' + o.id, orderNotes(d) +
      '<div class="account-card">' + rows + orderItemsHtml(o) + shipmentsHtml(d.ships) + '</div>' + notice + buttons,
      '#/account/orders');
  }

  function addrField(label, key, opts) {
    var e = state.addr.edit, err = e.errors[key];
    opts = opts || {};
    return '<div><label class="field-label" for="ad-' + key + '">' + esc(label) + '</label>' +
      '<input class="field-input" id="ad-' + key + '" data-k="ad_' + key + '" data-act="input:addr:' + key + '" value="' + esc(e.form[key]) + '" maxlength="' + opts.max + '" ' +
        (opts.auto ? 'autocomplete="' + opts.auto + '" ' : '') + (opts.inputmode ? 'inputmode="' + opts.inputmode + '" ' : '') + (opts.placeholder ? 'placeholder="' + esc(opts.placeholder) + '" ' : '') +
        (e.busy ? 'disabled ' : '') + (err ? 'aria-invalid="true" aria-describedby="ae-' + key + '"' : '') + '>' +
      (err ? '<div class="field-error" id="ae-' + key + '">' + esc(err) + '</div>' : '') + '</div>';
  }

  function addrFormView() {
    var e = state.addr.edit;
    return acctShell('ADDRESS', e.form.id ? '修改地址' : '新增地址',
      '<form class="auth-form addr-form" data-submit="addrSave" novalidate><div class="fields">' +
        addrField('收件人', 'name', { auto: 'name', max: 100 }) +
        addrField('手機', 'phone', { auto: 'tel', inputmode: 'tel', placeholder: '0912345678', max: 30 }) +
        // fields this form does not ask for, shown only on an address that already has them: saving replaces the whole address
        (e.extra ? addrField('郵遞區號', 'postalCode', { max: 20 }) + addrField('縣市與區', 'city', { max: 100 }) : '') +
        addrField('地址', 'line1', { auto: 'street-address', max: 200 }) +
        (e.extra ? addrField('地址補充', 'line2', { max: 200 }) + addrField('國家或地區', 'country', { max: 60 }) : '') +
        addrField('名稱（可以不填）', 'label', { placeholder: '例如：家裡、公司', max: 30 }) +
      '</div>' +
      (e.wasDefault || !state.addr.list.length ? '' : '<label class="auth-check"><input type="checkbox" data-k="ad_isDefault" data-act="input:addr:isDefault"' + (e.form.isDefault ? ' checked' : '') + (e.busy ? ' disabled' : '') + '> 設為預設地址</label>') +
      (e.error ? '<div class="submit-status is-error" role="alert">' + esc(e.error) + '</div>' : '') +
      '<div class="auth-actions"><button class="btn-primary auth-btn" type="submit"' + (e.busy ? ' disabled' : '') + '>' + (e.busy ? '儲存中…' : '儲存') + '</button>' +
        '<button class="btn-primary auth-btn auth-btn--ghost" type="button" data-act="addrClose"' + (e.busy ? ' disabled' : '') + '>返回</button></div></form>');
  }

  function addressesView() {
    var d = state.addr;
    if (d.edit) return addrFormView();
    var body = (d.notice ? '<div class="auth-notice" role="status" tabindex="-1" data-addr-notice>' + esc(d.notice) + '</div>' : '');
    if (d.status === 'error') body += '<div class="empty-state">' + esc(d.error) + '<br><button class="rule-link" type="button" data-act="addrRetry">重新載入</button></div>';
    else if (d.status !== 'ready') body += '<div class="empty-state">載入中…</div>';
    else {
      body += (d.list.length ? '<ul class="addr-list">' + d.list.map(function (a) {
        var ask = d.del === a.id;
        return '<li class="account-card"><h2 class="addr-list__name">' + esc(a.label || a.name) + (a.isDefault ? '<span class="addr-list__tag">預設</span>' : '') + '</h2>' +
          '<p>' + (a.label ? esc(a.name) + '<br>' : '') + esc(a.phone) + '<br>' + esc(addrLine(a)) + '</p>' +
          (ask
            ? '<p class="addr-list__ask" tabindex="-1" data-addr-ask>確定要刪除這個地址？刪除後無法復原，已成立的訂單不受影響。</p><div class="auth-actions">' +
                '<button class="btn-primary auth-btn bk-danger" type="button" data-act="addrDelete"' + (d.busy ? ' disabled' : '') + '>' + (d.busy ? '刪除中…' : '確定刪除') + '</button>' +
                '<button class="btn-primary auth-btn auth-btn--ghost" type="button" data-act="addrKeep"' + (d.busy ? ' disabled' : '') + '>先不要刪除</button></div>'
            : '<div class="addr-list__acts"><button class="rule-link" type="button" data-act="addrEdit" data-a="' + a.id + '" aria-label="修改 ' + esc(a.label || a.name) + '">修改</button>' +
                '<button class="rule-link" type="button" data-act="addrAsk" data-a="' + a.id + '" aria-label="刪除 ' + esc(a.label || a.name) + '">刪除</button></div>') +
        '</li>';
      }).join('') + '</ul>' : '<div class="empty-state">還沒有存地址。存好之後，結帳時可以直接選。</div>') +
      '<div class="auth-actions"><button class="btn-primary auth-btn" type="button" data-act="addrNew">新增地址</button></div>';
    }
    return acctShell('ADDRESS', '收件地址', body, '#/account');
  }

  function pointsView() {
    var pts = state.acct.points, p = state.acct.profile;
    var head = p.status === 'ready'
      ? '<div class="account-card"><div class="account-rows">' +
          '<div class="account-row"><span>目前點數</span><span>' + esc(p.data.points) + ' 點</span></div>' +
          '<div class="account-row"><span>會員等級</span><span>' + esc(p.data.level ? p.data.level.name : '尚未升級') + '</span></div>' +
        '</div><p class="lede" style="margin-top:10px">點數依實付商品金額每 100 元累積 1 點（運費不計）。</p></div>'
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
      '<h1>我的</h1>' +
      accountPanel() +
      '<div class="account-card" style="margin-top:20px">' +
        '<div class="account-rows">' +
          '<div class="account-row"><span>購物袋</span><span>' + cartCount() + ' 件</span></div>' +
          '<div class="account-row"><span>收藏</span><span>' + state.fav.length + ' 件</span></div>' +
          '<div class="account-row"><span>門市</span><span>' + esc(CONTENT.store.addressShort) + '</span></div>' +
        '</div>' +
        '<a class="rule-link" href="#/store">門市與配送</a>' +
      '</div>' +
    '</div>';
  }

  /* ============================================================
     Appointment booking (v0.15.0). Everything that talks to the platform is ShopCommerce.booking; this file only draws it.
     Routes: #/booking (the flow), #/booking/manage (look up, change or cancel with the management credential),
     #/account/bookings (a signed-in member's own bookings).
     The management credential is a bearer key: it lives only in state.bk.done.token / state.bk.man.token (memory), is never put in
     a query string, storage, our own console output or any message we show, and a credential arriving in the fragment is removed from the
     address bar at once. (A browser logs a failed request's address itself, e.g. a 404 on a lookup, which this file cannot prevent.)
     Times are always shown in the SITE's time zone (the rules' `timezone`), never the visitor's. Amounts are the platform's
     smallest-unit integers in the platform's currency. Every string from the platform or the visitor reaches the page through esc().
     ============================================================ */

  var BK_STATUS = {
    pending: ['待確認', '網站擁有者確認後，這筆預約才算成立。'],
    awaiting_payment: ['等訂金', '需要先付訂金，預約才會確認。'],
    confirmed: ['已確認', '預約已成立。'],
    cancelled: ['已取消', '這筆預約已取消。'],
    completed: ['已完成', '這筆預約已完成。'],
    no_show: ['未到', '這筆預約被標記為未到。']
  };
  var BK_DEPOSIT = { none: '不需訂金', pending: '訂金尚未收到', paid: '訂金已收到' };
  var BK_STEPS = ['service', 'staff', 'time', 'contact', 'review'];
  var BK_STEP_LABEL = { service: '選服務', staff: '選人員', time: '選時段', contact: '聯絡資料', review: '確認送出' };
  var BK_ERR = {
    offline: '網路連線失敗，請檢查網路後再試。',
    server: '伺服器暫時無法處理，請稍後再試。',
    rate_limited: '操作太頻繁，請稍後再試。',
    limit_reached: '目前的預約已達上限，請稍後再試，或聯絡網站擁有者。',
    forbidden: '這個操作目前不被允許，請聯絡網站擁有者。',
    email_not_verified: '請先驗證 email，再試一次。',
    unavailable: '目前無法使用線上預約。',
    not_found: '找不到這筆預約。憑證可能有誤，或網站目前沒有開放預約管理，請聯絡網站擁有者。',
    auth: '登入已逾時，請重新登入。',
    within_cutoff: '已超過可自行處理的截止時間，請直接聯絡網站擁有者。',
    reschedule_limit: '改期次數已用完。如需變更，請取消後重新預約，或聯絡網站擁有者。',
    not_active: '這筆預約已不是有效狀態（可能已取消或已結束）。',
    expired: '這筆待確認的預約已逾時失效。',
    offering_gone: '這項服務或人員目前已不提供，請重新選擇。',
    slot_taken: '這個時段剛被預約走了，請重新選擇。',
    conflict: '這個操作與目前的預約狀態衝突，請重新整理後再試。',
    bad_input: '資料不完整，請檢查後再試。',
    invalid: '送出的資料有誤，請檢查後再試。',
    api: '發生未預期的狀況，請稍後再試。'
  };
  var bkSeq = { rules: 0, svc: 0, staff: 0, w: 0, a: 0, man: 0, mine: 0, submit: 0, act: 0 };
  var BK_EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/;
  var BK_PHONE = /^[0-9+\-()\s]{6,30}$/;

  function bkAv() { return { status: 'idle', key: '', from: '', to: '', maxDay: '', slots: [], truncated: false, next: '', canContinue: false, moreBusy: false, moreError: '', error: '', beyond: false }; }
  function bkInit() {
    return {
      rules: { status: 'idle', data: null },          // idle | loading | ready | off (404) | error
      svc: { status: 'idle', list: [], error: '' },
      staff: { status: 'idle', list: [], error: '' },
      step: 'service', serviceId: 0, staffId: -1,     // staffId: -1 = not chosen yet, 0 = anyone
      av: bkAv(), day: '', slot: null, notice: '',
      form: { name: '', email: '', phone: '', note: '' }, agree: false, errors: {},
      submit: { status: 'idle', error: '', unknown: false },
      done: null,                                     // { appt, token, copy: '' | 'ok' | 'fail' }
      man: { tokenInput: '', token: '', status: 'idle', appt: null, error: '' },
      mine: { status: 'idle', list: [], error: '' },
      act: null,                                      // the one open change on a booking
      outcome: null,                                  // { key, text }: the last finished change, shown on that booking
      focus: '', selectToken: false, keepFlow: false, wantStart: '', logoutAsked: false
    };
  }
  state.bk = bkInit();

  // Main navigation entries show only while settings answer 200 AND the site accepts bookings (a flag turned on must not put a
  // "booking" link on every site that has not set it up). The manage page stays reachable by its address, and the member's own list
  // is linked whenever the module answers (an existing booking stays reachable while new ones are paused).
  function bkEnabled() { return state.bk.rules.status === 'ready' && !!state.bk.rules.data.accepting; }
  function bkModuleOn() { return state.bk.rules.status === 'ready'; }
  function bkRules() { return state.bk.rules.data || {}; }
  function bkTz() { return bkRules().timezone || ''; }
  function bkToday() { return Commerce.booking.todayKey(bkTz()); }
  // How long to wait, in plain words, from a Retry-After in seconds (the platform may ask for anything up to a day or more).
  function bkWait(sec) {
    if (!(sec > 0)) return '';
    if (sec < 90) return sec + ' 秒';
    if (sec < 5400) return Math.ceil(sec / 60) + ' 分鐘';
    if (sec < 129600) return '約 ' + Math.ceil(sec / 3600) + ' 小時';
    return '約 ' + Math.ceil(sec / 86400) + ' 天';
  }
  function bkErrText(r) {
    var t = BK_ERR[r && r.reason] || BK_ERR.api;
    if (r && (r.reason === 'rate_limited' || r.reason === 'limit_reached') && r.retryAfter > 0) t += '建議等待 ' + bkWait(r.retryAfter) + '後再試。';
    return t;
  }
  function bkAnnounce(text) {
    var el = document.getElementById('live');
    if (!el) return;
    el.textContent = '';
    setTimeout(function () { el.textContent = text; }, 30);
  }
  function bkMoney(minor, cur, zeroText) {
    if (minor === 0) return zeroText;
    var t = Commerce.booking.money(minor, cur);
    return t || '金額暫時無法顯示（網站沒有提供幣別）';
  }
  function bkCurrencyOf(a) {
    if (a.currency) return a.currency;
    var s = find(state.bk.svc.list, function (x) { return x.id === a.serviceId; });
    return s ? s.currency : '';
  }
  function bkService() { return find(state.bk.svc.list, function (s) { return s.id === state.bk.serviceId; }); }
  function bkStaffName(id) { var s = find(state.bk.staff.list, function (x) { return x.id === id; }); return s ? s.name : ''; }
  function bkText(s) { return String(s == null ? '' : s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' '); }

  /* ---------- loading ---------- */

  function bkLoadRules() {
    var b = state.bk, n = ++bkSeq.rules;
    if (b.rules.status !== 'ready') b.rules.status = 'loading';
    return Commerce.booking.rules().then(function (r) {
      if (n !== bkSeq.rules) return;
      if (r.ok) { b.rules = { status: 'ready', data: r.rules }; }
      else if (r.reason === 'unavailable') { b.rules = { status: 'off', data: null }; }
      else if (b.rules.status !== 'ready') { b.rules = { status: 'error', data: null, reason: r.reason }; }
      render();
    });
  }
  // The rules came back usable and the site accepts bookings: a 404 on a sub-resource then means that item is unavailable, not the whole module.
  function bkOpen() { var r = state.bk.rules; return r.status === 'ready' && !!r.data.accepting; }

  function bkLoadServices() {
    var b = state.bk, n = ++bkSeq.svc;
    if (b.svc.status !== 'ready') b.svc = { status: 'loading', list: [], error: '' };   // a list already shown stays while it refreshes
    Commerce.booking.services().then(function (r) {
      if (n !== bkSeq.svc) return;
      if (r.ok) b.svc = { status: 'ready', list: r.services, error: '' };
      else if (r.reason === 'unavailable') {
        // 404: the module is off or not accepting (the gate then shows) - or just no service is offered right now (retry + owner contact)
        b.svc = { status: 'loading', list: [], error: '' };
        bkLoadRules().then(function () {
          if (n !== bkSeq.svc) return;
          b.svc = bkOpen() ? { status: 'error', list: [], error: '目前無法載入服務，請稍後再試，或聯絡網站擁有者。' } : { status: 'idle', list: [], error: '' };
          render();
        });
        return;
      }
      else b.svc = { status: 'error', list: [], error: bkErrText(r) };
      render();
    });
  }

  function bkLoadStaff() {
    var b = state.bk, n = ++bkSeq.staff;
    b.staff = { status: 'loading', list: [], error: '' };
    Commerce.booking.staff(b.serviceId).then(function (r) {
      if (n !== bkSeq.staff) return;
      if (r.ok) b.staff = { status: 'ready', list: r.staff, error: '' };
      else b.staff = { status: 'error', list: [], error: bkErrText(r) };
      render();
    });
  }

  // Another person at this screen (sign-out, or a different member): nothing of the previous visitor's flow, credential or bookings stays.
  // The site's rules are not personal and stay. Every in-flight answer is dropped by its sequence number.
  function bkResetAll() {
    var rules = state.bk.rules;
    for (var k in bkSeq) bkSeq[k]++;
    state.bk = bkInit();
    state.bk.rules = rules;
    bkFrag = '';
  }

  function bkReset() {
    var b = state.bk;
    bkSeq.svc++; bkSeq.staff++; bkSeq.w++; bkSeq.submit++;
    b.step = 'service'; b.serviceId = 0; b.staffId = -1; b.av = bkAv(); b.day = ''; b.slot = null; b.notice = '';
    b.form.note = ''; b.agree = false; b.errors = {}; b.submit = { status: 'idle', error: '', unknown: false };
    b.staff = { status: 'idle', list: [], error: '' };
  }

  // `keepFlow` is set when the visitor leaves the flow on purpose to sign in or register (bkLogin, or a sign-in that timed out on
  // sending) and consumed here: coming back keeps what was chosen and typed. Any other way in starts a fresh flow.
  var BK_AUTH_ROUTES = ['login', 'register', 'forgot', 'reset', 'account', 'verify', 'booking'];
  function bkEnter(prevRoute) {
    var b = state.bk, keep = b.keepFlow;
    b.keepFlow = false;
    if (!b.done && !keep && prevRoute !== 'booking') bkReset();
    bkLoadRules();   // always refresh: the owner may have paused bookings since the last visit
    if (!b.done) bkLoadServices();
  }

  /* ---------- availability (the wizard "w" and a reschedule "a" share this) ---------- */

  function pkHolder(scope) { return scope === 'w' ? state.bk : state.bk.act; }
  function pkParams(scope) {
    if (scope === 'w') return { serviceId: state.bk.serviceId, staffId: state.bk.staffId > 0 ? state.bk.staffId : 0 };
    var a = state.bk.act && state.bk.act.appt;
    return a ? { serviceId: a.serviceId, staffId: a.staffId } : { serviceId: 0, staffId: 0 };
  }
  function pkLen(p) { return p.staffId > 0 ? 14 : 7; }   // the platform allows 7 days without a person and 31 with one

  // Load one window of days starting at `from`. append=true loads the next page of the SAME window (after = next_after).
  function pkLoad(scope, from, append) {
    var h = pkHolder(scope), p = pkParams(scope);
    if (!h) return;
    var today = bkToday(), maxDay = Commerce.booking.addDays(today, bkRules().maxAdvanceDays || 30);
    var to, sig;
    if (append) {   // "load more" continues the SAME window, whatever today is by now (the site's midnight may have passed)
      from = h.av.from; to = h.av.to; sig = h.av.key;
    } else {
      if (!from || Commerce.booking.diffDays(today, from) < 0) from = today;
      to = Commerce.booking.addDays(from, pkLen(p) - 1);
      if (Commerce.booking.diffDays(to, maxDay) < 0) to = maxDay;
      sig = [p.serviceId, p.staffId, from, to].join('|');
    }
    var n = ++bkSeq[scope];
    if (!append) {
      h.av = bkAv(); h.av.from = from; h.av.to = to; h.av.maxDay = maxDay; h.av.key = sig; h.day = ''; h.slot = null;
      if (Commerce.booking.diffDays(from, to) < 0) { h.av.status = 'ready'; h.av.beyond = true; render(); return; }
      h.av.status = 'loading';
    } else {
      h.av.moreBusy = true; h.av.moreError = '';
    }
    var after = append ? h.av.next : '';
    render();
    Commerce.booking.availability({ serviceId: p.serviceId, staffId: p.staffId || undefined, from: h.av.from, to: h.av.to, after: after || undefined }).then(function (r) {
      var cur = pkHolder(scope);
      if (n !== bkSeq[scope] || !cur || cur.av.key !== sig) return;   // a newer request (another service, person or window) owns the screen
      var av = cur.av;
      if (!r.ok) {
        if (r.reason === 'unavailable') {
          // 404: the module is off / not accepting (re-read the rules: the gate then shows), or this service or person is no longer
          // offered. Never leave "loading" on screen.
          if (scope === 'a') { av.status = 'error'; av.error = '目前無法線上改期，請聯絡網站擁有者。'; render(); return; }
          av.status = 'loading';
          bkLoadRules().then(function () {
            var c2 = pkHolder(scope);
            if (n !== bkSeq[scope] || !c2 || c2.av.key !== sig) return;
            if (bkOpen()) { c2.av.status = 'error'; c2.av.error = '目前無法載入時段，這項服務或人員可能已不提供。請重新載入，或回上一步重新選擇。'; }
            render();
          });
          return;
        }
        if (append) { av.moreBusy = false; av.moreError = bkErrText(r); }
        else { av.status = 'error'; av.error = bkErrText(r); }
        render();
        return;
      }
      var seen = {}, merged = append ? av.slots.slice() : [];
      merged.forEach(function (s) { seen[s.staffId + '|' + s.startsAt] = true; });
      r.slots.forEach(function (s) { var k = s.staffId + '|' + s.startsAt; if (!seen[k]) { seen[k] = true; merged.push(s); } });
      merged.sort(function (x, y) { return Date.parse(x.startsAt) - Date.parse(y.startsAt) || x.staffId - y.staffId; });
      av.slots = merged; av.truncated = r.truncated; av.next = r.nextAfter; av.canContinue = r.canContinue;
      av.moreBusy = false; av.moreError = ''; av.status = 'ready';
      if (cur.day && (Commerce.booking.diffDays(av.from, cur.day) < 0 || Commerce.booking.diffDays(cur.day, av.to) < 0)) cur.day = '';
      if (scope === 'w' && cur.wantStart) {   // the visitor's chosen start, re-checked after a taken-slot answer: kept only if it still exists
        var want = cur.wantStart; cur.wantStart = '';
        var keep = find(pkStarts(av.slots), function (x) { return x.startsAt === want; });
        if (keep) { cur.slot = keep; cur.day = Commerce.booking.dayKey(keep.startsAt, bkTz()); }
        else cur.notice = '這個時段已經沒有空位了，請改選別的時段。你填的資料都還在。';
      }
      if (!cur.day) {
        var first = pkDays(cur).filter(function (d) { return d.count > 0; })[0];
        cur.day = first ? first.key : '';
      }
      bkAnnounce(merged.length ? '已載入可預約時段' : '這段期間沒有可預約時段');
      render();
    });
  }

  // One entry per distinct start (several people may share it): { startsAt, endsAt, staffIds }.
  function pkStarts(slots) {
    var map = {}, out = [];
    slots.forEach(function (s) {
      var e = map[s.startsAt];
      if (!e) { e = map[s.startsAt] = { startsAt: s.startsAt, endsAt: s.endsAt, staffIds: [] }; out.push(e); }
      if (e.staffIds.indexOf(s.staffId) < 0) e.staffIds.push(s.staffId);
    });
    return out;
  }
  // Days of the loaded window with their counts. `complete` is false for a day the platform has not finished listing (truncated).
  function pkDays(h) {
    var av = h.av, tz = bkTz(), starts = pkStarts(av.slots), days = [];
    if (!av.from || !av.to) return days;
    var lastLoaded = starts.length ? Commerce.booking.dayKey(starts[starts.length - 1].startsAt, tz) : '';
    var counts = {};
    starts.forEach(function (s) { var k = Commerce.booking.dayKey(s.startsAt, tz); counts[k] = (counts[k] || 0) + 1; });
    for (var k = av.from; k && Commerce.booking.diffDays(k, av.to) >= 0; k = Commerce.booking.addDays(k, 1)) {
      var complete = !av.truncated || (lastLoaded && Commerce.booking.diffDays(k, lastLoaded) > 0);
      days.push({ key: k, count: counts[k] || 0, complete: !!complete });
    }
    return days;
  }

  function pkView(scope) {
    var h = pkHolder(scope), av = h.av, tz = bkTz(), z = Commerce.booking.zone(tz);
    var tzLine = '<p class="bk-tz">時間以網站時區顯示：<strong>' + esc(Commerce.booking.zoneName(tz)) + '</strong>' +
      (z.known ? '，可能和你裝置的時區不同。' : '。網站沒有提供時區，下方時間是 UTC，請向網站擁有者確認。') + '</p>';
    function winNav(disable) {
      var prevOk = !disable && Commerce.booking.diffDays(bkToday(), av.from) > 0, nextOk = !disable && Commerce.booking.diffDays(av.to, av.maxDay) > 0;
      return '<div class="bk-winnav">' +
        '<button class="rule-link" type="button" data-act="pkWin" data-k="bk_win_' + scope + '_prev" data-a="' + scope + '|prev"' + (prevOk ? '' : ' aria-disabled="true"') + '>較早的日期</button>' +
        '<span class="mono">' + esc(Commerce.booking.dayLabel(av.from) + ' – ' + Commerce.booking.dayLabel(av.to)) + '</span>' +
        '<button class="rule-link" type="button" data-act="pkWin" data-k="bk_win_' + scope + '_next" data-a="' + scope + '|next"' + (nextOk ? '' : ' aria-disabled="true"') + '>較晚的日期</button>' +
      '</div>';
    }
    if (av.status === 'loading' && av.from) return tzLine + winNav(true) + '<div class="empty-state" role="status">載入可預約時段中…</div>';   // the buttons stay (keyboard focus keeps its place)
    if (av.status === 'loading' || av.status === 'idle') return tzLine + '<div class="empty-state" role="status">載入可預約時段中…</div>';
    if (av.status === 'error') {
      return tzLine + '<div class="empty-state bk-state">' + esc(av.error) +
        '<br><button class="rule-link" type="button" data-act="pkRetry" data-k="bk_retry_' + scope + '" data-a="' + scope + '">重新載入</button></div>';
    }
    var days = pkDays(h), nextOk = Commerce.booking.diffDays(av.to, av.maxDay) > 0;
    var nav = winNav(false);
    if (av.beyond) return tzLine + nav + '<div class="empty-state bk-state">超過可預約的期間（最遠 ' + esc(bkRules().maxAdvanceDays) + ' 天內）。</div>';
    var anyDay = days.some(function (d) { return d.count > 0; });
    var dayBtns = '<div class="bk-days" role="group" aria-label="選擇日期">' + days.map(function (d) {
      var label = d.count ? d.count + (d.complete ? '' : '+') + ' 個時段' : (d.complete ? '無時段' : '尚未載入');
      var on = h.day === d.key;
      return '<button type="button" class="' + cls('bk-day', on && 'is-on') + '" data-act="pkDay" data-k="bk_day_' + scope + '_' + d.key + '" data-a="' + scope + '|' + d.key + '" aria-pressed="' + on + '"' +
        (!d.count && d.complete ? ' disabled' : '') + '><span>' + esc(Commerce.booking.dayLabel(d.key)) + '</span><span class="bk-day__n">' + esc(label) + '</span></button>';
    }).join('') + '</div>';
    var body = '';
    if (!anyDay && !av.truncated) {
      body = '<div class="empty-state bk-state">這段期間沒有可預約的時段。' + (nextOk ? '<br><button class="rule-link" type="button" data-act="pkWin" data-k="bk_win_' + scope + '_next2" data-a="' + scope + '|next">看較晚的日期</button>' : '') + '</div>';
    } else if (!anyDay && av.truncated) {
      body = '<div class="empty-state bk-state">時段還沒有載完，目前載入的部分沒有可選的時段，請繼續載入。</div>';
    } else if (h.day) {
      var starts = pkStarts(av.slots).filter(function (s) { return Commerce.booking.dayKey(s.startsAt, tz) === h.day; });
      var labels = {}; starts.forEach(function (s) { var t = Commerce.booking.timeLabel(s.startsAt, tz); labels[t] = (labels[t] || 0) + 1; });
      body = '<div class="bk-slots" role="group" aria-label="' + esc(Commerce.booking.dayLabelLong(h.day)) + ' 的可預約時段">' + starts.map(function (s) {
        var t = Commerce.booking.timeLabel(s.startsAt, tz), dup = labels[t] > 1;
        var on = !!(h.slot && h.slot.startsAt === s.startsAt);
        return '<button type="button" class="' + cls('bk-slot', on && 'is-on') + '" data-act="pkSlot" data-k="bk_slot_' + scope + '_' + esc(s.startsAt) + '" data-a="' + scope + '|' + esc(s.startsAt) + '" aria-pressed="' + on + '">' +
          esc(t + (dup ? ' ' + Commerce.booking.offsetLabel(s.startsAt, tz) : '')) + '<span class="bk-slot__end">' + esc(Commerce.booking.range(s.startsAt, s.endsAt, tz)) + '</span></button>';
      }).join('') + '</div>';
      var cur = days.filter(function (d) { return d.key === h.day; })[0];
      if (cur && !cur.complete) body += '<p class="bk-hint">這一天的時段還沒有載完，請按「載入更多時段」。</p>';
    } else body = '<p class="bk-hint">請先選一個日期。</p>';
    var more = '';
    if (av.truncated) {
      more = av.canContinue
        ? '<div class="bk-more"><button class="rule-link" type="button" data-act="pkMore" data-k="bk_more_' + scope + '" data-a="' + scope + '"' + (av.moreBusy ? ' aria-disabled="true"' : '') + '>' + (av.moreBusy ? '載入中…' : '載入更多時段') + '</button>' +
          (av.moreError ? '<div class="field-error" role="alert">' + esc(av.moreError) + '</div>' : '') + '</div>'
        : '<p class="bk-hint">時段太多，只列出了一部分。請改選較短的日期範圍或指定人員。</p>';
    }
    return tzLine + nav + dayBtns + '<div class="bk-slotbox">' + body + '</div>' + more;
  }

  /* ---------- the flow ---------- */

  function bkSteps(cur) {
    var i = BK_STEPS.indexOf(cur);
    return '<ol class="bk-steps" aria-label="預約步驟">' + BK_STEPS.map(function (s, k) {
      return '<li' + (k === i ? ' aria-current="step"' : '') + ' class="' + cls(k < i && 'is-past', k === i && 'is-now') + '"><span class="mono">' + (k + 1) + '</span> ' + esc(BK_STEP_LABEL[s]) + (k < i ? '<span class="bk-sr">（已完成）</span>' : '') + '</li>';
    }).join('') + '</ol>';
  }
  function bkShell(inner) {
    return '<div class="simple-page bk-page"><h1>線上預約</h1>' + inner + '</div>';
  }
  function bkStateBox(title, text, extra) {
    return bkShell('<div class="empty-state bk-state"><h2 class="bk-h2" tabindex="-1" data-k="bk_h2" data-bkfocus>' + esc(title) + '</h2><p>' + esc(text) + '</p>' + (extra || '') + '</div>');
  }
  var BK_HOME = '<a class="rule-link" href="#/">回到首頁</a>';
  // Why the rules could not be read: only a dead connection is "check your network".
  function bkRulesErrText(r) {
    if (r.reason === 'offline') return '網路連線失敗，請檢查網路後再試一次。';
    if (r.reason === 'forbidden') return '目前無法使用線上預約，請聯絡網站擁有者。';
    if (r.reason === 'rate_limited') return '操作太頻繁，請稍後再試。';
    return '伺服器暫時無法處理，請稍後再試。';
  }

  function bkGate() {   // the screens that replace the flow when it cannot be used; '' = go on
    var r = state.bk.rules;
    if (r.status === 'idle' || r.status === 'loading') return bkShell('<div class="empty-state" role="status">載入中…</div>');
    if (r.status === 'off') return bkStateBox('目前沒有開放線上預約', '這個網站目前沒有提供線上預約功能。', BK_HOME);
    if (r.status === 'error') return bkStateBox('暫時無法確認預約是否開放', bkRulesErrText(r), '<button class="rule-link" type="button" data-act="bkRetryRules">重新載入</button>');
    if (!r.data.accepting) {
      return bkStateBox('目前暫停接受預約', '網站擁有者暫時沒有開放新的預約，請稍後再回來看看。已經有預約的話，仍可用管理憑證查詢、改期或取消。',
        '<p><a class="rule-link" href="#/booking/manage">已有預約？用管理憑證查詢、改期或取消</a></p>' + BK_HOME);
    }
    return '';
  }

  function bkRadio(name, value, checked, title, extra) {
    return '<label class="' + cls('bk-choice', checked && 'is-on') + '">' +
      '<input type="radio" name="bk-' + name + '" value="' + esc(value) + '" data-k="bk_' + name + '_' + esc(value) + '" data-act="input:bk:' + name + '"' + (checked ? ' checked' : '') + '>' +
      '<span class="bk-choice__body"><span class="bk-choice__title">' + esc(title) + '</span>' + extra + '</span></label>';
  }

  function bkServiceStep() {
    var b = state.bk, s = b.svc;
    if (s.status === 'loading' || s.status === 'idle') return '<div class="empty-state" role="status">載入服務中…</div>';
    if (s.status === 'error') return '<div class="empty-state bk-state">' + esc(s.error) + '<br><button class="rule-link" type="button" data-act="bkRetrySvc">重新載入</button></div>';
    if (!s.list.length) return '<div class="empty-state bk-state">目前沒有可預約的服務。請稍後再回來看看。<br>' + BK_HOME + '</div>';
    return '<fieldset class="bk-fieldset"><legend class="bk-legend">請選一項服務</legend>' + s.list.map(function (v) {
      var price = bkMoney(v.price, v.currency, '免費'), dep = v.deposit > 0 ? '訂金 ' + bkMoney(v.deposit, v.currency, '') : '不需訂金';
      return bkRadio('svc', v.id, b.serviceId === v.id, v.name,
        (v.description ? '<span class="bk-choice__desc">' + esc(bkText(v.description)) + '</span>' : '') +
        '<span class="bk-choice__meta">' + esc((v.durationMinutes ? v.durationMinutes + ' 分鐘' : '時長未提供') + '　價格 ' + price + '　' + dep) + '</span>');
    }).join('') + '</fieldset>' + (b.errors.svc ? '<div class="field-error" role="alert">' + esc(b.errors.svc) + '</div>' : '') +
    '<div class="auth-actions"><button class="btn-primary auth-btn" type="submit">下一步：選人員</button></div>';
  }

  function bkStaffStep() {
    var b = state.bk, s = b.staff;
    if (s.status === 'loading' || s.status === 'idle') return '<div class="empty-state" role="status">載入人員中…</div>';
    if (s.status === 'error') return '<div class="empty-state bk-state">' + esc(s.error) + '<br><button class="rule-link" type="button" data-act="bkRetryStaff">重新載入</button></div>';
    if (!s.list.length) return '<div class="empty-state bk-state">這項服務目前沒有可預約的人員。請回上一步選別的服務，或稍後再試。</div>';
    var opts = bkRadio('staff', '0', b.staffId === 0, '不指定（任何人）', '<span class="bk-choice__desc">由系統安排有空的人；一次最多查 7 天的時段。</span>') +
      s.list.map(function (p) {
        return bkRadio('staff', p.id, b.staffId === p.id, p.name, p.bio ? '<span class="bk-choice__desc">' + esc(bkText(p.bio)) + '</span>' : '');
      }).join('');
    return '<fieldset class="bk-fieldset"><legend class="bk-legend">請選擇人員</legend>' + opts + '</fieldset>' +
      (b.errors.staff ? '<div class="field-error" role="alert">' + esc(b.errors.staff) + '</div>' : '') +
      '<div class="auth-actions"><button class="btn-primary auth-btn" type="submit">下一步：選時段</button></div>';
  }

  function bkTimeStep() {
    var b = state.bk;
    return (b.notice ? '<div class="auth-notice" role="alert">' + esc(b.notice) + '</div>' : '') + pkView('w') +
      (b.errors.slot ? '<div class="field-error" role="alert">' + esc(b.errors.slot) + '</div>' : '') +
      '<div class="auth-actions"><button class="btn-primary auth-btn" type="submit">下一步：聯絡資料</button></div>';
  }

  function bkField(label, key, o) {
    o = o || {};
    var b = state.bk, err = b.errors[key], locked = b.submit.status === 'pending';
    var id = 'bk-f-' + key;
    var control = o.area
      ? '<textarea class="field-input bk-area" id="' + id + '" rows="3" maxlength="500" data-k="bk_' + key + '" data-act="input:bk:' + key + '"' + (locked ? ' disabled' : '') + '>' + esc(b.form[key]) + '</textarea>'
      : '<input class="field-input" id="' + id + '" type="' + (o.type || 'text') + '" data-k="bk_' + key + '" data-act="input:bk:' + key + '" value="' + esc(b.form[key]) + '"' +
        (o.autocomplete ? ' autocomplete="' + o.autocomplete + '"' : '') + (o.inputmode ? ' inputmode="' + o.inputmode + '"' : '') + ' maxlength="' + (o.max || 100) + '"' +
        (locked ? ' disabled' : '') + (err ? ' aria-invalid="true" aria-describedby="' + id + '-e"' : '') + '>';
    return '<div><label class="field-label" for="' + id + '">' + esc(label) + '</label>' + control +
      (err ? '<div class="field-error" id="' + id + '-e" role="alert">' + esc(err) + '</div>' : '') + '</div>';
  }

  function bkContactStep() {
    var b = state.bk, member = state.acct.signedIn;
    return (member
      ? '<div class="auth-notice">' + (state.acct.email ? '以會員身分預約，使用會員 email：<strong>' + esc(state.acct.email) + '</strong>。' : '以會員身分預約。你的帳號沒有 email，請填寫電話。') + '</div>'
      : '<p class="lede bk-lede">請留下 email 或電話（至少一項），網站擁有者會用它聯絡你。<a class="rule-link" href="#/login" data-act="bkLogin">已是會員？登入後預約</a></p>') +
      '<div class="fields">' +
        bkField('姓名', 'name', { autocomplete: 'name' }) +
        (member ? '' : bkField('Email', 'email', { type: 'email', autocomplete: 'email', inputmode: 'email', max: 254 })) +
        bkField(member && state.acct.email ? '電話（選填）' : '電話', 'phone', { type: 'tel', autocomplete: 'tel', inputmode: 'tel', max: 30 }) +
        bkField('備註（選填）', 'note', { area: true }) +
      '</div>' +
      (b.errors.contact ? '<div class="field-error" role="alert">' + esc(b.errors.contact) + '</div>' : '') +
      '<div class="auth-actions"><button class="btn-primary auth-btn" type="submit">下一步：確認內容</button></div>';
  }

  function bkRulesBlock(svc) {
    var r = bkRules(), items = [];
    items.push(r.autoConfirm ? '送出後預約立即成立（需要訂金的服務，要先付訂金才會確認）。'
      : '送出後狀態是「待確認」，網站擁有者確認後預約才成立；一段時間內沒有被確認，系統可能自動取消。');
    items.push(r.cancelCutoffHours > 0
      ? '取消：已確認的預約，開始前 ' + r.cancelCutoffHours + ' 小時內不能自行取消；待確認的預約可以隨時撤回。'
      : '取消：待確認與已確認的預約都可以自行取消。');
    items.push(r.maxReschedules > 0
      ? '改期：開始前 ' + r.rescheduleCutoffHours + ' 小時內不能自行改期，最多可自行改期 ' + r.maxReschedules + ' 次。'
      : '改期：這個網站不開放自行改期，需要變更請取消後重新預約，或聯絡網站擁有者。');
    if (svc.deposit > 0) {
      items.push('訂金：這項服務需要訂金 ' + bkMoney(svc.deposit, svc.currency, '') + '。這個網站不線上收款，預約成立前的狀態會是「等訂金」，請依網站擁有者的說明付款。' +
        (r.depositRefundable ? '取消時，訂金依規則會退還（實際退款由網站擁有者處理）。' : '取消時，訂金依規則不退還。'));
    } else items.push('訂金：這項服務不需要訂金。');
    items.push('管理憑證：送出後會顯示一組管理憑證，用來查詢、改期與取消。憑證只顯示一次，信件也不會附上，請務必自己保存。');
    return '<section class="account-card bk-rules" aria-labelledby="bk-rules-h"><h3 class="bk-h3" id="bk-rules-h">取消、改期與訂金規則</h3><ul class="bk-list">' +
      items.map(function (t) { return '<li>' + esc(t) + '</li>'; }).join('') + '</ul>' +
      (r.policyText ? '<p class="bk-policy">' + esc(bkText(r.policyText)) + '</p>' : '') + '</section>';
  }

  function bkSummaryRows(b) {
    var svc = bkService() || {}, tz = bkTz(), staffName = b.staffId > 0 ? bkStaffName(b.staffId) : '不指定（由系統安排）';
    return '<div class="account-rows">' +
      '<div class="account-row"><span>服務</span><span>' + esc(svc.name || '') + '</span></div>' +
      '<div class="account-row"><span>人員</span><span>' + esc(staffName) + '</span></div>' +
      '<div class="account-row"><span>時間</span><span>' + esc(b.slot ? Commerce.booking.dateTime(b.slot.startsAt, tz, true) + '（' + Commerce.booking.range(b.slot.startsAt, b.slot.endsAt, tz) + '）' : '') + '</span></div>' +
      '<div class="account-row"><span>價格</span><span>' + esc(bkMoney(svc.price || 0, svc.currency, '免費')) + '</span></div>' +
      '<div class="account-row"><span>訂金</span><span>' + esc((svc.deposit || 0) > 0 ? bkMoney(svc.deposit, svc.currency, '') : '不需訂金') + '</span></div>' +
    '</div>';
  }

  function bkReviewStep() {
    var b = state.bk, sub = b.submit, pending = sub.status === 'pending', svc = bkService() || {};
    var who = [b.form.name].concat(state.acct.signedIn ? [state.acct.email] : [b.form.email, b.form.phone]).filter(Boolean);
    return '<div class="account-card bk-summary">' + bkSummaryRows(b) +
      '<div class="account-rows"><div class="account-row"><span>聯絡</span><span>' + esc(who.join('、')) + '</span></div></div></div>' +
      bkRulesBlock(svc) +
      '<label class="auth-check bk-agree"><input type="checkbox" data-k="bk_agree" data-act="input:bk:agree"' + (b.agree ? ' checked' : '') + (pending ? ' disabled' : '') + ' aria-describedby="bk-agree-e"> 我已閱讀並了解以上規則</label>' +
      (b.errors.agree ? '<div class="field-error" id="bk-agree-e" role="alert">' + esc(b.errors.agree) + '</div>' : '') +
      (sub.error ? '<div class="submit-status is-error" role="alert">' + esc(sub.error) + '</div>' : '') +
      (pending ? '<div class="submit-status is-pending" role="status">送出中，請稍候…</div>' : '') +
      '<div class="auth-actions"><button class="btn-primary auth-btn" type="submit"' + (pending ? ' disabled aria-disabled="true"' : '') + '>' +
        (pending ? '送出中…' : (sub.unknown ? '仍要送出預約' : '確認並送出預約')) + '</button></div>';
  }

  function bkStepTitle(step) {
    return { service: '選擇服務', staff: '選擇人員', time: '選擇日期與時段', contact: '填寫聯絡資料', review: '確認內容並送出' }[step];
  }

  function bkFlowView() {
    var gate = bkGate();
    if (gate) return gate;
    var b = state.bk;
    if (b.done) return bkDoneView();
    var body = { service: bkServiceStep, staff: bkStaffStep, time: bkTimeStep, contact: bkContactStep, review: bkReviewStep }[b.step]();
    var summary = '';
    if (b.step !== 'service' && bkService()) {
      summary = '<p class="bk-picked">已選：' + esc(bkService().name) + (b.staffId >= 0 && b.step !== 'staff' ? '／' + esc(b.staffId > 0 ? bkStaffName(b.staffId) : '不指定人員') : '') +
        (b.slot && (b.step === 'contact' || b.step === 'review') ? '／' + esc(Commerce.booking.dateTime(b.slot.startsAt, bkTz(), true)) : '') + '</p>';
    }
    var back = b.step === 'service' ? '' : '<button class="rule-link bk-back" type="button" data-act="bkBack"' + (b.submit.status === 'pending' ? ' disabled' : '') + '>上一步</button>';
    return bkShell(
      (state.mailbox.on ? '<div class="auth-notice" role="status" tabindex="-1" data-mailbox-ask>用會員身分預約，要先驗證 email。已經選好和填好的內容會留著。<a class="rule-link" href="#/account" data-act="mailboxLeave" data-a="#/booking">去驗證 email</a></div>' : '') +
      bkSteps(b.step) +
      '<h2 class="bk-h2" tabindex="-1" data-k="bk_h2" data-bkfocus>' + esc(bkStepTitle(b.step)) + '</h2>' + summary +
      '<form class="bk-form" data-submit="bkNext" novalidate>' + body + '</form>' + back +
      '<p class="bk-foot"><a class="rule-link" href="#/booking/manage">已有預約？用管理憑證查詢、改期或取消</a></p>');
  }

  /* ---------- done page ---------- */

  function bkDoneView() {
    var d = state.bk.done, a = d.appt, tz = bkTz(), st = BK_STATUS[a.status] || [a.status ? '狀態：' + a.status : '狀態未知', ''];
    var expire = a.pendingExpiresAt && (a.status === 'pending' || a.status === 'awaiting_payment')
      ? '<p class="bk-hint">若在 ' + esc(Commerce.booking.dateTime(a.pendingExpiresAt, tz, true)) + ' 前仍未確認，預約會被自動取消。</p>' : '';
    var depositNote = a.status === 'awaiting_payment'
      ? '<p class="bk-hint">訂金 ' + esc(bkMoney(a.deposit, bkCurrencyOf(a), '')) + '：這個網站不線上收款，請依網站擁有者的說明付款，確認收到後預約才會成立。</p>' : '';
    var copyMsg = d.copy === 'ok' ? '已複製到剪貼簿。' : (d.copy === 'fail' ? '無法自動複製。憑證已選取，請按 Ctrl+C（Mac 用 ⌘C，手機請長按）手動複製。' : '');
    return bkShell(
      '<h2 class="bk-h2" tabindex="-1" data-k="bk_h2" data-bkfocus>預約已送出：' + esc(st[0]) + '</h2>' +
      (d.warned ? '<div class="auth-notice" role="alert" tabindex="-1" data-save-first>' + esc(PAY.saveCredential) + '</div>' : '') +
      '<div class="bk-status bk-status--' + (/^[a-z_]+$/.test(a.status) ? a.status : 'x') + '"><strong>' + esc(st[0]) + '</strong>　' + esc(st[1]) + '</div>' + expire + depositNote +
      '<section class="account-card bk-token" aria-labelledby="bk-token-h"><h3 class="bk-h3" id="bk-token-h">管理憑證：請現在就保存</h3>' +
        '<p class="bk-warn"><strong>這組憑證只會出現這一次，信件也不會附上。</strong>弄丟了就無法自己查詢、改期或取消，只能聯絡網站擁有者。請複製後存到你找得到的地方（密碼管理員、備忘錄）。任何拿到憑證的人都能取消或改期這筆預約，請不要公開貼出。憑證只有在你按下「我已保存憑證，完成」後才會從畫面清除；在那之前它會留在這個頁面（登出、換會員或重新整理也會清掉）。</p>' +
        '<label class="field-label" for="bk-token">管理憑證</label>' +
        '<textarea class="field-input field-input--mono bk-tokenbox" id="bk-token" rows="3" readonly data-k="bk_token" autocomplete="off" spellcheck="false" aria-describedby="bk-copymsg">' + esc(d.token || '') + '</textarea>' +
        '<div class="auth-actions"><button class="btn-primary auth-btn" type="button" data-act="bkCopy" data-k="bk_copybtn"' + (d.token ? '' : ' disabled') + '>複製憑證</button></div>' +
        '<div class="bk-copymsg" id="bk-copymsg" role="status">' + esc(copyMsg) + '</div>' +
        (d.token ? '' : '<p class="field-error">這次沒有收到憑證。請聯絡網站擁有者確認你的預約。</p>') +
      '</section>' +
      '<div class="account-card">' + bkApptRows(a, true) + '</div>' +
      '<div class="auth-actions"><button class="btn-primary auth-btn" type="button" data-act="bkFinish">我已保存憑證，完成</button>' +
        '<button class="btn-primary auth-btn auth-btn--ghost" type="button" data-act="bkToManage" data-k="bk_tomanage">到管理頁查看這筆預約</button></div>');
  }

  /* ---------- appointment details and the changes on them (manage page and member list share these) ---------- */

  function bkApptRows(a, noZone) {
    var tz = bkTz(), st = BK_STATUS[a.status] || [a.status || '狀態未知', ''], cur = bkCurrencyOf(a);
    var r = bkRules();
    return '<div class="account-rows">' +
      '<div class="account-row"><span>服務</span><span>' + esc(a.serviceName) + '</span></div>' +
      (a.staffName ? '<div class="account-row"><span>人員</span><span>' + esc(a.staffName) + '</span></div>' : '') +
      '<div class="account-row"><span>時間</span><span>' + esc(Commerce.booking.dateTime(a.startsAt, tz, true) + '（' + Commerce.booking.range(a.startsAt, a.endsAt, tz) + '）') + '</span></div>' +
      '<div class="account-row"><span>狀態</span><span>' + esc(st[0]) + '</span></div>' +
      '<div class="account-row"><span>姓名</span><span>' + esc(a.contactName) + '</span></div>' +
      '<div class="account-row"><span>價格</span><span>' + esc(bkMoney(a.price, cur, '免費')) + '</span></div>' +
      '<div class="account-row"><span>訂金</span><span>' + esc((a.deposit > 0 ? bkMoney(a.deposit, cur, '') + '，' : '') + (BK_DEPOSIT[a.depositStatus] || '')) + '</span></div>' +
      (r.maxReschedules > 0 || a.rescheduleCount ? '<div class="account-row"><span>已改期</span><span>' + esc(a.rescheduleCount + (r.maxReschedules ? ' / ' + r.maxReschedules : '') + ' 次') + '</span></div>' : '') +
      (a.cancelledBy === 'owner' ? '<div class="account-row"><span>取消者</span><span>網站擁有者</span></div>' : (a.cancelledBy === 'system' ? '<div class="account-row"><span>取消者</span><span>系統（逾時未確認）</span></div>' : '')) +
    '</div>' + (noZone ? '' : '<p class="bk-hint">時間以 ' + esc(Commerce.booking.zoneName(tz)) + ' 顯示。</p>');
  }

  function bkActive(a) { return ['pending', 'awaiting_payment', 'confirmed'].indexOf(a.status) >= 0 && Date.parse(a.endsAt) > Date.now(); }
  // Changes are offered only before the start time (a booking that has begun can no longer be cancelled or moved by the visitor).
  function bkCanCancel(a) { return bkActive(a) && Date.parse(a.startsAt) > Date.now(); }
  // Reschedule also needs the site to allow it (max_reschedules 0 = never) and a change still left.
  function bkCanResched(a) { var m = bkRules().maxReschedules; return bkCanCancel(a) && m > 0 && a.rescheduleCount < m; }

  // The only open change: { key, kind: 'resched'|'cancel', step: 'pick'|'confirm', appt, av, day, slot, status, error, unknown }
  function bkOpenAct(key, kind) {
    var a = bkApptOf(key);
    if (!a) return;
    bkSeq.a++; bkSeq.act++;
    state.bk.act = { key: key, kind: kind, step: kind === 'resched' ? 'pick' : 'confirm', appt: a, av: bkAv(), day: '', slot: null, status: 'idle', error: '', unknown: false };
    state.bk.outcome = null;
    state.bk.focus = '[data-bkfocus-act]';
    if (kind === 'resched') pkLoad('a', bkToday(), false); else render();
    bkAnnounce(kind === 'resched' ? '改期：請選新的時段' : '取消預約：請確認');
  }
  function bkApptOf(key) {
    var b = state.bk;
    if (key === 't') return b.man.appt;
    var id = parseInt(String(key).slice(2), 10);
    return find(b.mine.list, function (x) { return x.id === id; });
  }
  function bkCloseAct() { bkSeq.a++; bkSeq.act++; state.bk.act = null; state.bk.focus = '[data-bkfocus-act-btn]'; }

  function bkActPanel(key) {
    var act = state.bk.act;
    if (!act || act.key !== key) return '';
    var a = act.appt, tz = bkTz(), r = bkRules(), pending = act.status === 'pending', cur = bkCurrencyOf(a);
    var err = act.error ? '<div class="submit-status is-error" role="alert">' + esc(act.error) + '</div>' : '';
    var busy = pending ? '<div class="submit-status is-pending" role="status">處理中，請稍候…</div>' : '';
    var again = act.unknown ? '<button class="btn-primary auth-btn auth-btn--ghost" type="button" data-act="actRefresh"' + (pending ? ' disabled' : '') + '>重新查詢目前狀態</button>' : '';
    if (act.kind === 'cancel') {
      var dep = a.depositStatus === 'paid'
        ? (r.depositRefundable ? '你已付的訂金 ' + bkMoney(a.deposit, cur, '') + '，依規則會退還（實際退款由網站擁有者處理）。' : '你已付的訂金 ' + bkMoney(a.deposit, cur, '') + '，依規則取消後不退還。')
        : (a.deposit > 0 ? '訂金尚未收到，取消後不需要再付訂金。' : '這筆預約沒有訂金。');
      return '<section class="bk-panel" aria-labelledby="bk-act-h"><h3 class="bk-h3" id="bk-act-h" tabindex="-1" data-k="bk_act_h" data-bkfocus-act>確認取消這筆預約？</h3>' +
        '<ul class="bk-list"><li>' + esc(Commerce.booking.dateTime(a.startsAt, tz, true)) + ' 的「' + esc(a.serviceName) + '」會被取消，時段釋出給別人。</li>' +
        '<li>取消後無法復原；如果還想預約，需要重新預約。</li><li>' + esc(dep) + '</li>' +
        (a.status === 'confirmed' && r.cancelCutoffHours > 0 ? '<li>已確認的預約在開始前 ' + esc(r.cancelCutoffHours) + ' 小時內不能自行取消，超過時系統會拒絕。</li>' : '') + '</ul>' +
        err + busy +
        '<div class="auth-actions"><button class="btn-primary auth-btn bk-danger" type="button" data-act="actConfirm"' + (pending ? ' disabled aria-disabled="true"' : '') + '>' + (act.unknown ? '仍要取消' : '確認取消預約') + '</button>' + again +
        '<button class="btn-primary auth-btn auth-btn--ghost" type="button" data-act="actClose"' + (pending ? ' disabled' : '') + '>先不要取消</button></div></section>';
    }
    if (act.step === 'pick') {
      return '<section class="bk-panel" aria-labelledby="bk-act-h"><h3 class="bk-h3" id="bk-act-h" tabindex="-1" data-k="bk_act_h" data-bkfocus-act>改期：選新的時段</h3>' +
        '<p class="bk-hint">目前：' + esc(Commerce.booking.dateTime(a.startsAt, tz, true)) + '。改期會保留同一位人員（' + esc(a.staffName) + '）。你目前佔用的時段不會出現在清單裡。</p>' +
        pkView('a') + (act.error ? '<div class="field-error" role="alert">' + esc(act.error) + '</div>' : '') +
        '<div class="auth-actions">' + (pkHolder('a').av.status === 'error' ? '' : '<button class="btn-primary auth-btn" type="button" data-act="actToConfirm">下一步：確認改期</button>') +
        '<button class="btn-primary auth-btn auth-btn--ghost" type="button" data-act="actClose">先不要改期</button></div></section>';
    }
    var left = r.maxReschedules ? Math.max(0, r.maxReschedules - a.rescheduleCount - 1) : 0;
    return '<section class="bk-panel" aria-labelledby="bk-act-h"><h3 class="bk-h3" id="bk-act-h" tabindex="-1" data-k="bk_act_h" data-bkfocus-act>確認改期？</h3>' +
      '<ul class="bk-list"><li>原時段：' + esc(Commerce.booking.dateTime(a.startsAt, tz, true)) + '（改期成功後釋出）</li>' +
      '<li>新時段：<strong>' + esc(Commerce.booking.dateTime(act.slot.startsAt, tz, true)) + '</strong></li>' +
      '<li>這會用掉一次改期機會' + (r.maxReschedules ? '，改完之後還能再自行改期 ' + left + ' 次' : '') + '。</li>' +
      (a.deposit > 0 ? '<li>訂金（' + esc(bkMoney(a.deposit, cur, '')) + '）目前狀態：' + esc(BK_DEPOSIT[a.depositStatus] || '') + '。改期不會自動退款，訂金如何沿用請依網站擁有者的說明。</li>' : '') +
      '<li>如果新時段在你確認前被別人預約走，系統會拒絕，你的原預約不受影響。</li></ul>' + err + busy +
      '<div class="auth-actions"><button class="btn-primary auth-btn" type="button" data-act="actConfirm"' + (pending ? ' disabled aria-disabled="true"' : '') + '>' + (act.unknown ? '仍要改期' : '確認改期') + '</button>' + again +
      '<button class="btn-primary auth-btn auth-btn--ghost" type="button" data-act="actBackPick"' + (pending ? ' disabled' : '') + '>回去重選時段</button></div></section>';
  }

  function bkApptCard(a, key) {
    var o = state.bk.outcome, act = state.bk.act;
    var open = act && act.key === key;
    var buttons = '';
    if (bkCanCancel(a) && !open) {
      buttons = '<div class="auth-actions">' +
        (bkCanResched(a) ? '<button class="btn-primary auth-btn" type="button" data-act="actOpen" data-a="' + key + '|resched" data-bkfocus-act-btn>改期</button>' : '') +
        '<button class="btn-primary auth-btn auth-btn--ghost" type="button" data-act="actOpen" data-a="' + key + '|cancel"' + (bkCanResched(a) ? '' : ' data-bkfocus-act-btn') + '>取消預約</button></div>' +
        (bkCanResched(a) ? '' : '<p class="bk-hint">' + (bkRules().maxReschedules > 0 ? '改期次數已用完，' : '這個網站不開放自行改期，') + '需要變更請取消後重新預約，或聯絡網站擁有者。</p>');
    }
    return '<div class="account-card bk-appt">' + bkApptRows(a) +
      (o && o.key === key ? '<div class="auth-notice" role="status" tabindex="-1" data-bkfocus-out>' + esc(o.text) + '</div>' : '') +
      (open ? bkActPanel(key) : buttons) + '</div>';
  }

  /* ---------- manage with the credential ---------- */

  function bkGateManage() {
    var r = state.bk.rules;
    if (r.status === 'idle' || r.status === 'loading') return '<div class="simple-page bk-page"><h1>管理預約</h1><div class="empty-state" role="status">載入中…</div></div>';
    if (r.status === 'off') return bkStateBox('目前沒有開放線上預約', '這個網站目前沒有提供線上預約功能。', BK_HOME);
    if (r.status === 'error') return bkStateBox('暫時無法確認預約是否開放', bkRulesErrText(r), '<button class="rule-link" type="button" data-act="bkRetryRules">重新載入</button>');
    return '';
  }

  function bkManageView() {
    var gate = bkGateManage();
    if (gate) return gate;
    var m = state.bk.man, body;
    if (m.status === 'ready' && m.appt) {
      body = bkApptCard(m.appt, 't') +
        '<div class="auth-actions"><button class="btn-primary auth-btn auth-btn--ghost" type="button" data-act="manDone">結束，清除憑證</button></div>';
    } else {
      var pending = m.status === 'loading';
      body = '<form class="auth-form" data-submit="bkLookup" novalidate><div class="fields"><div>' +
        '<label class="field-label" for="bk-m-token">管理憑證</label>' +
        '<input class="field-input field-input--mono" id="bk-m-token" type="text" data-k="bk_mtoken" data-act="input:bk:mtoken" value="' + esc(m.tokenInput) + '" autocomplete="off" autocapitalize="off" spellcheck="false"' + (pending ? ' disabled' : '') + (m.error ? ' aria-invalid="true" aria-describedby="bk-m-e"' : '') + '>' +
        '<p class="bk-hint">貼上預約成功時顯示的管理憑證。信件不會附憑證。</p>' +
        (m.error ? '<div class="field-error" id="bk-m-e" role="alert">' + esc(m.error) + '</div>' : '') + '</div></div>' +
        '<div class="auth-actions"><button class="btn-primary auth-btn" type="submit"' + (pending ? ' disabled aria-disabled="true"' : '') + '>' + (pending ? '查詢中…' : '查詢預約') + '</button></div></form>';
    }
    return '<div class="simple-page bk-page"><h1>管理預約</h1>' + body +
      '<p class="bk-foot"><a class="rule-link" href="#/booking">回到預約</a></p></div>';
  }

  /* ---------- the signed-in member's own bookings ---------- */

  function bkMineView() {
    var b = state.bk, m = b.mine, body;
    if (m.status === 'loading' || m.status === 'idle') body = '<div class="empty-state" role="status">載入中…</div>';
    else if (m.status === 'error') body = '<div class="empty-state bk-state">' + esc(m.error) + '<br><button class="rule-link" type="button" data-act="bkRetryMine">重新載入</button></div>';
    else if (m.status === 'off') body = '<div class="empty-state bk-state">目前無法顯示預約紀錄：這個網站沒有開放線上預約。<br><a class="rule-link" href="#/account">回到我的帳號</a></div>';
    else if (!m.list.length) body = '<div class="empty-state bk-state">你還沒有預約。<br><a class="rule-link" href="#/booking">去預約</a></div>';
    else {
      var upcoming = m.list.filter(bkActive).sort(function (x, y) { return Date.parse(x.startsAt) - Date.parse(y.startsAt); });
      var past = m.list.filter(function (x) { return !bkActive(x); }).sort(function (x, y) { return Date.parse(y.startsAt) - Date.parse(x.startsAt); });
      body = (m.total > m.list.length ? '<div class="auth-notice" role="status">只顯示最近的 ' + esc(m.list.length) + ' 筆預約（共 ' + esc(m.total) + ' 筆）。更早的預約請聯絡網站擁有者。</div>' : '') +
        (upcoming.length ? '<h2 class="bk-h2">即將到來</h2>' + upcoming.map(function (a) { return bkApptCard(a, 'm:' + a.id); }).join('') : '<p class="bk-hint">目前沒有即將到來的預約。</p>') +
        (past.length ? '<h2 class="bk-h2">已結束或已取消</h2>' + past.map(function (a) { return bkApptCard(a, 'm:' + a.id); }).join('') : '');
    }
    return acctShell('BOOKINGS', '我的預約', body, '#/account');
  }

  function bkLoadMine() {
    var b = state.bk, n = ++bkSeq.mine;
    if (b.rules.status !== 'ready') bkLoadRules();
    b.mine = { status: 'loading', list: [], error: '' };
    Commerce.booking.listMine().then(function (r) {
      if (n !== bkSeq.mine) return;
      if (r.ok) b.mine = { status: 'ready', list: r.appointments, total: r.total, error: '' };
      else if (r.reason === 'not_found' || r.reason === 'unavailable') b.mine = { status: 'off', list: [], error: '' };
      else b.mine = { status: 'error', list: [], error: bkErrText(r) };
      render();
    });
  }

  /* ---------- booking: logic ---------- */

  function bkValidateContact() {
    var f = state.bk.form, er = {}, member = state.acct.signedIn;
    if (!f.name.trim()) er.name = '請填寫姓名';
    var em = f.email.trim(), ph = f.phone.trim();
    if (!member) {
      if (!em && !ph) er.contact = '請至少填寫 email 或電話其中一項。';
      if (em && !BK_EMAIL.test(em)) er.email = '請填寫正確的 email';
    }
    else if (!state.acct.email && !ph) er.contact = '會員帳號沒有 email，請填寫電話，網站擁有者才聯絡得到你。';
    if (ph && !BK_PHONE.test(ph)) er.phone = '請填寫正確的電話號碼';
    return er;
  }

  function bkGoStep(step) {
    var b = state.bk;
    b.step = step; b.focus = '[data-bkfocus]';
    render();
    bkAnnounce('第 ' + (BK_STEPS.indexOf(step) + 1) + ' 步：' + BK_STEP_LABEL[step]);
  }

  function bkNext() {
    var b = state.bk;
    if (b.submit.status === 'pending') return;
    b.errors = {};
    if (b.step === 'service') {
      if (!bkService()) { b.errors.svc = '請先選一項服務'; render(); return; }
      bkLoadStaff();
      bkGoStep('staff');
    } else if (b.step === 'staff') {
      if (b.staffId < 0) { b.errors.staff = '請先選擇人員，或選「不指定」'; render(); return; }
      b.notice = '';
      bkGoStep('time');
      pkLoad('w', bkToday(), false);
    } else if (b.step === 'time') {
      if (!b.slot) { b.errors.slot = '請先選一個時段'; render(); return; }
      b.notice = '';
      bkGoStep('contact');
    } else if (b.step === 'contact') {
      b.errors = bkValidateContact();
      if (Object.keys(b.errors).length) { b.focus = '[aria-invalid="true"]'; render(); bkAnnounce('有欄位需要修正'); return; }
      bkGoStep('review');
    } else if (b.step === 'review') {
      if (!b.agree) { b.errors.agree = '請先勾選，表示你已閱讀規則'; render(); bkAnnounce(b.errors.agree); return; }
      bkSubmit();
    }
  }

  function bkBack() {
    var b = state.bk, i = BK_STEPS.indexOf(b.step);
    if (i <= 0 || b.submit.status === 'pending') return;
    b.errors = {}; b.submit = { status: 'idle', error: '', unknown: false };
    bkGoStep(BK_STEPS[i - 1]);
  }

  function bkSubmit() {
    var b = state.bk;
    if (b.submit.status === 'pending') return;   // no double submit
    var staffId = b.staffId > 0 ? b.staffId : (b.slot && b.slot.staffIds[0]);
    var n = ++bkSeq.submit;
    b.submit = { status: 'pending', error: '', unknown: false };
    render();
    Commerce.booking.create({
      serviceId: b.serviceId, staffId: staffId, startsAt: b.slot.startsAt, name: b.form.name,
      email: state.acct.signedIn ? '' : b.form.email, phone: b.form.phone, note: b.form.note
    }).then(function (r) {
      if (r.ok) {   // a booking that exists is always kept, even if the visitor has moved on
        b.done = { appt: r.appointment, token: r.token, copy: '' };
        b.submit = { status: 'idle', error: '', unknown: false };
        b.form.note = ''; b.agree = false;
        bkSeq.w++; bkSeq.staff++;
        b.focus = '[data-bkfocus]';
        render();
        bkAnnounce('預約已送出，請保存管理憑證');
        return;
      }
      if (n !== bkSeq.submit || (state.route !== 'booking' && state.legalFrom !== 'booking')) { b.submit = { status: 'idle', error: '', unknown: false }; return; }
      b.submit = { status: 'error', error: bkErrText(r), unknown: false };
      if (r.maybeSent) {
        b.submit.unknown = true;
        b.submit.error = (r.reason === 'offline' ? '網路中斷或逾時，' : '伺服器沒有正常回覆，') +
          '這次預約可能已經送出，但我們無法確認。為了避免重複預約，系統不會自動重送。會員請先到「我的預約」確認；訪客請聯絡網站擁有者確認。確定沒有預約成功時，再按「仍要送出預約」。';
      } else if (r.reason === 'slot_taken') {
        var was = b.slot && b.slot.startsAt;
        b.submit = { status: 'idle', error: '', unknown: false }; b.agree = false;
        b.step = 'time'; b.slot = null;
        if (b.staffId === 0 && was) {
          // "anyone": the person picked for this start was taken, but another person may still be free at the same time. Reload the
          // times, keep the visitor's choice if it still exists, and let them confirm again: nobody else is chosen for them silently.
          b.wantStart = was;
          b.notice = '剛才安排給你的人員這個時段已被預約走了。我們重新查了時段：如果這個時間還有其他人員有空，已為你保留，請確認後再送出；你也可以改選別的時段。你填的資料都還在。';
        } else b.notice = '這個時段剛被預約走了，請重新選一個時段。你填的資料都還在。';
        pkLoad('w', b.av.from || bkToday(), false);
        b.focus = '[data-bkfocus]';
      } else if (r.reason === 'offering_gone') {
        bkOfferingGone();
      } else if (r.reason === 'invalid') {
        var f = r.fields || {};
        b.submit = { status: 'idle', error: '', unknown: false };
        if (f.starts_at) {
          b.slot = null; b.step = 'time'; b.agree = false;
          b.notice = '這個時間目前無法預約（可能太接近現在，或超出可預約的期間），請重新選擇。';
          pkLoad('w', b.av.from || bkToday(), false);
        } else {
          b.errors = {};
          if (f.name) b.errors.name = '姓名格式不正確，請修改後再送出';
          if (f.email) { if (state.acct.signedIn) b.errors.contact = '網站無法使用你的會員 email 聯絡你，請填寫電話。'; else b.errors.email = '請填寫正確的 email'; }
          if (f.phone) b.errors.phone = '請填寫正確的電話號碼';
          if (f.note) b.errors.note = '備註內容不符合規定';
          if (!Object.keys(b.errors).length) b.errors.contact = '聯絡資料有誤，請檢查後再送出。';
          b.step = 'contact'; b.agree = false;
        }
        b.focus = '[data-bkfocus]';
      } else if (r.reason === 'unavailable') {
        // 404: bookings paused / module off (re-read the rules: the gate then shows) or this service or person is gone (the real
        // platform answers 404 for that too): then say so and go back to the service choice.
        b.submit = { status: 'idle', error: '', unknown: false };
        bkLoadRules().then(function () { if (n === bkSeq.submit && bkOpen()) { bkOfferingGone(); render(); } else render(); });
      } else if (r.reason === 'auth') {
        b.submit.error = '登入已逾時。你填的資料都還在，請重新登入後再送出。';
        state.returnTo = '#/booking'; b.keepFlow = true;
      } else if (r.reason === 'email_not_verified') {   // nothing was booked; the notice at the top says what to do
        b.submit = { status: 'idle', error: '', unknown: false };
        b.focus = '[data-mailbox-ask]';
        bkAnnounce(bkErrText(r));
      }
      render();
      if (b.submit.error) bkAnnounce(b.submit.error);
    });
  }

  // The service or person is no longer offered: back to the service choice with the visitor's contact data kept.
  function bkOfferingGone() {
    var b = state.bk;
    b.submit = { status: 'idle', error: '', unknown: false }; b.step = 'service'; b.serviceId = 0; b.staffId = -1; b.slot = null; b.day = ''; b.agree = false;
    b.errors = { svc: BK_ERR.offering_gone + '你填的聯絡資料還在。' };
    bkSeq.staff++; b.staff = { status: 'idle', list: [], error: '' };
    bkLoadServices(); b.focus = '[data-bkfocus]';
  }

  function bkActOutcome(key, text) { state.bk.outcome = { key: key, text: text }; state.bk.focus = '[data-bkfocus-out]'; bkAnnounce(text); }

  function bkApplyAppt(key, a) {
    var b = state.bk;
    if (key === 't') b.man.appt = a;
    else b.mine.list = b.mine.list.map(function (x) { return x.id === a.id ? a : x; });
  }

  function bkActConfirm() {
    var b = state.bk, act = b.act;
    if (!act || act.status === 'pending') return;
    var key = act.key, a = act.appt, n = ++bkSeq.act, tz = bkTz(), tok = b.man.token;   // the credential and booking this request is FOR
    act.status = 'pending'; act.error = '';
    render();
    var p;
    if (act.kind === 'cancel') p = key === 't' ? Commerce.booking.cancel(b.man.token) : Commerce.booking.cancelMine(a.id);
    else p = key === 't' ? Commerce.booking.reschedule(b.man.token, act.slot.startsAt) : Commerce.booking.rescheduleMine(a.id, act.slot.startsAt);
    p.then(function (r) {
      var cur = state.bk.act;
      // It happened on the platform even if the visitor moved on: show it - but only on the very booking it was for (same credential, same
      // id). An answer for credential A never lands on the screen of credential B.
      var same = key === 't' ? (state.bk.man.token === tok && !!state.bk.man.appt && state.bk.man.appt.id === a.id) : true;
      if (r.ok && (cur !== act || n !== bkSeq.act)) { if (same && r.appointment && r.appointment.id === a.id) { bkApplyAppt(key, r.appointment); render(); } return; }
      if (cur !== act || n !== bkSeq.act || !same) return;
      if (r.ok) {
        bkApplyAppt(key, r.appointment);
        var kind = cur.kind;
        state.bk.act = null;
        bkActOutcome(key, kind === 'cancel'
          ? '這筆預約已取消。' + (r.appointment.deposit > 0 && r.appointment.depositStatus === 'paid' ? (r.depositRefundable ? '你已付的訂金依規則會退還，實際退款由網站擁有者處理。' : '依規則，你已付的訂金不退還。') : '')
          : '已改期到 ' + Commerce.booking.dateTime(r.appointment.startsAt, tz, true) + '。');
        render();
        return;
      }
      cur.status = 'error'; cur.error = bkErrText(r);
      if (r.maybeSent) {
        cur.unknown = true;
        cur.error = (r.reason === 'offline' ? '網路中斷或逾時，' : '伺服器沒有正常回覆，') + '這個操作可能已經完成，但我們無法確認。請按「重新查詢目前狀態」確認後，再決定要不要再試一次。';
      } else if (r.reason === 'slot_taken' || r.reason === 'invalid') {
        cur.step = 'pick'; cur.slot = null; cur.status = 'idle';
        cur.error = r.reason === 'slot_taken' ? '新的時段剛被預約走了，請重新選一個。你的原預約沒有變動。' : '這個時間目前無法預約（可能太接近現在，或超出可預約的期間），請重新選擇。';
        pkLoad('a', cur.av.from || bkToday(), false);
      } else if (r.reason === 'not_active' || r.reason === 'expired') {
        cur.unknown = true;   // the booking changed under us: offer the refresh
      }
      render();
      bkAnnounce(cur.error);
    });
  }

  // After an unknown outcome: ask the platform what the booking looks like now.
  function bkRefreshAppt() {
    var b = state.bk, act = b.act;
    if (!act) return;
    var key = act.key, n = ++bkSeq.act, tok = b.man.token;
    act.status = 'pending'; act.error = '';
    render();
    var p = key === 't' ? Commerce.booking.lookup(tok) : Commerce.booking.listMine().then(function (r) {
      if (!r.ok) return r;
      var f = find(r.appointments, function (x) { return x.id === act.appt.id; });
      return f ? { ok: true, appointment: f } : { ok: false, reason: 'not_found' };
    });
    p.then(function (r) {
      var cur = state.bk.act;
      if (cur !== act || n !== bkSeq.act || (key === 't' && state.bk.man.token !== tok)) return;
      if (r.ok) { bkApplyAppt(key, r.appointment); state.bk.act = null; bkActOutcome(key, '已更新為最新狀態，請確認上方的資料。'); }
      else { cur.status = 'error'; cur.error = bkErrText(r); }
      render();
    });
  }

  function bkLookup() {
    var m = state.bk.man;
    if (m.status === 'loading') return;
    var tok = String(m.tokenInput || '').replace(/\s+/g, '');
    if (!tok) { m.error = '請貼上管理憑證'; render(); return; }
    var n = ++bkSeq.man;
    m.status = 'loading'; m.error = '';
    render();
    Commerce.booking.lookup(tok).then(function (r) {
      if (n !== bkSeq.man) return;
      if (r.ok) { bkSeq.act++; state.bk.act = null; state.bk.outcome = null; m.token = tok; m.tokenInput = ''; m.appt = r.appointment; m.status = 'ready'; m.error = ''; state.bk.focus = '[data-bkfocus-act-btn]'; bkAnnounce('已找到預約'); }
      else { m.status = 'idle'; m.error = r.reason === 'bad_input' ? '憑證格式不正確，請重新貼上。' : bkErrText(r); }
      render();
    });
  }

  function bkManageEnter(fragToken) {
    bkSeq.man++; bkSeq.a++; bkSeq.act++;
    state.bk.act = null; state.bk.outcome = null;
    if (state.bk.rules.status !== 'ready') bkLoadRules();
    if (fragToken) {   // the credential arrived in the fragment (already removed from the address bar): look it up at once
      state.bk.man = { tokenInput: fragToken, token: '', status: 'idle', appt: null, error: '' };
      bkLookup();
      return;
    }
    var m = state.bk.man;
    if (m.tokenInput && !m.token && m.status === 'idle') { bkLookup(); return; }   // handed over from the done page
    if (!m.token) state.bk.man = { tokenInput: '', token: '', status: 'idle', appt: null, error: '' };
  }

  function bkClearToken() {
    state.bk.man = { tokenInput: '', token: '', status: 'idle', appt: null, error: '' };
    state.bk.act = null; state.bk.outcome = null; bkSeq.man++; bkSeq.act++;
  }

  // The only window between "booked" and "credential saved": a reload would lose it for good, so the browser is asked to confirm.
  window.addEventListener('beforeunload', function (e) {
    if (state.bk && state.bk.done && state.bk.done.token) { e.preventDefault(); e.returnValue = ''; }
  });

  function bkInput(name, val) {
    var b = state.bk;
    if (name === 'svc') {
      var id = parseInt(val, 10);
      if (id !== b.serviceId) { b.serviceId = id; b.staffId = -1; b.slot = null; b.day = ''; b.av = bkAv(); bkSeq.w++; bkSeq.staff++; b.staff = { status: 'idle', list: [], error: '' }; }
      delete b.errors.svc; render();
    } else if (name === 'staff') {
      var sid = parseInt(val, 10);
      if (sid !== b.staffId) { b.staffId = sid; b.slot = null; b.day = ''; b.av = bkAv(); bkSeq.w++; }
      delete b.errors.staff; render();
    } else if (name === 'agree') { b.agree = !!val; delete b.errors.agree; render(); }
    else if (name === 'mtoken') { b.man.tokenInput = String(val); if (b.man.error) { b.man.error = ''; render(); } }
    else if (name === 'name' || name === 'email' || name === 'phone' || name === 'note') {
      b.form[name] = String(val);
      if (b.errors[name] || b.errors.contact) { delete b.errors[name]; delete b.errors.contact; render(); }
    }
  }

  function bkCopy() {
    var d = state.bk.done;
    if (!d || !d.token) return;
    function failed() { d.copy = 'fail'; state.bk.selectToken = true; render(); bkAnnounce('無法自動複製，請手動選取憑證'); }
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(d.token).then(function () { d.copy = 'ok'; d.warned = false; render(); bkAnnounce('已複製管理憑證'); }, failed);
        return;
      }
    } catch (e) { /* fall through */ }
    failed();
  }

  function footer() {
    return '<footer class="site-footer"><div class="site-footer__inner">' +
      '<span>' + esc(CONTENT.brand.footer) + '</span><span>© ' + new Date().getFullYear() + '</span>' + legalLinks() +
    '</div></footer>';
  }

  function pageMain() {
    var main;
    switch (state.route) {
      case 'shop': main = shopView(); break;
      case 'product': main = productView(); break;
      case 'checkout': main = checkoutView(); break;
      case 'story': main = storyView(); break;
      case 'store': main = storeView(); break;
      case 'legal': main = legalView(); break;
      case 'favourites': main = favouritesView(); break;
      case 'search': main = searchView(); break;
      case 'account': main = accountView(); break;
      case 'login': main = loginView(); break;
      case 'register': main = registerView(); break;
      case 'forgot': main = forgotView(); break;
      case 'reset': main = resetView(); break;
      case 'verify': main = verifyView(); break;
      case 'account-orders': main = ordersView(); break;
      case 'account-order': main = orderDetailView(); break;
      case 'account-points': main = pointsView(); break;
      case 'account-addresses': main = addressesView(); break;
      case 'order-status': main = orderStatusView(); break;
      case 'booking': main = bkFlowView(); break;
      case 'booking-manage': main = bkManageView(); break;
      case 'account-bookings': main = bkMineView(); break;
      case 'cart': main = favouritesView(); break; // desktop uses the drawer
      default: main = homeView();
    }
    return main;
  }

  function desktopPage() {
    var main = pageMain();
    return '<div class="page">' + header() + '<main>' + main + '</main>' + footer() + '</div>';
  }

  /* ============================================================
     Mobile app views
     ============================================================ */


  function mCartView() {
    var lines = cartLines();
    var sub = subtotal();
    return '<div class="m-cart">' +
      '<h1 tabindex="-1">購物袋</h1>' + bagNote() +
      lines.map(function (l, i) {
        return '<div class="m-cart__line">' +
          '<div class="m-cart__thumb" style="' + imgCss(l.img) + '"></div>' +
          '<div style="flex:1">' +
            '<div class="m-cart__name">' + esc(l.name) + '</div>' +
            '<div class="m-cart__meta">' + esc(l.meta) + '</div>' + lineNote(l, i, 'm-cart__meta m-cart__note') +
            '<div class="m-qty">' +
              '<button data-act="lineDec" data-a="' + esc(l.key) + '" aria-label="減少數量">−</button>' +
              '<span>' + l.qty + '</span>' +
              '<button data-act="lineInc" data-a="' + esc(l.key) + '" aria-label="增加數量"' + (l.full ? ' disabled' : '') + '>＋</button>' +
            '</div>' +
          '</div>' +
          '<div class="m-cart__side"><span class="m-cart__amt">' + esc(l.lineText) + '</span>' +
            '<a class="drawer__remove" href="#" data-act="lineRemove" data-a="' + esc(l.key) + '" aria-label="移除 ' + esc(l.name) + '">移除</a></div>' +
        '</div>';
      }).join('') +
      (lines.length === 0 ? '<div class="m-empty">購物袋是空的<br><a class="rule-link" href="#/shop">看所有商品</a></div>' : '') +
      (lines.length ? '<div class="m-cart__sum"><span>小計</span><span>' + esc(money(sub)) + '</span></div>' +
        '<div class="m-cart__sum"><span>運費' + shipName() + '</span><span>' + esc(feeText()) + '</span></div>' +
        '<div class="m-cart__total"><span>' + totalLabel() + '</span><span>' + esc(money(sub + shipFee())) + '</span></div>' : '') +
      (lines.length
        ? '<button class="btn-primary" data-act="goCheckout" ' +
            'style="width:100%;margin-top:20px">前往結帳</button>'
        : '') +
    '</div>';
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


  // What the button at the bottom of a phone would put in the bag: the choices are often further down than the first screen.
  function buyChoice() {
    var p = productBySlug(state.pslug), sku = p && currentSku(p), t = sku ? optionsText(sku.options) : '';
    return t ? '<small>' + esc(t) + (CONFIG.showPrices ? '，' + esc(money(sku.price_amount * state.qty)) : '') + '</small>' : '';
  }

  function currentCanBuy() {
    var p = productBySlug(state.pslug);
    return !!p && Commerce.isSkuSellable(currentSku(p));
  }

  function mobilePage() {
    var route = state.route;
    var body, activeTab = '';

    switch (route) {   // the pages are the same as on a desk; only these three are laid out for a thumb
      case 'cart': body = mCartView(); break;
      case 'search': body = mSearchView(); break;
      case 'account': body = mAccountView(); break;
      default: body = pageMain();
    }
    activeTab = { shop: 'shop', product: 'shop', search: 'shop', favourites: 'fav', home: 'home', booking: 'booking', 'booking-manage': 'booking' }[route] ||
      (/^(account|login|register|forgot|reset|verify|order-status)/.test(route) ? 'me' : '');
    var back = { product: '#/shop', shop: '#/', cart: '#/shop', story: '#/', store: '#/', search: '#/shop', checkout: '#/cart', login: '#/account', register: '#/account', forgot: '#/login', 'order-status': '#/',
      'account-orders': '#/account', 'account-order': '#/account/orders', 'account-points': '#/account', 'account-addresses': '#/account', 'account-bookings': '#/account', 'booking-manage': '#/booking', legal: state.legalBack ? '#/checkout' : '#/' }[route];

    return '<div class="phone">' +
      '<div class="app-header">' +
        (back
          ? '<a class="app-back" href="' + back + '" aria-label="返回">' + icon('back') + '</a>'
          : '<span class="app-back app-back--ghost" aria-hidden="true"></span>') +
        '<span class="app-header__brand">' + esc(CONTENT.brand.name) + '</span>' +
        '<span class="app-actions">' +
          '<a class="app-search" href="#/search" aria-label="搜尋">' + icon('search') + '</a>' +
          '<a class="app-cart" href="#/cart" aria-label="購物袋，' + cartCount() + ' 件">' + icon('bag') + iconCount(cartCount()) + '</a>' +
        '</span>' +
      '</div>' +

      '<main class="app-body" data-scroll="app-body">' + body + (route === 'cart' || route === 'checkout' ? '' : footer()) + '</main>' +

      (route === 'product'
        ? '<div class="m-buybar">' +
            '<div class="m-stepper">' +
              '<button data-act="decQty" aria-label="減少數量">−</button>' +
              '<span>' + state.qty + '</span>' +
              '<button data-act="incQty" aria-label="增加數量">＋</button>' +
            '</div>' +
            '<button class="btn-primary" data-act="addCurrent"' + (currentCanBuy() ? '' : ' disabled') + '>' +
              (currentCanBuy() ? '<span>加入購物袋</span>' + buyChoice() : '已售完') + '</button>' +
          '</div>'
        : '') +

      '<div class="tabbar">' +
        '<div class="' + cls('tabbar__row', bkEnabled() && 'tabbar__row--5') + '">' +
          TABS.concat(bkEnabled() ? [{ k: 'booking', icon: 'clock', label: '預約', href: '#/booking' }] : []).map(function (t) {
            return '<a class="' + cls('tab', activeTab === t.k && 'is-on') + '" href="' + t.href + '">' +
              '<span class="tab__icon">' + icon(t.icon) + '</span>' +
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
          '<h2 class="drawer__title" tabindex="-1">購物袋' + (cartCount() ? '，' + cartCount() + ' 件' : '') + '</h2>' +
          '<a class="drawer__close" href="#" data-act="closeCart" aria-label="關閉">×</a>' +
        '</div>' +
        '<div class="drawer__body">' + bagNote() +
          lines.map(function (l, i) {
            return '<div class="drawer__line">' +
              '<div class="drawer__thumb" style="' + imgCss(l.img) + '"></div>' +
              '<div style="flex:1">' +
                '<div class="drawer__lineTop">' +
                  '<span class="drawer__name">' + esc(l.name) + '</span>' +
                  '<a class="drawer__remove" href="#" data-act="lineRemove" data-a="' + esc(l.key) + '">移除</a>' +
                '</div>' +
                '<div class="drawer__meta">' + esc(l.meta) + '</div>' + lineNote(l, i, 'drawer__meta drawer__note') +
                '<div class="drawer__qtyRow">' +
                  '<div class="qty-sq">' +
                    '<button data-act="lineDec" data-a="' + esc(l.key) + '" aria-label="減少數量">−</button>' +
                    '<span>' + l.qty + '</span>' +
                    '<button data-act="lineInc" data-a="' + esc(l.key) + '" aria-label="增加數量"' + (l.full ? ' disabled' : '') + '>＋</button>' +
                  '</div>' +
                  '<span class="drawer__amt">' + esc(l.lineText) + '</span>' +
                '</div>' +
              '</div>' +
            '</div>';
          }).join('') +
          (lines.length === 0
            ? '<div class="empty-state">購物袋是空的<br>' +
              '<a class="rule-link" href="#/shop" data-act="closeCart">去看看商品</a></div>'
            : '') +
        '</div>' +
        '<div class="drawer__foot">' +
          '<div class="drawer__sub"><span>小計</span><span class="mono">' + esc(money(sub)) + '</span></div>' +
          (lines.length ? '<div class="drawer__sub"><span>運費' + shipName() + '</span><span>' + esc(feeText()) + '</span></div>' : '') +
          '<div class="drawer__total"><span>' + (lines.length ? totalLabel() : '合計') + '</span><span class="mono">' + esc(money(sub + fee)) + '</span></div>' +
          '<button class="btn-primary" data-act="goCheckout">前往結帳</button>' +
        '</div>' +
      '</div>' +
    '</div>';
  }

  /* ============================================================
     Render
     ============================================================ */

  // Routes the phone UI doesn't define — fall back to the (responsive) web layout.
  function view() {
    var useMobile = state.mode === 'mobile';
    return (useMobile ? mobilePage() : desktopPage()) +
      (state.cartOpen ? cartDrawer() : '') +
      (state.pageNote ? '<div class="page-note" role="status" tabindex="-1" data-page-note><p>' + esc(unsureSay(state.pageNote)) + (state.pageNoteTo ? ' <a href="' + state.pageNoteTo.href + '" data-act="followNote" data-k="page-note">' + esc(state.pageNoteTo.label) + '</a>' : '') + '</p><button type="button" data-act="closeNote">關閉</button></div>' : '') +
      (state.toast ? '<div class="toast" role="status">' + esc(state.toast) + '</div>' : '');
  }

  // A message that was given the focus (tabindex -1 and a bare data-… name): any later redraw, e.g. a toast that goes away, keeps it there.
  function noteMark(el) {
    if (!el || !el.attributes || !el.getAttribute || el.getAttribute('tabindex') !== '-1') return '';
    for (var i = 0; i < el.attributes.length; i++) { if (/^data-[a-z-]+$/.test(el.attributes[i].name) && el.attributes[i].value === '') return el.attributes[i].name; }
    return '';
  }

  function render() {
    if (!booted) return;
    // Preserve caret + scroll across the re-render.
    var active = document.activeElement;
    var focusKey = active && active.dataset ? active.dataset.k : null, onTitle = !!active && active.tagName === 'H1';
    var selStart = null, selEnd = null;
    if (focusKey && 'selectionStart' in active) {
      try { selStart = active.selectionStart; selEnd = active.selectionEnd; } catch (e) { /* unsupported type */ }
    }
    var noteKey = focusKey || onTitle ? '' : noteMark(active);
    var scroller = app.querySelector('[data-scroll="app-body"]');
    var scrollTop = scroller ? scroller.scrollTop : 0;

    dropLostEdit();
    var held = holdLegal();
    app.innerHTML = view();
    drawnBag = bagSig(true);
    var steady = fillLegal(held);

    if (focusKey) {
      var el = app.querySelector('[data-k="' + focusKey + '"]');
      if (el) {
        if (el.tagName === 'A') el.focus({ preventScroll: true }); else el.focus();
        if (selStart != null) { try { el.setSelectionRange(selStart, selEnd); } catch (e) { /* noop */ } }
      }
    }
    if (noteKey) { var note = app.querySelector('[' + noteKey + ']'); if (note) note.focus({ preventScroll: true }); }
    if (onTitle) { var title = app.querySelector('h1'); if (title) { title.setAttribute('tabindex', '-1'); title.focus({ preventScroll: true }); } }
    var newScroller = app.querySelector('[data-scroll="app-body"]');
    if (newScroller && scrollTop && !state.toTop) newScroller.scrollTop = scrollTop;   // the phone scrolls inside the frame: another page starts at its top
    if (steady) steadyLegal(held, newScroller);
    state.toTop = false;
    markTop();
    if (state.bk && state.bk.focus) {   // any screen: the element that gets the focus after this redraw
      var bf = app.querySelector(state.bk.focus);
      if (!bf && /\[data-legal=/.test(state.bk.focus)) {   // back from a policy page, and its link is not on this screen any more: the title
        bf = app.querySelector('h1');
        if (bf) bf.setAttribute('tabindex', '-1');
      }
      state.bk.focus = '';
      if (bf) { try { bf.focus({ preventScroll: false }); } catch (e) { bf.focus(); } }
    }
    if (state.bk && state.bk.selectToken) {
      state.bk.selectToken = false;
      var tb = app.querySelector('[data-k="bk_token"]');
      if (tb) { tb.focus(); tb.select(); }
    }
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
     state.submit.key is set when checkout is entered (resetCheckout(): a new
     one, or the one of an order that is still without an answer)
     and doubles as the Idempotency-Key request header AND as the test for
     whether a response still belongs to the current attempt.
     ============================================================ */

  var FIELD_MESSAGES = {
    email: '請填寫正確的 email',
    name: '請填寫收件人',
    phone: '請填寫正確的手機號碼',
    addr: '請填寫完整地址',
    date: '請填寫希望到貨日',
    promo: '這組折扣碼目前不能使用。請確認有沒有打錯，或清空後直接送出。'
  };

  var POINTER_FIELD = {
    '/email': 'email',
    '/shipping_address/recipient_name': 'name',
    '/shipping_address/phone': 'phone',
    '/shipping_address/line1': 'addr',
    '/requested_delivery_date': 'date',
    '/promo_code': 'promo'
  };

  function todayStr() {
    var d = new Date();
    var mm = ('0' + (d.getMonth() + 1)).slice(-2);
    var dd = ('0' + d.getDate()).slice(-2);
    return d.getFullYear() + '-' + mm + '-' + dd;
  }

  // After a refused form the first wrong field gets the focus, so nobody has to look for it.
  function focusError() {
    var el = app.querySelector('[aria-invalid="true"]') || app.querySelector('[data-ship-gate]') || app.querySelector('.checkout__form .field-error');
    if (el) { if (el.focus) el.focus({ preventScroll: true }); el.scrollIntoView({ block: 'center' }); }
  }

  // The order was not sent and there is nothing left to send: back to the products. Why stays there until it is closed or something else is
  // in the bag.
  var emptiedNote = '';
  function bagEmptied(text) {
    emptiedNote = text;
    tell(text);
    go('#/shop');
  }

  function submitOrder() {
    if (Commerce.cart.isEmpty()) {
      bagEmptied(PAY.emptyNotSent);
      return;
    }

    // Never send what the screen could not show, whatever pressed the button.
    if (!feeKnown()) {
      if (state.catalog.status === 'ready') state.errors.ship = '請選擇配送方式';
      render();
      focusError();
      return;
    }
    var tooLong = find(Commerce.cart.lines(), function (l) { return Array.from(l.msg || '').length > NOTE_MAX; });
    if (tooLong) {
      state.submit.status = 'error';
      state.submit.error = noteTooLong(tooLong);
      render();
      return;
    }

    var shown = shownTotal();   // the bag is emptied when the order is made: remember what was on the screen
    var t = Commerce.checkout.attempt(state.submit.key), key = state.submit.key = t.key, mine = orderFor;   // another tab may have sent one since checkout was entered
    state.submit.status = 'pending';
    state.submit.closed = '';
    forgetUnsure();   // the answer to this one tells
    if (sentBag.key !== key) sentBag = { key: key, sig: bagSig() };   // sent again: the first one may be the order
    sending++;
    state.submit.error = '';
    render();

    // No amounts are sent: the platform is sole authority for computing the price.
    Commerce.checkout.placeOrder({ key: key, form: state.form, shipId: state.ship, promoCode: state.form.promo }).then(function (r) {
      sending--;
      if (mine !== orderFor) {   // the member who sent it signed out meanwhile: no number, no amount and no payment for whoever is here now
        if (r.kind === 'created' && !state.acct.signedIn) tell('登出前送出的訂單已經成立。請登入會員查看。', { href: '#/login', label: '登入' });
        else render();
        return;
      }
      handleCheckoutResponse(key, r, t.maybe, shown);
    });
  }

  // What to say about an order when the checkout is not on the screen: text (and to) on the policy page opened from it, left (and leftTo) on
  // any other page afterwards. An order that came back for a second try (unsure), or from the payment page (left), may be paid by now.
  function orderMade(o, how) {
    var see = Commerce.checkout.getOrderToken() ? { href: '#/order-status', label: '查看這筆訂單' } : null;
    var unpaid = how === 'review' ? '請確認金額後再付款。' : how === 'order_not_payable' ? PAY_NONE : how === 'token_expired' ? LINK_OVER : how === 'unsure' || how === 'left' ? '付款狀態請看訂單頁。' : '還沒有付款。';
    if (how === 'order_cancelled') return { text: '訂單編號 ' + o.id + '：' + PAY_GONE, to: see, left: '訂單編號 ' + o.id + '：' + PAY_GONE, leftTo: see };
    return { text: '訂單已經成立，訂單編號 ' + o.id + '。' + (how === 'paying' ? '正在前往付款頁，請不要關閉視窗。' : unpaid), to: how === 'paying' ? null : { href: '#/checkout', label: '查看這筆訂單' },
      left: '訂單已送出 · 單號 ' + o.id + '。' + unpaid, leftTo: see };
  }
  // Refused is not the same as no answer: without one the order may exist. open = the attempt goes on, so sending the same again
  // cannot make a second order.
  function orderNotMade(r, open) {
    var to = { href: '#/checkout', label: '回到結帳' };
    if (r.madeElsewhere) return { text: MADE_THERE, to: to, left: MADE_THERE, leftTo: null };
    if (r.code === 'idempotency_key_reused') return { text: '剛才那次送出可能已經成立訂單。請回到結帳查看說明。', to: to, left: LOOK_FIRST, leftTo: null, maybe: true };
    if (open) return { text: TRY_LEFT, to: to, left: TRY_LEFT, leftTo: to, maybe: true };
    if (r.code === 'idempotency_key_in_progress') return { text: LOOK_FIRST, to: to, left: LOOK_FIRST, leftTo: null, maybe: true };
    if (!r.unknown) return { text: '訂單沒有送出。請回到結帳查看原因。', to: to, left: '剛才的訂單沒有送出。要購買的話，請回到結帳重新送出。', leftTo: to };
    return { text: LOOK_FIRST, to: to, left: LOOK_FIRST, leftTo: null, maybe: true };
  }
  // Returns false on the checkout, which has a screen for everything.
  function orderNews(n) {
    if (state.route === 'checkout') return false;
    state.submit.news = n;
    render();
    bkAnnounce(unsureSay(n.text));
    return true;
  }
  // The order is done with: its screen, from the top.
  function orderShown(issue) {
    state.submit.paymentIssue = issue;
    state.submit.status = 'idle';
    state.done = true;
    if (orderNews(orderMade(state.submit.order, issue))) return;
    state.toTop = true;
    render();
    window.scrollTo(0, 0);
  }

  // again: an earlier try had no clear answer, so an order that comes now can be an old one, cancelled or paid meanwhile.
  // shown: the total the visitor agreed to. The platform's own can be another one (a price or a fee changed): they see it before anything is paid.
  function handleCheckoutResponse(key, r, again, shown) {
    // The visitor may have already left checkout by the time this resolves
    // (who came back is waiting for it again, with the same key). An expired
    // response never touches the screen or the route — except a created order,
    // whose cart the commerce layer has already cleared.
    var expired = key !== state.submit.key, open = r.open, mine = orderFor;
    // closed: the answer settled the attempt. 'free': the key may be used by another tab now. 'stay': the way out leads over a new entry into checkout, never a new key here.
    if (open) { unsureKey = key; unsureLost = false; }
    else if (sentBag.key === key) sentBag = { key: '', sig: '' };   // settled: what is sent next with this key is measured anew
    if (!expired) { state.submit.closed = open ? '' : /^idempotency_key_/.test(r.code || '') ? 'stay' : 'free'; }

    if (r.kind === 'created') {
      if (again) goneToPay(r.order.id);   // it can be an old one, and the page of the order has to know that too
      state.form.promo = '';   // used up by this order
      state.bagNotes = [];   // they were about the bag that was ordered (a note being changed was saved before it was sent)
      var look = !!r.order.promo || totalDiffers({ order: r.order, shown: shown });
      if (expired) { orderLeft(orderMade(r.order, again ? 'unsure' : look ? 'review' : '')); return; }
      state.submit.order = r.order; state.submit.token = r.token; state.submit.shown = shown;

      // The access token can legitimately be absent even on success (docs §5):
      // saying "your order failed" here would be the actual lie.
      if (!r.token) { orderShown('no-token'); return; }

      // With a discount code, or another total than the one shown, the final amount is only known now: show it, and let the shopper go on to pay.
      if (look && !again) { orderShown('review'); return; }
      if (look) {
        Commerce.checkout.loadOrderStatus().then(function (x) {
          if (mine !== orderFor) { render(); return; }
          var why = x.ok && x.token === r.token ? (x.order.status === 1 ? 'order_cancelled' : x.order.payment_status !== 0 ? 'order_not_payable' : '') : '';
          if (key !== state.submit.key) orderLeft(orderMade(r.order, why || 'unsure'));
          else if (why) orderClosed(r.token, why);
          else orderShown('review');
        });
        return;
      }

      orderNews(orderMade(r.order, 'paying'));
      initiatePayment(key, r.token, again);
      return;
    }

    var bad = orderNotMade(r, open);
    if (expired) { if (bad.maybe || state.route !== 'checkout') orderLeft(bad); else render(); return; }   // somebody at a new attempt has no use for "not sent"
    handleCheckoutError(r, open);
    orderNews(bad);
  }
  function orderLeft(n) { tell(n.left, n.leftTo); }

  // Why the platform takes no payment for an order any more, or '': it was cancelled, or there is nothing left to pay.
  function payOver(r) { return r.kind === 'failed' && /^(order_cancelled|order_not_payable|token_expired)$/.test(r.reason) ? r.reason : ''; }
  // The order of the checkout is one of those: its own page shows how it stands (loadOrderStatus says why it opened).
  function orderClosed(token, why) {
    if (why === 'token_expired') { state.paying = ''; orderShown(why); return; }   // nothing can be read with it any more
    var own = Commerce.checkout.getOrderToken() === token;   // another checkout in this tab may have stored its order meanwhile
    state.paying = '';
    if (own) goneToken = token;
    if (own && state.route === 'checkout') { location.hash = '#/order-status'; return; }
    orderShown(why);
  }

  function initiatePayment(key, token, again) {
    var mine = orderFor, order = state.submit.order;
    Commerce.checkout.startPayment(token).then(function (res) {
      if (mine !== orderFor) { render(); return; }
      var why = payOver(res), failed = res.kind === 'failed' && again ? 'unsure' : '';
      if (key !== state.submit.key) { orderLeft(orderMade(order, why || failed)); return; }
      if (why) { orderClosed(token, why); return; }

      if (res.kind !== 'failed') {
        state.submit.status = 'redirecting';
        render();
        leaveToPay(order && order.id, res);
        return;
      }

      orderShown(failed || 'init-failed');
    });
  }

  // A 422 pointing at /items/N or /cart means the server rejected a line
  // (sold out, deactivated, unknown SKU). Re-read the catalogue, let the
  // cart store drop what can't be bought, and tell the visitor plainly.
  var STOCK_UNKNOWN = '有商品目前無法購買，但現在讀不到最新庫存。請重新讀取後再確認。';
  function recoverFromCartRejection() {
    var key = state.submit.key;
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
        checkShip();
        rc = Commerce.cart.reconcile(r.products);
        noteChanges(rc);
      }
      if (key !== state.submit.key) { render(); return; }   // gone to another page, or another attempt
      if (!r.ok) {   // nothing was corrected, so nothing may be said to be
        state.catalog.status = 'error';
        state.catalog.error = r.error;
        state.submit.status = 'error';
        state.submit.error = STOCK_UNKNOWN;
        render();
        return;
      }
      if (Commerce.cart.isEmpty() && state.route === 'checkout') {
        var gone = (rc.changes || []).filter(function (c) { return c.removed; }).map(function (c) { return '「' + c.name + (c.variant ? '（' + c.variant + '）' : '') + '」'; });
        bagEmptied(gone.length ? gone.join('、') + PAY.allGone : PAY.emptyNotSent);
        return;
      }
      state.submit.status = 'error';
      state.submit.error = (rc.soldOut || rc.removed)
        ? '部分商品已售完或下架，已從購物袋移除，請確認後重新送出'
        : find(rc.changes, function (c) { return c.qty; }) ? '部分商品庫存不足，已更新購物袋數量，請確認後重新送出'
        : '有商品目前無法購買，請到購物袋調整數量或移除，再重新送出。';
      render();
    });
  }

  function handleCheckoutError(r, open) {
    var status = r.status, code = r.code, details = r.details || [];

    if (r.madeElsewhere) { state.submit.status = 'idle'; madeElsewhere(); return; }

    if (status === 422 && code === 'validation_failed' && details.length) {
      state.submit.status = 'idle';
      state.submit.error = '';
      var handledField = false, sendToShop = false, sendToShip = false, longNote = null;

      details.forEach(function (d) {
        var f = POINTER_FIELD[d.pointer];
        if (f) {
          state.errors[f] = FIELD_MESSAGES[f] || d.message || '請確認這個欄位';
          handledField = true;
        } else if (d.pointer === '/shipping_method_id') {
          sendToShip = true;
        } else if (/^\/items\/\d+\/gift_message$/.test(d.pointer)) {
          longNote = Commerce.cart.lines()[+d.pointer.split('/')[2]] || {};
        } else if (d.pointer === '/cart' || /^\/items\//.test(d.pointer)) {
          sendToShop = true;
        }
      });

      if (sendToShop) { recoverFromCartRejection(); return; }
      if (longNote) { state.submit.status = 'error'; state.submit.error = noteTooLong(longNote); }
      if (sendToShip) { state.ship = null; state.errors.ship = '請重新選擇配送方式'; }
      if (!handledField && !sendToShip && !longNote) state.submit.error = r.message || '請確認輸入內容';
      render();
      if (handledField || sendToShip) focusError();
      return;
    }

    if (status === 422 && code === 'checkout_unavailable') {
      state.submit.status = 'error';
      state.submit.error = '目前無法為此帳號完成結帳，請與我們聯繫';
      render();
      return;
    }

    // The key of an earlier attempt that was sent with other content: that attempt may have made the order, so no new key is made here.
    // Leaving and entering checkout again makes one (the core has closed the attempt).
    if (code === 'idempotency_key_reused' || code === 'idempotency_key_in_progress') {
      state.submit.status = 'error';
      state.submit.error = code === 'idempotency_key_reused'
        ? '剛才那次送出可能已經成立訂單，這次沒有再送一筆。請先查看你的訂單或 email 信箱；確定沒有成立的話，請先回到商品頁，再進入結帳重新送出。'
        : (open ? '剛才那次送出還在處理，請稍等一下再按一次。'
          : '剛才那次送出一直沒有結果，這次沒有再送一筆。請先查看你的訂單或 email 信箱；確定沒有成立的話，請先回到商品頁，再進入結帳重新送出。');
      render();
      return;
    }

    if (status === 429) {
      state.submit.status = 'error';
      state.submit.error = Commerce.checkout.promoEnabled() && state.form.promo.trim() ? '嘗試次數過多，請稍後再試，或先清空折扣碼再送出。' : '請求過於頻繁，請稍後再試';
      render();
      return;
    }

    // open: no answer (500/503, network failure, timeout), or a refusal after a try without one. The words are those of coming back to
    // checkout. Otherwise the platform turned it away (404 unknown_publishable_key, a closed site): nothing was made.
    state.submit.status = 'error';
    state.submit.error = open ? UNSURE + SAME_AGAIN : '訂單沒有送出，請稍後再試。';
    render();
  }

  var goneToken = '';   // the order the confirm screen could not pay any more: its page says why
  // note: a sentence to show above the order once it is loaded.
  // asked: the visitor pressed "check again".
  function loadOrderStatus(note, asked) {
    var d = state.orderStatus = { status: 'loading', order: null, error: '' };
    Commerce.checkout.loadOrderStatus().then(function (r) {
      if (state.route !== 'order-status' || d !== state.orderStatus) return; // visitor moved on, or it was asked again since
      if (r.ok) {
        state.orderStatus = { status: 'ready', order: r.order, token: r.token, error: '', cancelNote: note || '' };
        if (note) state.bk.focus = '[data-cancel-note]';
        if (goneToken && goneToken === r.token) {
          if (r.order.status === 1) showPayGone(state.orderStatus, r.order);
          else if (r.order.payment_status !== 0) { state.orderStatus.cancelNote = PAY_NONE; state.bk.focus = '[data-cancel-note]'; }
        }
        goneToken = '';
        if (r.token === tokenAtLoad) goneToPay(r.order.id);   // here, and on the member page of the same order
        stillNone(state.orderStatus, asked);
      } else if (r.reason === 'token_expired') {
        state.orderStatus = linkOverState();
      } else if (r.reason === 'no_token') {
        state.orderStatus = linkOverState('找不到這筆訂單的存取資訊。');
      } else {
        state.orderStatus = { status: 'error', order: null, error: r.error };
      }
      render();
    });
  }

  /* ============================================================
     Actions
     ============================================================ */

  function closeNoteEdit(key) {
    var at = Commerce.cart.lines().map(function (l) { return l.msg ? l.key : ''; }).indexOf(key);
    state.noteEdit = null;
    state.bk.focus = key && at >= 0 ? '[data-k="line-note-' + at + '"]' : state.cartOpen ? '.drawer__title' : 'h1';
    render();
  }

  // The note that is being changed goes into the bag. -> false when it cannot: the field stays, and says why. Otherwise the line's key, if any.
  function saveNote() {
    var e = state.noteEdit, text = e ? e.text.trim() : '', key = e && e.key, r;
    if (!e) return '';
    e.error = Array.from(text).length > NOTE_MAX ? '最多 ' + NOTE_MAX + ' 字。' : '';
    if (!e.error) {
      r = Commerce.cart.setNote(key, text);
      if (r.reason === 'stock_limit') e.error = '購物袋裡已有相同內容的商品，合併後會超過庫存，請先調整數量。';
    }
    if (e.error) { state.bk.focus = '[data-k="line-note"]'; return false; }
    if (r.ok) state.noteEdit = null; else dropLostEdit();
    return r.key || '';
  }
  // The same before an order is sent. Saving reads the stored bag: what another tab put there and is not on the screen yet is shown first.
  function noteIn() {
    var e = state.noteEdit, l = e && find(Commerce.cart.lines(), function (x) { return x.key === e.key; });
    if (!e) return true;
    if (l) Commerce.cart.setNote(l.key, l.msg);
    if (drawnBag !== bagSig(true)) { bagElsewhere(); return false; }
    if (saveNote() !== false) return true;
    state.cartOpen = true;
    render();
    return false;
  }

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
    closeCart: function () { state.cartOpen = saveNote() === false; render(); },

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
    setShip: function (id) { if (submitLocked()) return; state.ship = parseInt(id, 10); syncPicked(); delete state.errors.ship; delete state.errors.addr; render(); },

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

    heroPick: function (i) { state.hero.stop = true; heroShow(Number(i) || 0); heroStopLook(); },
    heroPause: function () { state.hero.stop = !state.hero.stop; heroStopLook(); },

    addCurrent: function () {
      var p = productBySlug(state.pslug);
      if (!p) return;
      var added = addToCart(p, state.qty, currentSku(p), state.msg);
      state.cartOpen = added && state.mode === 'desktop';
      render();
    },

    lineInc: function (key) { Commerce.cart.inc(key); render(); },
    lineDec: function (key) { Commerce.cart.dec(key); render(); },
    lineRemove: function (key) { if (state.noteEdit && state.noteEdit.key === key) state.noteEdit = null; Commerce.cart.remove(key); render(); },

    bagNoteOk: function () { state.bagNotes = []; state.bk.focus = state.cartOpen ? '.drawer__title' : 'h1'; render(); },

    noteEdit: function (key) {
      var l = find(Commerce.cart.lines(), function (x) { return x.key === key; });
      if (!l || orderOnWay()) { render(); return; }
      state.noteEdit = { key: key, name: l.name, text: l.msg, error: '' };
      state.bk.focus = '[data-k="line-note"]';
      render();
    },
    noteCancel: function () { closeNoteEdit(state.noteEdit && state.noteEdit.key); },
    noteSave: function () {
      var e = state.noteEdit;
      if (!e) return;
      var key = saveNote();
      if (key === false) render(); else closeNoteEdit(key);
    },

    goCheckout: function () {
      if (Commerce.cart.isEmpty()) { flash('購物袋是空的'); return; }
      if (saveNote() === false) { render(); return; }
      // applyHash() resets the flow on entering checkout — same path as a
      // direct #/checkout URL, so both starts land in the same state.
      go('#/checkout');
    },

    placeOrder: function () {
      if (submitLocked()) return;
      if (!noteIn()) return;
      if (state.catalog.status !== 'ready') { submitOrder(); return; }   // it says why nothing is sent
      var f = state.form, er = {};
      if (!f.name.trim()) er.name = FIELD_MESSAGES.name;
      if (!checkPhone(f.phone)) er.phone = FIELD_MESSAGES.phone;
      if (!/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(f.email)) er.email = FIELD_MESSAGES.email;
      if (!feeKnown()) er.ship = '請選擇配送方式';
      if (f.addr.trim().length < (toStore() ? 2 : 6)) er.addr = toStore() ? '請填寫取貨門市名稱' : FIELD_MESSAGES.addr;
      if (f.date && !/^\d{4}-\d{2}-\d{2}$/.test(f.date)) er.date = '日期格式不正確';
      else if (f.date && f.date < todayStr()) er.date = '到貨日不能是過去的日期';
      state.errors = er;
      state.submit.error = '';
      if (Object.keys(er).length) { render(); focusError(); return; }
      submitOrder();
    },

    payAgain: function () {
      if (state.paying === 'busy') return;
      // The token of the order on the screen, never "the stored one": a checkout that finished meanwhile stores another order's.
      var token = state.route === 'checkout' ? state.submit.token : state.orderStatus.token;
      if (!token) { state.paying = 'failed'; render(); return; }
      state.paying = 'busy';
      render();
      var mine = orderFor, route = state.route, d = state.orderStatus, st = state.submit;
      function gone() { return mine !== orderFor || route !== state.route || d !== state.orderStatus || st !== state.submit; }
      Commerce.checkout.startPayment(token).then(function (r) {
        if (mine !== orderFor) return;   // that member signed out
        if (r.kind === 'failed') {
          if (gone()) return;
          var why = payOver(r);
          if (why && route === 'checkout') { orderClosed(token, why); return; }
          if (why === 'token_expired') { state.paying = ''; state.orderStatus = linkOverState(); render(); return; }
          if (why === 'order_not_payable') {
            state.paying = '';
            if (Commerce.checkout.getOrderToken() === token) { goneToken = token; loadOrderStatus(); }
            else { d.cancelNote = PAY_NONE; d.noPay = true; state.bk.focus = '[data-cancel-note]'; }
            render();
            return;
          }
          if (!why) { state.paying = 'failed'; render(); return; }
          return Commerce.checkout.loadOrderStatus().then(function (x) {   // the page shows the order as it is now
            if (gone()) return;
            var same = x.ok && x.token === token && x.order.status === 1;   // another token was stored meanwhile: that is another order
            state.paying = same ? '' : 'failed';
            if (same) showPayGone(d, x.order);
            render();
          });
        }
        leaveToPay(route === 'checkout' ? st.order && st.order.id : d.order.id, r);   // leaves the page
      });
    },
    // Both order pages: how the order stands now.
    recheckOrder: function () {
      var member = state.route === 'account-order', d = member ? state.acct.order : state.orderStatus;
      if (state.paying === 'busy' || d.busy || d.cancelling || d.status === 'loading') return;
      state.paying = ''; state.bk.focus = 'h1';
      if (member) loadOrderDetail(state.orderId, true); else loadOrderStatus('', true);
      render();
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
      var dn = state.bk.done;
      if (dn && dn.token && !state.bk.logoutAsked) {   // signing out clears the screen: the one-time credential would be lost for good
        state.bk.logoutAsked = true;
        dn.warned = true;   // on the page, above the credential: a note at the bottom would cover the button that copies it
        state.bk.focus = '[data-save-first]';
        if (state.route === 'booking') render(); else go('#/booking');
        return;
      }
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
      var d = state.route === 'order-status' ? state.orderStatus : state.acct.order;
      if (d.status !== 'ready' || boughtAgain(d)) return;
      if (state.catalog.status !== 'ready') { d.notice = ['商品資料還在載入，請稍後再試。']; render(); return; }
      var r = Commerce.cart.addFromOrder(d.order, state.catalog.products);
      d.rebought = r.added > 0;
      d.notice = rebuyNotice(r);
      if (d.rebought) state.bk.focus = '[data-rebought]';   // the button is gone
      render();
    },

    payOrder: function (id) {
      var d = state.acct.order;
      if (d.busy) return;
      d.busy = true; d.notice = '';
      render();
      var mine = orderFor;
      Commerce.member.startPayment(id).then(function (r) {
        if (mine !== orderFor) return;   // that member signed out
        if (r.kind === 'failed') {
          return Commerce.member.loadOrder(id).then(function (x) {
            if (mine !== orderFor) return;
            d.busy = false;
            if (x.ok && String(x.order.id) === String(id) && !isUnpaid(x.order)) {
              if (d !== state.acct.order || state.route !== 'account-order') return;   // the visitor moved on
              if (x.order.status === 1) showPayGone(d, x.order);
              else { d.order = x.order; d.cancelNote = PAY_NONE; state.bk.focus = '[data-cancel-note]'; }   // paid meanwhile
            } else d.notice = ['暫時無法建立付款連結，請稍後再試，或與我們聯繫。'];
            render();
          });
        }
        leaveToPay(d.order.id, r);   // leaves the page
      });
    },

    cancelOrder: function () { cancelCurrent(); },
    retryLegal: function () {
      state.legalBusy = true;
      state.bk.focus = 'h1';
      render();
      Commerce.content.reload().then(function () {
        state.legalBusy = false;
        applyPlatformContent();
        if (state.route === 'legal') state.bk.focus = 'h1';
        render();
      });
    },
    // The link of that note. On the order page already, the address does not change: read the order again, it may be another one now.
    followNote: function () {
      var to = state.pageNoteTo;
      state.pageNote = ''; state.pageNoteTo = null;
      if (to && to.href === '#/order-status' && state.route === 'order-status') { loadOrderStatus(); state.bk.focus = 'h1'; }
      render();
    },
    closeNote: function () { state.pageNote = ''; state.pageNoteTo = null; render(); },
    resendVerify: function () { resendVerify(); },
    verifyNow: function () { verifyEmail(); },
    verifyPassword: function () { verifyEmail(true); },
    mailboxCheck: function () { mailboxCheck(); },
    mailboxLeave: function (from) { state.mailbox.from = from; if (from === '#/booking') state.bk.keepFlow = true; },

    // Address book
    addrNew: function () { openAddr(0); render(); },
    addrEdit: function (id) { openAddr(parseInt(id, 10)); render(); },
    addrClose: function () { if (state.addr.edit && !state.addr.edit.busy) { state.addr.edit = null; render(); } },
    addrSave: function () { saveAddr(); },
    addrAsk: function (id) { if (state.addr.busy) return; state.addr.del = parseInt(id, 10); state.addr.notice = ''; state.bk.focus = '[data-addr-ask]'; render(); },
    addrKeep: function () { if (state.addr.busy) return; state.addr.del = 0; render(); },
    addrDelete: function () { deleteAddr(); },
    addrRetry: function () { loadAddresses(); render(); },

    // Booking (v0.15.0)
    bkNext: function () { bkNext(); },
    bkBack: function () { bkBack(); },
    bkLookup: function () { bkLookup(); },
    bkRetryRules: function () { bkLoadRules(); render(); },
    bkRetrySvc: function () { bkLoadServices(); render(); },
    bkRetryStaff: function () { bkLoadStaff(); render(); },
    bkRetryMine: function () { bkLoadMine(); render(); },
    bkLogin: function () { state.returnTo = '#/booking'; state.bk.keepFlow = true; },
    bkCopy: function () { bkCopy(); },
    bkFinish: function () {
      state.bk.done = null; state.bk.logoutAsked = false; bkReset();
      go('#/'); flash('預約完成，管理憑證已從畫面清除');
    },
    bkToManage: function () {
      var d = state.bk.done;
      if (!d || !d.token) return;
      state.bk.man = { tokenInput: d.token, token: '', status: 'idle', appt: null, error: '' };
      go('#/booking/manage');
    },
    manDone: function () { bkClearToken(); go('#/'); },
    pkRetry: function (a) { var h = pkHolder(a); if (h) pkLoad(a, h.av.from || bkToday(), false); },
    pkWin: function (a) {
      var p = String(a).split('|'), h = pkHolder(p[0]);
      if (!h) return;
      var len = pkLen(pkParams(p[0]));
      if (h.av.status !== 'ready') return;
      if (p[1] === 'next' ? Commerce.booking.diffDays(h.av.to, h.av.maxDay) <= 0 : Commerce.booking.diffDays(bkToday(), h.av.from) <= 0) return;   // aria-disabled, not disabled: focus stays
      pkLoad(p[0], p[1] === 'next' ? Commerce.booking.addDays(h.av.to, 1) : Commerce.booking.addDays(h.av.from, -len), false);
    },
    pkDay: function (a) {
      var p = String(a).split('|'), h = pkHolder(p[0]);
      if (!h) return;
      h.day = p[1]; h.slot = null;
      render();
      bkAnnounce(Commerce.booking.dayLabelLong(h.day) + ' 的時段');
    },
    pkSlot: function (a) {
      var i = String(a).indexOf('|'), scope = a.slice(0, i), start = a.slice(i + 1), h = pkHolder(scope);
      if (!h) return;
      var s = find(pkStarts(h.av.slots), function (x) { return x.startsAt === start; });
      if (!s) return;
      h.slot = s;
      delete state.bk.errors.slot;
      if (h.error) h.error = '';
      if (scope === 'w') state.bk.notice = '';
      render();
      bkAnnounce('已選 ' + Commerce.booking.dateTime(s.startsAt, bkTz(), true));
    },
    pkMore: function (a) { var h = pkHolder(a); if (h && h.av.canContinue && !h.av.moreBusy) pkLoad(a, h.av.from, true); },
    actOpen: function (a) { var p = String(a).split('|'); bkOpenAct(p[0], p[1]); },
    actClose: function () { bkCloseAct(); render(); },
    actToConfirm: function () {
      var act = state.bk.act;
      if (!act || !act.slot) { if (act) { act.error = '請先選一個新的時段'; render(); bkAnnounce(act.error); } return; }
      act.step = 'confirm'; act.error = ''; state.bk.focus = '[data-bkfocus-act]';
      render();
    },
    actBackPick: function () { var act = state.bk.act; if (act) { act.step = 'pick'; act.error = ''; act.status = 'idle'; act.unknown = false; render(); } },
    actConfirm: function () { bkActConfirm(); },
    actRefresh: function () { bkRefreshAppt(); },

    retryCatalog: function () {
      if (state.submit.error === STOCK_UNKNOWN) { state.submit.status = 'idle'; state.submit.error = ''; }   // it is being read now
      loadCatalog();
      render();
    },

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

  // is the page at its very top? (the header of the home page is see-through only there)
  function markTop() {
    if (!app.classList) return;
    var b = app.querySelector('.app-body');
    app.classList.toggle('is-top', (b ? b.scrollTop : window.scrollY) < 12);
  }
  document.addEventListener('scroll', markTop, { capture: true, passive: true });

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
      if (state.addrPick && /^(name|phone|addr)$/.test(parts[2])) { state.addrPick = ''; render(); }   // edited by hand: no longer the saved one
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

    if (parts[1] === 'verify') { state.verify.email = val; return; }
    if (parts[1] === 'saved') { if (!submitLocked()) { pickAddr(String(val)); render(); } return; }
    if (parts[1] === 'addr') {
      var ed = state.addr.edit;
      if (!ed || ed.busy) return;
      ed.form[parts[2]] = val;
      if (ed.errors[parts[2]]) { delete ed.errors[parts[2]]; render(); }
      return;
    }

    if (parts[1] === 'bk') { bkInput(parts[2], val); return; }

    if (parts[1] === 'email') { state.email = val; return; }
    if (parts[1] === 'msg') { state.msg = val; return; }
    if (parts[1] === 'linenote') { if (state.noteEdit) state.noteEdit.text = val; return; }
  });

  window.addEventListener('hashchange', function () { applyHash(); render(); });
  // Back from the payment page: the browser may show the page exactly as it was left, still saying "going to the payment page".
  window.addEventListener('pageshow', function (e) {
    if (!e.persisted) return;
    state.paying = '';
    if (state.submit.status === 'redirecting') { state.submit.status = 'idle'; state.submit.paymentIssue = 'left'; state.done = true; if (state.route === 'legal') state.submit.news = orderMade(state.submit.order, 'left'); }
    if (unsureKey && !submitLocked()) {
      var t = Commerce.checkout.attempt(unsureKey);
      unsureLost = t.key !== unsureKey || !t.maybe;
      if (unsureLost && state.pageNote === TRY_LEFT) { state.pageNote = LOOK_FIRST; state.pageNoteTo = null; }   // sending it again would make a second one
    }
    // Frozen while another tab went on with the key: a page that hears nothing may not send with it.
    if (inCheckout() && !submitLocked() && !state.done && state.submit.closed !== 'stay') {
      var now = Commerce.checkout.attempt().key;
      if (state.submit.closed) {   // refused before: what the form says about it stays
        state.submit.key = now;
        if (Commerce.cart.isEmpty()) state.submit.error = MAYBE_THERE;
      }
      else if (now !== state.submit.key) {
        resetCheckout();
        if (!state.submit.error) state.submit.error = MAYBE_THERE + (Commerce.cart.isEmpty() ? '' : NEW_HERE);
      }
    }
    if (state.route === 'order-status') loadOrderStatus();
    if (state.route === 'account-order' && state.acct.signedIn) loadOrderDetail(state.orderId);
    render();
  });

  // Back from the mail program or another tab: the mailbox may be verified by now.
  document.addEventListener('visibilitychange', function () {
    if (state.mailbox.on && document.visibilityState === 'visible') Commerce.member.loadProfile();
  });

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
  if (history.state && history.state.sentToPay) goneToPay(history.state.sentToPay);
  bkLoadRules();   // is booking on for this site? (404 = no entry point anywhere)

  // Customer session: member.js restores it (one refresh) at load; the screens follow status changes.
  Commerce.member.onChange(onMemberChange);
  Commerce.checkout.onMadeElsewhere(madeElsewhere);
  Commerce.cart.onChange(bagElsewhere);
  Commerce.member.ready().then(function (st) {
    state.acct.ready = true; state.acct.signedIn = st.signedIn; state.acct.email = st.email; state.mailbox.on = st.needsVerification === true;
    if (st.signedIn) state.form.email = st.email;
    acctRouteEffects();
    render();
  });

  // Content changes after boot (a slow first response, a revalidation, a preview) swap the copy and repaint.
  Commerce.content.onChange(function () { applyPlatformContent(); render(); });
  // A request that failed after the first paint changes no content: only a policy page that is still waiting has to say so.
  function contentSettled() { if (state.route === 'legal') render(); }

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
  Commerce.content.ready().then(contentSettled);
})();
