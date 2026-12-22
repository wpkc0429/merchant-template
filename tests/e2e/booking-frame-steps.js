// Driver for the screenshot harness (/__frame): runs one step of the booking flow inside the framed storefront.
// Used by hand through the browser tool: `await run('staff')` etc. Test tooling only; not part of the deployed site.
(function () {
  var F = document.getElementById('f');
  function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function W() { return F.contentWindow; }
  function D() { return W().document; }
  async function until(sel) { for (var i = 0; i < 60; i++) { var e = D().querySelector(sel); if (e) return e; await wait(100); } throw new Error('not found: ' + sel); }
  function radio(name, val) { var e = D().querySelector('input[name="bk-' + name + '"][value="' + val + '"]'); e.checked = true; e.dispatchEvent(new (W().Event)('input', { bubbles: true })); }
  function clickAct(act, a) { D().querySelector('[data-act="' + act + '"]' + (a ? '[data-a="' + a + '"]' : '')).click(); }
  function submitForm() { D().querySelector('form[data-submit]').dispatchEvent(new (W().Event)('submit', { bubbles: true, cancelable: true })); }
  function setVal(k, v) { var e = D().querySelector('[data-k="' + k + '"]'); e.value = v; e.dispatchEvent(new (W().Event)('input', { bubbles: true })); }
  function days() { return [].slice.call(D().querySelectorAll('[data-act="pkDay"]')).filter(function (e) { return !e.disabled; }); }
  window.until = until;
  var S = {
    svc: async function () { W().location.hash = '#/booking'; await wait(700); },
    svc2: async function () { radio('svc', '1'); await wait(150); },
    staff: async function () { await until('input[name="bk-svc"]'); radio('svc', '1'); await wait(100); submitForm(); await wait(500); radio('staff', '0'); await wait(150); },
    time: async function () { submitForm(); await until('[data-act="pkDay"]'); await wait(300); days()[1].click(); await wait(150); D().querySelectorAll('[data-act="pkSlot"]')[2].click(); await wait(200); },
    contact: async function () { submitForm(); await wait(300); },
    contactBad: async function () { submitForm(); await wait(300); },
    contactFilled: async function () { setVal('bk_name', '王小明'); setVal('bk_email', 'xiaoming@example.com'); setVal('bk_phone', '0912-345-678'); setVal('bk_note', '第一次來，皮膚比較敏感。'); await wait(150); },
    review: async function () { submitForm(); await wait(400); },
    reviewAgree: async function () { var c = D().querySelector('[data-k="bk_agree"]'); c.checked = true; c.dispatchEvent(new (W().Event)('input', { bubbles: true })); await wait(200); },
    done: async function () { submitForm(); await wait(900); },
    manage: async function () { D().querySelector('[data-act="bkToManage"]').click(); await wait(900); },
    resched: async function () { clickAct('actOpen', 't|resched'); await until('[data-act="pkSlot"]'); },
    reschedPick: async function () { days()[1].click(); await wait(150); D().querySelectorAll('[data-act="pkSlot"]')[1].click(); await wait(200); },
    reschedConfirm: async function () { clickAct('actToConfirm'); await wait(300); },
    reschedDo: async function () { clickAct('actConfirm'); await wait(700); },
    cancel: async function () { clickAct('actOpen', 't|cancel'); await wait(400); },
    cancelDo: async function () { clickAct('actConfirm'); await wait(700); },
    scroll: async function (y) { W().scrollTo(0, y || 0); await wait(150); }
  };
  window.F = F; window.wait = wait; window.W = W; window.D = D; window.S = S; window.helpers = { radio: radio, clickAct: clickAct, submitForm: submitForm, setVal: setVal, days: days };
  window.run = async function (n, arg) { await S[n](arg); var d = D(); return (d.querySelector('h2') || d.querySelector('h1') || {}).textContent; };
  window.api = function (o) { return fetch('/__set', { method: 'POST', body: JSON.stringify(o) }).then(function (r) { return r.json(); }); };
  // ?auto=staff,time,... runs those steps by itself once the framed page is ready (used for unattended headless screenshots);
  // ?set={"accepting":false} posts scenario settings first. Sets document.title to "ready" when finished.
  var q = new URLSearchParams(location.search);
  if (q.get('auto') !== null || q.get('set')) {
    (async function () {
      try {
        if (q.get('set')) await window.api(JSON.parse(q.get('set')));
        if (q.get('set')) { F.contentWindow.location.reload(); await wait(800); }
        await wait(800);
        var list = (q.get('auto') || '').split(',').filter(Boolean);
        for (var i = 0; i < list.length; i++) await window.run(list[i]);
        if (q.get('sy')) await S.scroll(Number(q.get('sy')));
      } catch (e) { document.title = 'error ' + e.message; return; }
      document.title = 'ready';
    })();
  }
})();
