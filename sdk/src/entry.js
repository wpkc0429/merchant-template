/* createSite(options) -> the whole commerce layer of one site, as a plain object. No global, several can live in one page. */

var KEY_RE = /^pk_[a-z0-9]{8,120}$/;

function check(o) {
  if (!o || typeof o !== 'object') throw new TypeError('createSite: options are missing');
  var u;
  try { u = new URL(o.apiBase); } catch (e) { throw new TypeError('createSite: apiBase must be a full address, like https://api.example.com'); }
  if (u.protocol !== 'https:' && !/^(localhost|127\.0\.0\.1|10\.0\.2\.2|\[::1\])$/.test(u.hostname)) throw new TypeError('createSite: apiBase must be https (http only on this computer)');
  if (!KEY_RE.test(String(o.publishableKey || ''))) throw new TypeError('createSite: publishableKey must be the pk_... key of the site');
}

export function createSite(options) {
  check(options);
  var env = makeEnv(options);
  var C = runCore(env, env.document, env.localStorage, env.sessionStorage, env.fetch, env.AbortController);
  var out = { version: VERSION };
  Object.keys(C).forEach(function (k) { if (k !== '_internal') out[k] = C[k]; });

  // On our own sites the page draws itself after each press, so the bag only tells of changes from other tabs. A host listens to everything.
  var offCore = null, ears = [], tell = function () { ears.slice().forEach(function (fn) { try { fn(); } catch (e) { /* a listener must not break the bag */ } }); };
  var cart = Object.assign({}, C.cart);
  ['add', 'addFromOrder', 'inc', 'dec', 'remove', 'clear', 'setNote', 'reconcile'].forEach(function (k) {
    cart[k] = function () {
      var before = JSON.stringify(C.cart.lines()), r = C.cart[k].apply(C.cart, arguments);
      if (JSON.stringify(C.cart.lines()) !== before) tell();
      return r;
    };
  });
  cart.onChange = function (fn) {
    if (typeof fn !== 'function') return function () {};
    if (!ears.length) offCore = C.cart.onChange(tell);   // not before somebody listens: an order must never carry what the customer has not seen
    ears.push(fn);
    return function () { var i = ears.indexOf(fn); if (i >= 0) ears.splice(i, 1); if (!ears.length && offCore) { offCore(); offCore = null; } };
  };
  out.cart = Object.freeze(cart);

  // Leaving for the payment page is the business of the host in an app: onPayment gets { kind: 'form', form } or { kind: 'url', url }.
  var go = C.checkout.redirectToPayment;
  out.checkout = Object.freeze(Object.assign({}, C.checkout, {
    redirectToPayment: function (result) {
      if (!result || (result.kind !== 'form' && result.kind !== 'url')) return;
      if (env.open(result)) return;
      if (!env.document) throw new Error('redirectToPayment: no page here, give createSite an onPayment function');
      go(result);
    },
    placeOrder: function (o) {   // the lines of a made order leave the bag inside
      var n = C.cart.count();
      return C.checkout.placeOrder(o).then(function (r) { if (C.cart.count() !== n) tell(); return r; });
    }
  }));
  if (!env.document) out.checkout = Object.freeze(Object.assign({}, out.checkout, {
    confirmCancel: function () { return Promise.reject(new Error('confirmCancel opens a dialog of the page: ask in your own screen and call cancelOrder')); }
  }));
  out.destroy = env.destroy;
  return Object.freeze(out);
}

// For hosts whose storage answers later (React Native AsyncStorage, a key chain). storage = { getAllKeys(), getItem(k), setItem(k, v), removeItem(k) }.
// Everything of this layer is read once, from then on it is answered from memory and written through in the order it happened.
export function createSiteAsync(options) {
  check(options);
  var S = options.asyncStorage;
  if (!S || typeof S.getItem !== 'function') return Promise.reject(new TypeError('createSiteAsync: asyncStorage is missing'));
  var queue = Promise.resolve();
  function write(k, v) { queue = queue.then(function () { return v === null ? S.removeItem(k) : S.setItem(k, v); }).catch(function () { /* full or blocked: memory goes on */ }); }
  return Promise.resolve(S.getAllKeys()).then(function (keys) {
    var mine = keys.filter(function (k) { return k.indexOf(PREFIX) === 0; });
    return Promise.all(mine.map(function (k) { return Promise.resolve(S.getItem(k)).then(function (v) { return [k, v]; }); }));
  }).catch(function () { return []; }).then(function (pairs) {
    var seed = {};
    pairs.forEach(function (p) { if (typeof p[1] === 'string') seed[p[0]] = p[1]; });
    var site = createSite(Object.assign({}, options, { storage: memoryStorage(seed, write) }));
    return Object.freeze(Object.assign({}, site, { flushed: function () { return queue; } }));
  });
}
