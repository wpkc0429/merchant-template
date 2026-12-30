/* ============================================================
   commerce/member.js — LOCKED COMMERCE LAYER (do not edit from design work).

   Customer accounts (v0.6.0, D30). The ONLY place that holds a customer session:
     * access token: closure memory only, never stored, never returned;
     * refresh token: one-time (the platform rotates it on every refresh), persisted under
       'shopcommerce:member:<shopSuffix>' in localStorage ("remember me") or sessionStorage.
   Nothing here returns, logs, broadcasts or exposes a token; status() is {signedIn, email}, plus needsVerification: true while the
   platform refuses this member's data until the mailbox is verified. Member ids and token contents are never read or used.
   Passwords are only forwarded to the platform: never stored, never logged, never put in a URL.
   A capture-phase 'submit' guard on document stops every native form submit (Enter in a password
   field would otherwise navigate to ?password=... under 'form-action self'); the design layer
   handles forms through its own delegated 'submit' listener. Core-built payment forms use
   form.submit(), which fires no submit event.
   Multi-tab: the one-time refresh token is rotated under a Web Lock (fallback without Web Locks:
   re-read storage before the call and once more after a 401); other tabs follow through the
   'storage' event and a BroadcastChannel that carries only the words "login" / "logout".
   Loaded before commerce/checkout.js (which freezes ShopCommerce and removes C._internal).
   ============================================================ */
