/* What the commerce layer may see of the world it runs in. The layer was written for our own sites, where it owns the page; inside somebody
   else's page or app it gets this small world instead: no listener on other people's forms, no reading of the address bar unless asked to,
   storage and network that the host can replace. Nothing here changes how an order is made. */

var PREFIX = 'shopcommerce:';

// A Storage that lives in memory: for hosts without localStorage, and the meeting point with an asynchronous one.
function memoryStorage(seed, write) {
  var m = new Map(Object.entries(seed || {}));
  return {
    getItem: function (k) { return m.has(String(k)) ? m.get(String(k)) : null; },
    setItem: function (k, v) { m.set(String(k), String(v)); if (write) write(String(k), String(v)); },
    removeItem: function (k) { if (m.delete(String(k)) && write) write(String(k), null); }
  };
}

function real(name) { try { return globalThis[name]; } catch (e) { return undefined; } }   // a blocked localStorage throws when it is only looked at

function makeEnv(o) {
  var win = typeof window === 'object' && window && typeof window.addEventListener === 'function' ? window : null;
  var doc = win && win.document && typeof win.document.createElement === 'function' ? win.document : null;
  var offs = [];
  function listen(target, skip) {
    return function (type, fn, opt) {
      if (!target || (skip && skip[type])) return;
      target.addEventListener(type, fn, opt);
      offs.push(function () { target.removeEventListener(type, fn, opt); });
    };
  }
  function open(result) {
    if (typeof o.onPayment === 'function') { o.onPayment(result); return true; }
    return false;
  }

  var env = {
    SHOP_CONFIG: {
      apiBase: o.apiBase, publishableKey: o.publishableKey, featuredCategory: o.featuredCategory || '',
      imageOrigin: o.imageOrigin, promoCodes: o.promoCodes === true
    },
    localStorage: o.storage || (win && real('localStorage')) || memoryStorage(),
    sessionStorage: o.sessionStorage || (win && real('sessionStorage')) || memoryStorage(),
    fetch: o.fetch || function (u, i) { return globalThis.fetch(u, i); },
    navigator: real('navigator'), crypto: real('crypto'), AbortController: real('AbortController'),
    BroadcastChannel: win ? real('BroadcastChannel') : undefined, DOMParser: real('DOMParser'),
    addEventListener: listen(win), removeEventListener: function (t, f, x) { if (win) win.removeEventListener(t, f, x); },
    open: open
  };

  // The page of the host. `submit` is left out: on our own sites the layer stops every native form of the page, a contact form of the host
  // must go on working. Whoever builds a password form calls preventDefault() in its own submit handler (see the README).
  env.document = doc ? {
    createElement: function (t) { return doc.createElement(t); },
    get body() { return doc.body; }, get readyState() { return doc.readyState; }, get visibilityState() { return doc.visibilityState; },
    get activeElement() { return doc.activeElement; },
    addEventListener: listen(doc, { submit: 1 })
  } : undefined;

  // Links out of e-mails (#/verify-email/<token>, ?content_preview=) are only taken from the address when the host says this page handles them.
  if (win && o.handleLinks === true) { env.location = win.location; env.history = win.history; }
  else {
    env.location = { hash: '', search: '', pathname: '/', hostname: '', get href() { return 'https://sdk.invalid/'; }, set href(u) { if (win) win.location.href = u; } };
    env.history = { state: null, replaceState: function () {} };
  }
  env.destroy = function () { offs.splice(0).forEach(function (f) { f(); }); };
  return env;
}
