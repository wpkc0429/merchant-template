/* Hooks for React and React Native. Your own React is handed in, so there is one React in the app and nothing to install here.
   const { useCart, useMember, useCatalog } = makeHooks(React, site); */
export function makeHooks(React, site) {
  function store(read, listen) {
    var now = read(), ears = new Set(), stop = null;
    function look() { now = read(); ears.forEach(function (f) { f(); }); }
    function subscribe(f) {
      if (!ears.size) { stop = listen(look); now = read(); }
      ears.add(f);
      return function () { ears.delete(f); if (!ears.size && stop) { stop(); stop = null; } };
    }
    return function () { return React.useSyncExternalStore(subscribe, function () { return now; }, function () { return now; }); };
  }
  var useCart = store(function () {
    return Object.freeze({ lines: site.cart.lines().map(function (l) { return Object.assign({}, l); }), count: site.cart.count(), subtotal: site.cart.subtotal(), isEmpty: site.cart.isEmpty() });
  }, site.cart.onChange);
  var useMember = store(function () { return Object.freeze(site.member.status()); }, site.member.onChange);

  // { status: 'loading' | 'ready' | 'error', products, categories, shippingMethods, featuredSlugs, error, reload }; asked once for the whole app
  var cat = { status: 'loading', products: [], categories: [], shippingMethods: [], featuredSlugs: [], error: '' }, catEars = new Set(), asked = null;
  function load() {
    asked = site.loadCatalog().then(function (r) {
      cat = Object.assign({}, cat, r.ok ? r : { error: r.error }, { status: r.ok ? 'ready' : 'error' });
      if (r.ok) site.cart.reconcile(r.products);
      catEars.forEach(function (f) { f(); });
      return r;
    });
    return asked;
  }
  function useCatalog() {
    var c = React.useSyncExternalStore(function (f) { catEars.add(f); return function () { catEars.delete(f); }; }, function () { return cat; }, function () { return cat; });
    React.useEffect(function () { if (!asked) load(); }, []);
    return Object.assign({ reload: load }, c);
  }
  return { useCart: useCart, useMember: useMember, useCatalog: useCatalog };
}