(function (root) {
  'use strict';
  var C = root.ShopCommerce;
  var apiFetch = C._internal.apiFetch;
  var CONFIG = C._internal.config;

  // FNV-1a over the publishable key (same suffix as the cart; not a secret).
  function shopSuffix() {
    var s = String(CONFIG.publishableKey || ''), h = 0x811c9dc5;
    for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = (h * 0x01000193) >>> 0; }
    return h.toString(36);
  }
  var SUFFIX = shopSuffix();
  var KEY = 'shopcommerce:member:' + SUFFIX;
  var LOCK = 'shopcommerce-member-refresh:' + SUFFIX;
  var CHANNEL = 'shopcommerce-member:' + SUFFIX;
  var SKEW_MS = 30000;   // refresh this long before the access token expires

  /* ---------- session (closure only) ---------- */

  var access = '';          // access token (memory only)
  var accessExp = 0;
  var email = '';
  var signedIn = false;
  var listeners = [];
  var inflight = null;      // the one refresh running in this tab
  var epoch = 0;            // bumped on every sign-in and sign-out: a refresh that started before it must not resurrect or overwrite a session
  var channel = null;

  // Some platforms show a member's data only after the mailbox was verified: every member route except /me then answers 403
  // email_not_verified. The first such answer sets `unproved`; from then on those routes are answered here, without a request, until a
  // sign-in, a finished verification or /me says otherwise. `proofs` counts those moments: an answer from before one changes nothing.
  var unproved = false, proofs = 0;
  var ME = '/api/v1/site/me', POINTS = '/api/v1/site/points';

  function status() {
    var s = { signedIn: signedIn, email: email };
    if (signedIn && unproved) s.needsVerification = true;
    return s;
  }
  function unverified(r) { return r.status === 403 && !!r.data && !!r.data.error && r.data.error.code === 'email_not_verified'; }

  function notify() {
    var s = status();
    listeners.slice().forEach(function (fn) { try { fn(s); } catch (e) { /* a listener must not break the session */ } });
  }

  function setSession(a, expiresIn, mail, replaceEmail, proved) {
    var was = signedIn + '|' + email + '|' + unproved;
    if (proved) { unproved = false; proofs++; }
    access = a;
    accessExp = Date.now() + (typeof expiresIn === 'number' && expiresIn > 0 ? expiresIn : 900) * 1000;
    signedIn = true;
    if (replaceEmail) email = typeof mail === 'string' ? mail : '';
    else if (typeof mail === 'string' && mail) email = mail;
    if (was !== signedIn + '|' + email + '|' + unproved) notify();
  }

  function clearMemory() {
    var was = signedIn;
    epoch++;
    access = ''; accessExp = 0; email = ''; signedIn = false; unproved = false; proofs++;
    if (was) notify();
  }

  /* ---------- refresh token storage ---------- */

  // The store this tab's own session lives in ('' = none yet). A "stay signed in" session (localStorage) is shared by the tabs that hold it;
  // a session-only one (sessionStorage) is private to its tab. Once a tab owns one it reads, writes and clears only that store, so a tab
  // with a private session is never taken over, signed out or revoked by another tab's remembered session (and the other way round).
  var myKind = '';
  var held = '';   // the refresh token this tab itself last stored: a different value in storage means another tab changed the session

  function readStored() {
    var stores = myKind ? [myKind] : ['localStorage', 'sessionStorage'];
    for (var i = 0; i < stores.length; i++) {
      try {
        var st = root[stores[i]], v = st && st.getItem(KEY);
        if (typeof v === 'string' && v) return { value: v, kind: stores[i] };
      } catch (e) { /* storage unavailable */ }
    }
    return { value: '', kind: '' };
  }
  function writeStored(value, kind) {
    if (myKind && myKind !== kind) { try { root[myKind].removeItem(KEY); } catch (e) { /* none */ } }   // this tab moved from one store to the other
    myKind = kind; held = value;
    try { root[kind].setItem(KEY, value); } catch (e) { /* full or blocked: the session lives in memory only */ }
  }
  function clearStored() {
    if (myKind) { try { root[myKind].removeItem(KEY); } catch (e) { /* none */ } }
    myKind = ''; held = '';
  }

  function tell(msg) { try { if (channel) channel.postMessage(msg); } catch (e) { /* none */ } }

  /* ---------- refresh ---------- */

  function hasLocks() {
    return !!(root.navigator && root.navigator.locks && typeof root.navigator.locks.request === 'function');
  }

  // One refresh attempt for the stored token. -> 'ok' | 'none' | 'auth' | 'offline'
  function refreshOnce(allowRetry, switched) {
    var tok = readStored(), ep = epoch;
    if (!tok.value) return Promise.resolve('none');
    myKind = tok.kind;
    if (held && tok.value !== held) switched = true;   // another tab replaced this tab's session: do not carry the old email over
    return apiFetch('/api/v1/site/auth/refresh', { method: 'POST', body: { refresh_token: tok.value } }).then(function (r) {
      if (ep !== epoch) return 'auth';   // the customer signed out (or in again) while this was in flight: drop the answer
      if (r.status === 200 && r.data && typeof r.data.access_token === 'string' && r.data.access_token) {
        // Compare-and-set (we hold the lock): only write the rotated token back if storage still holds the one we used. If another tab
        // signed out meanwhile (storage empty) the answer is dropped; if it signed in or rotated (a different value) its value wins.
        var now = readStored();
        if (!now.value) return 'auth';
        // Another tab signed in (or rotated) in the meantime: its token is the live one. Drop this answer and use that token once, so the
        // email check below notices a different customer instead of keeping the old customer's access token.
        if (now.value !== tok.value) return allowRetry ? refreshOnce(false, true) : 'auth';
        if (typeof r.data.refresh_token === 'string' && r.data.refresh_token) writeStored(r.data.refresh_token, tok.kind);
        var a = r.data.access_token, ex = r.data.expires_in;
        // The email always comes from the platform (tokens do not carry it and it is not kept in storage), so a session restored after another
        // tab switched user never keeps the previous user's email. A failure leaves it empty; loadProfile fills it later.
        return apiFetch(ME, { auth: a }).then(function (m) {
          if (ep !== epoch) return 'auth';
          // if /me fails the same lineage keeps the email it had (the checkout lock must not vanish on a hiccup)
          setSession(a, ex, m.status === 200 && m.data && typeof m.data.email === 'string' ? m.data.email : (switched ? '' : email), true,
            m.status === 200 && m.data ? m.data.email_verified !== false : switched);   // what /me says decides; without an answer another member starts afresh
          return 'ok';
        });
      }
      if (r.status === 401 || r.status === 400) {
        // Another tab may have rotated the token between our read and the call: if storage now holds a different value, use it once.
        var again = readStored();
        if (allowRetry && again.value && again.value !== tok.value) return refreshOnce(false);
        if (again.value === tok.value || !again.value) { clearStored(); clearMemory(); tell('logout'); }
        return 'auth';
      }
      return 'offline';   // network failure, timeout, 429, 5xx: keep the token, try again later
    });
  }

  function refresh() {
    if (inflight) return inflight;
    var run = function () { return refreshOnce(true); };
    var p = hasLocks() ? root.navigator.locks.request(LOCK, run) : run();
    inflight = Promise.resolve(p).catch(function () { return 'offline'; }).then(function (res) {
      inflight = null;
      return res;
    });
    return inflight;
  }

  function accessValid() { return !!access && Date.now() < accessExp - SKEW_MS; }

  // -> Promise<boolean> (is there a usable access token now)
  function ensureAccess() {
    if (accessValid()) return Promise.resolve(true);
    return refresh().then(function (res) { return res === 'ok'; });
  }

  // Authenticated request: refreshes first when needed, retries once on 401. -> { r } | { reason:'auth'|'offline' }
  // opts.look: ask although the route is known to be closed (loadProfile({ again: true }) only).
  function authed(path, opts) {
    opts = opts || {};
    if (unproved && path !== ME && !opts.look) return Promise.resolve({ r: { status: 403, data: { error: { code: 'email_not_verified' } } } });
    function call() {
      var o = { method: opts.method, body: opts.body, auth: access }, at = proofs;
      return apiFetch(path, o).then(function (r) {
        if (unverified(r) && signedIn && at === proofs && !unproved) { unproved = true; notify(); }
        return r;
      });
    }
    return ensureAccess().then(function (ok) {
      if (!ok) {
        if (readStored().value) return { reason: 'offline' };
        if (signedIn) clearMemory();   // memory-only session whose token is gone: it cannot recover, so do not claim to be signed in
        return { reason: 'auth' };
      }
      return call().then(function (r) {
        if (r.status !== 401) return { r: r };
        access = ''; accessExp = 0;
        return refresh().then(function (res) {
          if (res !== 'ok') { if (res === 'none') clearMemory(); return { reason: res === 'offline' ? 'offline' : 'auth' }; }
          return call().then(function (r2) {
            if (r2.status === 401) return { reason: 'auth' };   // refused even with a fresh token: this call fails (storage is left as it is)
            return { r: r2 };
          });
        });
      });
    });
  }

  function fail(x) {   // x from authed() -> { ok:false, reason, error }
    if (x.reason) return { ok: false, reason: x.reason, error: x.reason === 'offline' ? C.describeApiError({ status: 0 }) : '' };
    if (x.r.status === 0) return { ok: false, reason: 'offline', error: C.describeApiError(x.r) };
    if (unverified(x.r)) return { ok: false, reason: 'email_not_verified', error: '' };
    return { ok: false, reason: 'api', error: C.describeApiError(x.r) };
  }

  /* ---------- sign in / up ---------- */

  function str(v) { return typeof v === 'string' ? v : ''; }

  function adopt(r, mail, remember) {
    epoch++;
    writeStored(r.data.refresh_token, remember ? 'localStorage' : 'sessionStorage');
    // The token response carries no email: ask the platform (falls back to what was typed).
    setSession(r.data.access_token, r.data.expires_in, mail, false, true);
    return apiFetch(ME, { auth: access }).then(function (m) {
      var e = m.status === 200 && m.data && typeof m.data.email === 'string' && m.data.email ? m.data.email : mail;
      email = e;
      notify();
      tell('login');
      return { ok: true };
    });
  }

  function validTokenResponse(r) {
    return r.status === 200 && r.data && typeof r.data.access_token === 'string' && r.data.access_token &&
      typeof r.data.refresh_token === 'string' && r.data.refresh_token;
  }

  function login(o) {
    o = o || {};
    var mail = str(o.email).trim(), pw = str(o.password);
    if (!mail || !pw) return Promise.resolve({ ok: false, reason: 'bad_credentials' });
    return apiFetch('/api/v1/site/auth/login', { method: 'POST', body: { email: mail, password: pw } }).then(function (r) {
      if (validTokenResponse(r)) return adopt(r, mail, o.remember === true);
      if (r.status === 429) return { ok: false, reason: 'rate_limited' };
      if (r.status === 0) return { ok: false, reason: 'offline' };
      if (r.status === 503 || r.status === 404) return { ok: false, reason: 'disabled' };
      if (r.status >= 500) return { ok: false, reason: 'offline' };
      return { ok: false, reason: 'bad_credentials' };
    });
  }

  function register(o) {
    o = o || {};
    var mail = str(o.email).trim(), pw = str(o.password);
    return apiFetch('/api/v1/site/auth/register', { method: 'POST', body: { email: mail, password: pw } }).then(function (r) {
      if (validTokenResponse(r)) return adopt(r, mail, o.remember === true);
      if (r.status === 429) return { ok: false, reason: 'rate_limited', details: [] };
      if (r.status === 0) return { ok: false, reason: 'offline', details: [] };
      if (r.status === 503 || r.status === 404) return { ok: false, reason: 'disabled', details: [] };
      var err = (r.data && r.data.error) || {};
      if (r.status === 422 && err.code === 'validation_failed') {
        var d = Array.isArray(err.details) ? err.details : [];
        return { ok: false, reason: 'invalid', details: d.map(function (x) { return { pointer: str(x && x.pointer), message: str(x && x.message) }; }) };
      }
      return { ok: false, reason: 'failed', details: [] };   // the platform deliberately does not say why
    });
  }

  function logout() {
    if (!myKind) return Promise.resolve({ ok: true });   // this tab has no session of its own: never revoke another tab's
    var tok = readStored().value;
    clearStored(); clearMemory(); tell('logout');   // always: local state goes first, whatever the network does
    if (!tok) return Promise.resolve({ ok: true });
    return apiFetch('/api/v1/site/auth/logout', { method: 'POST', body: { refresh_token: tok }, timeoutMs: 5000 })
      .then(function () { return { ok: true }; }, function () { return { ok: true }; });
  }

  /* ---------- password reset (platform endpoints may not exist yet: 404/501/503 = unavailable) ---------- */

  function unavailable(status) { return status === 404 || status === 501 || status === 503; }

  function requestPasswordReset(mail) {
    mail = str(mail).trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(mail)) return Promise.resolve({ ok: false, reason: 'invalid' });
    return apiFetch('/api/v1/site/auth/password-reset/request', { method: 'POST', body: { email: mail } }).then(function (r) {
      if (r.status === 202 || r.status === 200 || r.status === 204) return { ok: true };
      if (r.status === 0) return { ok: false, reason: 'offline' };
      if (r.status === 429) return { ok: false, reason: 'rate_limited' };
      if (r.status === 422 || r.status === 400) return { ok: false, reason: 'invalid' };
      if (unavailable(r.status)) return { ok: false, reason: 'unavailable' };   // the platform has no reset (or no SMTP): hide the feature
      return { ok: false, reason: 'offline' };   // any other server trouble is temporary: the design keeps the screen and lets the customer retry
    });
  }

  // o: { token, password }. The confirm endpoint answers 200 {"email":"..."} (the email is only given to the holder of the
  // one-time token, which was mailed to that address). The core then signs the customer in with that email and the new
  // password (remember=false: this tab only) and answers {ok:true, signedIn:true}. When the answer carries no email (an older
  // platform answered 204) or the sign-in itself does not work, the reset still succeeded: {ok:true, signedIn:false}, and the
  // design sends the customer to the login screen with a note. The password only travels in the two POST bodies; it is never
  // stored, logged or placed in a URL, and the email is never taken from the design.
  function completePasswordReset(o) {
    o = o || {};
    var token = str(o.token), pw = str(o.password);
    if (!token) return Promise.resolve({ ok: false, reason: 'invalid_token' });
    if (pw.length < 8) return Promise.resolve({ ok: false, reason: 'weak_password' });
    return apiFetch('/api/v1/site/auth/password-reset/confirm', { method: 'POST', body: { token: token, password: pw } }).then(function (r) {
      if (r.status === 204 || r.status === 200) {
        var mail = r.data && typeof r.data.email === 'string' ? r.data.email.trim() : '';
        if (!mail || mail.length > 320 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(mail)) return { ok: true, signedIn: false };
        return login({ email: mail, password: pw, remember: false }).then(function (res) { return { ok: true, signedIn: !!(res && res.ok) }; });
      }
      if (r.status === 401) return { ok: false, reason: 'invalid_token' };
      if (r.status === 422) return { ok: false, reason: 'weak_password' };
      if (r.status === 429) return { ok: false, reason: 'rate_limited' };
      if (r.status === 0) return { ok: false, reason: 'offline' };
      if (r.status === 404 || r.status === 501) return { ok: false, reason: 'unavailable' };   // no such endpoint
      return { ok: false, reason: r.status >= 500 ? 'offline' : 'invalid_token' };   // a temporary 5xx must not burn the one-time link: the design lets the customer retry
    });
  }

  /* ---------- e-mail verification (404 = the platform does not have it switched on) ----------
     The one-time token of the mailed link is taken out of the address bar by api.js; it is read here and never returned, stored or logged. */

  var verifyLink = C._internal.verifyLink, confirming = null;

  // Confirms the address with the token of the opened link. Call it when the visitor presses a button, never on opening the page: mail
  // scanners open links too. Two calls at once are one request; a newer link opened meanwhile is a request of its own.
  // -> { ok:true } | { ok:false, reason: 'no_token' | 'invalid_token' (expired, used or wrong: ask for a new mail) | 'unavailable' |
  //    'rate_limited' | 'offline' }. After the last two the token is kept, so calling again is a retry.
  // confirmEmail({ peek: true }) sends nothing: 'waiting' = a link's token is here, or 'no_token'.
  // The session of the signed-in member goes along. A platform that wants more than the mailed link answers 'password_needed' when there is
  // none (or it belongs to another account): ask for the password of the account and call confirmEmail({ password }). A missing password, a
  // wrong one and an account that takes none for a while are the same answer, and the link stays usable after each of them. With a password
  // the session stays out of it: the link may belong to another account than the one that is signed in, and only /me says what holds for that one.
  function confirmEmail(o) {
    var sent = verifyLink.token();
    if (o && o.peek === true) return Promise.resolve({ ok: false, reason: sent ? 'waiting' : 'no_token' });
    if (!sent) return Promise.resolve({ ok: false, reason: 'no_token' });
    var pw = str(o && o.password), body = pw ? { token: sent, password: pw } : { token: sent };
    if (confirming && confirming.sent === sent && confirming.pw === !!pw) return confirming.promise;
    var run = confirming = { sent: sent, pw: !!pw, promise: null };
    // have: 'ok' = with the session, anything else = without. -> { r, used, have }
    function send(have) {
      var used = have === 'ok' && signedIn ? access : '';
      return apiFetch('/api/v1/site/auth/email-verification/confirm', { method: 'POST', body: body, auth: used || undefined }).then(function (r) { return { r: r, used: used, have: have }; });
    }
    function session() { return !signedIn || pw ? Promise.resolve('none') : accessValid() ? Promise.resolve('ok') : refresh(); }
    // Somebody is signed in, but the session cannot be renewed at the moment: "try again", not the question for the password.
    function later(x) { return x.r.status === 403 && x.have === 'offline' ? { r: { status: 0 }, used: '' } : x; }
    run.promise = readyPromise.then(session).then(send).then(function (x) {
      if (x.r.status !== 403 || !x.used) return later(x);
      // The access token may be older than the platform's rule (or than the last verification): one fresh one before the password is asked for.
      if (access === x.used) { access = ''; accessExp = 0; }
      return session().then(function (have) { return have === 'ok' ? send(have) : later({ r: x.r, used: '', have: have }); });
    }).then(function (x) {
      var r = x.r;
      if (confirming === run) confirming = null;
      if (r.status === 403) return { ok: false, reason: 'password_needed' };
      if (r.status === 429) return { ok: false, reason: 'rate_limited' };
      if (r.status !== 404 && r.status !== 501 && (r.status === 0 || r.status >= 500)) return { ok: false, reason: 'offline' };
      if (verifyLink.token() === sent) verifyLink.drop();
      if (r.status === 204 || r.status === 200) {
        if (signedIn) proofs++;   // refusals still on their way are older than this
        // The session was the proof. Access tokens from before the verification stop working: the next member request fetches a new one first.
        if (signedIn && unproved && x.used) { access = ''; accessExp = 0; unproved = false; notify(); }
        else if (signedIn && unproved) return loadProfile().then(function () { return { ok: true }; });
        return { ok: true };
      }
      return { ok: false, reason: r.status === 404 || r.status === 501 ? 'unavailable' : 'invalid_token' };
    });
    return run.promise;
  }

  // Asks for a new verification mail: for the signed-in member, or for the given address. The platform answers the same whether or not the
  // address has an account, is verified already, or was mailed a moment ago: ok means "asked", never "sent".
  function resendVerification(mail) {
    mail = signedIn && email ? email : str(mail).trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(mail)) return Promise.resolve({ ok: false, reason: 'invalid' });
    return apiFetch('/api/v1/site/auth/email-verification/resend', { method: 'POST', body: { email: mail } }).then(function (r) {
      if (r.status === 202 || r.status === 200 || r.status === 204) return { ok: true };
      if (r.status === 429) return { ok: false, reason: 'rate_limited' };
      if (r.status === 422 || r.status === 400) return { ok: false, reason: 'invalid' };
      return { ok: false, reason: unavailable(r.status) ? 'unavailable' : 'offline' };
    });
  }

  /* ---------- account data (platform's own shapes) ---------- */

  function pageQuery(o) {
    o = o || {};
    var page = parseInt(o.page, 10), size = parseInt(o.pageSize, 10);
    if (!(page >= 1)) page = 1;
    if (!(size >= 1)) size = 10;
    if (size > 50) size = 50;
    return { page: page, size: size, qs: '?page=' + page + '&page_size=' + size };
  }

  // While the member still has to verify the mailbox this asks /me only: { ok:false, reason:'email_not_verified' }, or, once it is verified
  // (also on another device), the member's data as usual. { again: true } = the customer asks to look again: then one of the closed routes
  // itself decides, which also notices a platform that does not want the verification any more (/me goes on saying "not verified" there).
  function loadProfile(o) {
    if (!unproved) return profileNow();
    var again = !!o && o.again === true;
    return authed(again ? POINTS : ME, { look: again }).then(function (x) {
      if (x.reason || x.r.status !== 200 || !x.r.data) return fail(x);
      if (!again && x.r.data.email_verified === false) return { ok: false, reason: 'email_not_verified', error: '' };
      if (unproved) { unproved = false; proofs++; notify(); }
      return profileNow();
    });
  }
  function profileNow() {
    return Promise.all([authed(ME), authed(POINTS)]).then(function (res) {
      for (var i = 0; i < 2; i++) {
        if (res[i].reason || res[i].r.status !== 200 || !res[i].r.data) return fail(res[i]);
      }
      var me = res[0].r.data, pts = res[1].r.data, lv = pts.level;
      if (typeof me.email === 'string' && me.email && me.email !== email) { email = me.email; notify(); }
      var profile = {
        email: typeof me.email === 'string' ? me.email : email,
        points: typeof pts.points === 'number' ? pts.points : 0,
        level: lv && typeof lv === 'object'
          ? { name: str(lv.name), discountPercent: typeof lv.discount_percent === 'number' ? lv.discount_percent : 0, minPoints: typeof lv.min_points === 'number' ? lv.min_points : 0 }
          : null
      };
      if (typeof me.email_verified === 'boolean') profile.emailVerified = me.email_verified;   // only a platform with verification on says it
      return { ok: true, profile: profile };
    });
  }

  function loadPointHistory(o) {
    var q = pageQuery(o);
    return authed('/api/v1/site/points/transactions' + q.qs).then(function (x) {
      if (x.reason || x.r.status !== 200 || !x.r.data || !Array.isArray(x.r.data.transactions)) return fail(x);
      return { ok: true, transactions: x.r.data.transactions, page: x.r.data.page || q.page, pageSize: x.r.data.page_size || q.size, total: x.r.data.total || 0 };
    });
  }

  function listOrders(o) {
    var q = pageQuery(o);
    return authed('/api/v1/site/orders' + q.qs).then(function (x) {
      if (x.reason || x.r.status !== 200 || !x.r.data || !Array.isArray(x.r.data.orders)) return fail(x);
      return { ok: true, orders: x.r.data.orders, page: x.r.data.page || q.page, pageSize: x.r.data.page_size || q.size, total: x.r.data.total || 0 };
    });
  }

  function orderId(id) {
    var n = typeof id === 'number' ? id : (/^\d{1,12}$/.test(String(id)) ? parseInt(id, 10) : 0);
    return n >= 1 && n === Math.floor(n) ? n : 0;
  }

  function loadOrder(id) {
    var n = orderId(id);
    if (!n) return Promise.resolve({ ok: false, reason: 'not_found', error: '' });
    return authed('/api/v1/site/orders/' + n).then(function (x) {
      if (!x.reason && x.r.status === 404) return { ok: false, reason: 'not_found', error: '' };
      if (x.reason || x.r.status !== 200 || !x.r.data) return fail(x);
      return { ok: true, order: x.r.data };
    });
  }

  // customer-order-cancel helpers (private to this file, duplicated in checkout.js: the exported surface is public-api.json).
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

  // POST /site/orders/{id}/cancel (customer-order-cancel). Optional {reasonCode, reason}. A repeat cancel of the caller's own order is a
  // 200 replay, so retrying after a dropped connection is safe. The platform decides eligibility (order.can_cancel).
  // -> { kind:'cancelled', order } | { kind:'error', status, code, reason, message }  (status 0 = network; reason = error.details.code of a 409)
  function cancelOrder(id, o) {
    var n = orderId(id);
    if (!n) return Promise.resolve({ kind: 'error', status: 404, code: 'not_found', reason: '', message: '' });
    return authed('/api/v1/site/orders/' + n + '/cancel', { method: 'POST', body: cancelBody(o) }).then(function (x) {
      if (x.reason) return { kind: 'error', status: x.reason === 'offline' ? 0 : 401, code: x.reason === 'offline' ? '' : 'unauthorized', reason: '', message: '' };
      return cancelResult(x.r);
    });
  }

  function loadOrderShipments(id) {
    var n = orderId(id);
    if (!n) return Promise.resolve({ ok: false, reason: 'not_found', error: '' });
    return authed('/api/v1/site/orders/' + n + '/shipments').then(function (x) {
      if (!x.reason && x.r.status === 404) return { ok: false, reason: 'not_found', error: '' };
      if (x.reason || x.r.status !== 200 || !x.r.data || !Array.isArray(x.r.data.shipments)) return fail(x);
      return { ok: true, shipments: x.r.data.shipments };
    });
  }

  // -> { kind:'form', form } | { kind:'url', url } | { kind:'failed' } (hand it to checkout.redirectToPayment)
  function startPayment(id) {
    var n = orderId(id);
    if (!n) return Promise.resolve({ kind: 'failed' });
    return authed('/api/v1/site/orders/' + n + '/payments', { method: 'POST' }).then(function (x) {
      var d = !x.reason && x.r.status === 201 && x.r.data;
      if (d && d.redirect_form) return { kind: 'form', form: d.redirect_form };
      if (d && typeof d.redirect_url === 'string' && /^https?:\/\//i.test(d.redirect_url)) return { kind: 'url', url: d.redirect_url };
      return { kind: 'failed' };
    });
  }

  /* ---------- address book (member-address-book; a platform with the feature off answers 404 on every route) ---------- */

  var ME_ADDR = '/api/v1/site/me/addresses';
  var addrOff = false;   // learnt from the first 404 of the list: this page load never asks again

  function addrOf(a) {
    if (!a || typeof a !== 'object' || !orderId(a.id)) return null;
    return {
      id: a.id, label: str(a.label), name: str(a.recipient_name), phone: str(a.phone), line1: str(a.line1), line2: str(a.line2),
      city: str(a.city), postalCode: str(a.postal_code), country: str(a.country), isDefault: a.is_default === true
    };
  }
  var ADDR_FIELD = { '/label': 'label', '/recipient_name': 'name', '/phone': 'phone', '/line1': 'line1', '/line2': 'line2', '/city': 'city', '/postal_code': 'postalCode', '/country': 'country', '/is_default': 'isDefault' };

  // -> { ok:false, reason: 'auth' | 'offline' | 'server' | 'not_found' | 'limit' | 'invalid' (fields) | 'rate_limited' | 'email_not_verified' | 'api', maybeSent? }
  // maybeSent: a write whose outcome is unknown (no answer or 5xx). There is no idempotency key here, so a repeat could store the address
  // twice: read the list again instead.
  function addrFail(x, write) {
    if (x.reason) return { ok: false, reason: x.reason };   // stopped before the request was sent
    var s = x.r.status, out = { ok: false, reason: 'api' };
    if (unverified(x.r)) out.reason = 'email_not_verified';
    else if (s === 0 || s >= 500 || (write && s < 300)) { out.reason = s >= 500 ? 'server' : 'offline'; if (write) out.maybeSent = true; }   // < 300: the answer was cut off on the way
    else if (s === 404) out.reason = 'not_found';
    else if (s === 409) out.reason = 'limit';
    else if (s === 429) out.reason = 'rate_limited';
    else if (s === 422 || s === 400) {
      var err = (x.r.data && x.r.data.error) || {}, fields = {};
      (Array.isArray(err.details) ? err.details : []).forEach(function (d) { var f = ADDR_FIELD[str(d && d.pointer)]; if (f) fields[f] = true; });
      out.reason = 'invalid'; out.fields = fields;
    }
    return out;
  }

  // -> { ok:true, addresses:[{id,label,name,phone,line1,line2,city,postalCode,country,isDefault}] } (the default one first) | { ok:false, reason }
  // reason 'off': the platform does not offer an address book; show nothing.
  function listAddresses() {
    if (addrOff) return Promise.resolve({ ok: false, reason: 'off' });
    return authed(ME_ADDR).then(function (x) {
      if (!x.reason && x.r.status === 404) { addrOff = true; return { ok: false, reason: 'off' }; }
      if (!x.reason && x.r.status === 200 && x.r.data && Array.isArray(x.r.data.addresses)) return { ok: true, addresses: x.r.data.addresses.map(addrOf).filter(Boolean) };
      return addrFail(x, false);
    });
  }

  // o: an address as listAddresses returns it; with an id it replaces that address as a WHOLE (a field left out is emptied), without one it
  // adds a new address. isDefault:true makes it the default; anything else leaves the default as it is.
  function saveAddress(o) {
    o = o || {};
    var id = o.id ? orderId(o.id) : 0;
    if (o.id && !id) return Promise.resolve({ ok: false, reason: 'not_found' });
    var body = { recipient_name: str(o.name).trim(), phone: str(o.phone).trim(), line1: str(o.line1).trim(), city: str(o.city).trim(), postal_code: str(o.postalCode).trim(), country: str(o.country).trim() };
    if (str(o.label).trim()) body.label = o.label.trim();
    if (str(o.line2).trim()) body.line2 = o.line2.trim();
    if (o.isDefault === true) body.is_default = true;
    return authed(ME_ADDR + (id ? '/' + id : ''), { method: id ? 'PUT' : 'POST', body: body }).then(function (x) {
      var a = !x.reason && (x.r.status === 200 || x.r.status === 201) && addrOf(x.r.data);
      return a ? { ok: true, address: a } : addrFail(x, true);
    });
  }

  // Deletes for good (orders keep their own copy). When it was the default the platform picks another one: read the list again.
  function deleteAddress(id) {
    var n = orderId(id);
    if (!n) return Promise.resolve({ ok: false, reason: 'not_found' });
    return authed(ME_ADDR + '/' + n, { method: 'DELETE' }).then(function (x) {
      return !x.reason && (x.r.status === 204 || x.r.status === 200) ? { ok: true } : addrFail(x, true);
    });
  }

  /* ---------- startup, other tabs, submit guard ---------- */

  var readyPromise = readStored().value
    ? refresh().then(status, status)
    : Promise.resolve(status());

  function onOtherTab() {
    var tok = readStored().value;
    if (!tok && signedIn) { clearMemory(); }                         // the other tab signed out
    else if (tok && !signedIn) { refresh().then(function () { /* state change notifies */ }); }   // the other tab signed in
  }
  if (typeof root.addEventListener === 'function') {
    root.addEventListener('storage', function (e) { if (!e || e.key === KEY || e.key === null) onOtherTab(); });
  }
  if (typeof root.BroadcastChannel === 'function') {
    try {
      channel = new root.BroadcastChannel(CHANNEL);
      channel.onmessage = function (e) {
        // only follow a sign-out when this tab has no session of its own left (a sessionStorage session is private to its tab)
        if (e && e.data === 'logout') { if (signedIn && myKind !== 'sessionStorage' && !readStored().value) clearMemory(); }
        else if (e && e.data === 'login') { if (!signedIn && readStored().value) refresh(); }
      };
    } catch (e) { channel = null; }
  }

  // The hard line against passwords in URLs: every native submit is cancelled before the design layer sees it (cancelling does not
  // stop propagation: a delegated 'submit' listener still runs). Payment forms built by checkout.js use form.submit(), which fires no event.
  if (root.document && typeof root.document.addEventListener === 'function') {
    root.document.addEventListener('submit', function (e) { e.preventDefault(); }, true);
  }

  C._internal.memberAuthed = authed;   // for commerce/booking.js (removed with C._internal by checkout.js); never reaches the design layer

  C.member = {
    ready: function () { return readyPromise; },
    status: status,
    onChange: function (fn) {
      if (typeof fn !== 'function') return function () {};
      listeners.push(fn);
      return function () { var i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); };
    },
    register: register,
    login: login,
    logout: logout,
    requestPasswordReset: requestPasswordReset,
    completePasswordReset: completePasswordReset,
    confirmEmail: confirmEmail,
    resendVerification: resendVerification,
    loadProfile: loadProfile,
    loadPointHistory: loadPointHistory,
    listOrders: listOrders,
    loadOrder: loadOrder,
    loadOrderShipments: loadOrderShipments,
    cancelOrder: cancelOrder,
    startPayment: startPayment,
    listAddresses: listAddresses,
    saveAddress: saveAddress,
    deleteAddress: deleteAddress
  };
})(window);
