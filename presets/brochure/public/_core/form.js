// Core: sends the form of a page to the platform (POST /api/v1/site/forms/<key>/submissions). The fields come from the view, the
// rest of the markup from core/forms.js. The checks here are the platform's own (its answer stays the last word); they
// only say everything at once and in the visitor's language.
(() => {
  const { api, key, form: formKey, turnstile } = document.currentScript.dataset;
  const form = document.querySelector('form[data-form]');
  const status = form?.querySelector('.core-status'), trap = form?.querySelector('#core-website');
  if (!status || !trap) return;
  const contact = form.querySelector('.core-contact');
  const button = form.querySelector('[type="submit"], button:not([type])');
  const WAIT = 20_000;
  form.noValidate = true; // the messages below take over from the browser's

  /* ---- fields ---- */
  const names = () => {
    const groups = new Map();
    for (const c of form.elements) if (c.name && c !== trap && /^(?:INPUT|SELECT|TEXTAREA)$/.test(c.tagName)) groups.set(c.name, [...(groups.get(c.name) ?? []), c]);
    return groups;
  };
  // Boxes in one <fieldset> are one question with several answers; "consent" is a yes. core/template.js refuses the rest.
  const isList = ([c]) => c.type === 'checkbox' && c.name !== 'consent' && Boolean(c.closest('fieldset'));
  /** The number to send, or '' when it is none. The rule of the platform (phonenum.Clean), step by step, never a stricter one:
      tests/fixtures/phone-numbers.json holds the examples of both. Full-width characters and dashes of all kinds become ordinary ones. */
  function phone(v) {
    const s = v.replace(/[\uff01-\uff5e]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/\u3000/g, ' ').replace(/[\u2010-\u2015\u2212\u30fc]/g, '-').trim();
    if (/^\+?[0-9][0-9 ()-]{5,29}$/.test(s)) return s;
    // An area code in brackets, dots, an extension.
    const number = /^(\(?\+?[0-9][0-9 ().-]{5,29}?)(?: ?(?:#|ext\.?|分機|轉) ?[0-9]{1,6})?$/i.exec(s)?.[1] ?? '', digits = number.replace(/[^0-9]/g, '').length;
    if (digits < 7 || digits > 15 || !/^[^()]*(?:\([^()]*\)[^()]*)*$/.test(number)) return '';
    return s.replace(/^\(([0-9]+)\) */, '$1-'); // an older platform does not take "(02) 1234-5678"
  }
  function value(group) {
    const [c] = group;
    if (isList(group)) return group.filter((b) => b.checked).map((b) => b.value);
    if (c.type === 'checkbox') return c.checked;
    if (c.type === 'radio') return group.find((b) => b.checked)?.value ?? '';
    if (c.tagName === 'SELECT') return c.value; // the platform compares an option to the letter
    const v = c.value.trim();
    return c.type === 'tel' ? phone(v) || v : v;
  }
  const REQUIRED = '這一欄要填', EMAIL = '信箱格式不對，例如 name@example.com', PHONE = '電話格式不對，例如 0912-345-678，有分機就寫 02-1234-5678 #12';
  // The platform's own codes (details[].code). An older platform sends none; a code that is not here gets the general text.
  const CODES = { required: REQUIRED, invalid_email: EMAIL, invalid_phone: PHONE, invalid_date: '日期不對，請重新選擇', invalid_option: '請重新選擇', too_long: '內容太長了，請縮短', invalid_characters: '有不能使用的字元，請重新輸入' };
  function problem(group, v) {
    const [c] = group, length = [...String(v)].length;
    if (c.type === 'checkbox' && !isList(group)) return c.required && !v ? '要勾選這一項才能送出' : '';
    if (c.validity?.badInput) return c.type === 'email' ? EMAIL : '日期沒有填完整';
    if (!v.length) return !group.some((b) => b.required) ? '' : c.tagName === 'SELECT' || c.type === 'radio' || isList(group) ? '請選擇一項' : REQUIRED;
    if (c.tagName === 'SELECT' || c.type === 'radio' || Array.isArray(v)) return '';
    const most = c.tagName === 'TEXTAREA' ? 5000 : { email: 254, tel: 30 }[c.type] ?? 200;
    if (length > most) return `最多 ${most} 個字，現在有 ${length} 個字`;
    // Stricter than the platform on purpose: it takes name@gmail, but nobody can answer there, so the visitor hears it now.
    if (c.type === 'email' && !/^[^\0-\x20\x7f@<>",;]+@[^\0-\x20\x7f@<>",;]+\.[^\0-\x20\x7f@<>",;.]+$/.test(v)) return EMAIL;
    return c.type === 'tel' && !phone(v) ? PHONE : '';
  }

  /* ---- messages ---- */
  const shown = new Map(); // field name -> what clear() has to take back
  function clear(name) {
    shown.get(name)?.();
    shown.delete(name);
  }
  function complain(name, group, text) {
    clear(name);
    const [c] = group, inside = isList(group) || c.type === 'radio' ? c.closest('fieldset') : null;
    const ids = (c.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
    // A theme may have prepared the place for the message, with a text of its own.
    const own = ids.map((id) => document.getElementById(id)).find((e) => e?.hasAttribute('data-field-error'));
    const note = own ?? document.createElement('p'), before = own?.textContent;
    if (own) own.hidden = false;
    else {
      note.id = `core-error-${name}`;
      note.className = 'core-error b-error';
      if (inside) inside.append(note); else (c.closest('label') ?? c).after(note);
    }
    note.textContent = text;
    const target = inside ?? c;
    const old = target.getAttribute('aria-describedby');
    if (!own) target.setAttribute('aria-describedby', [old, note.id].filter(Boolean).join(' '));
    for (const b of group) b.setAttribute('aria-invalid', 'true');
    shown.set(name, () => {
      for (const b of group) b.removeAttribute('aria-invalid');
      if (own) { own.hidden = true; own.textContent = before; return; }
      note.remove();
      if (old) target.setAttribute('aria-describedby', old); else target.removeAttribute('aria-describedby');
    });
  }
  /** Shows the problems, a Map from field name to text, and goes to the first one. */
  function complainAll(problems, groups) {
    for (const [name, text] of problems) complain(name, groups.get(name), text);
    say(`有 ${problems.size} 個欄位要修改，修改後再送一次。`, true);
    groups.get(problems.keys().next().value)[0].focus();
  }
  // The block a theme has for "sent" or "not sent", next to its form.
  const block = (state) => form.parentElement.querySelector(`:scope > [data-state="${state}"]`);
  function say(text, isError = false) {
    const failed = block('failed');
    if (failed) failed.hidden = true;
    if (contact) contact.hidden = true;
    status.className = `core-status${isError ? ' is-error' : ''}`;
    status.textContent = text;
  }
  /** Not sent, and not because of a field: says why, and how else to reach the site. What was typed stays. */
  function fail(text) {
    const failed = block('failed'), line = failed?.querySelector('p');
    say(line ? '' : text, true);
    if (contact) contact.hidden = false; // a theme's block may name the phone only
    if (!line) return;
    line.textContent = text;
    failed.hidden = false;
    failed.scrollIntoView({ block: 'nearest' });
  }
  function done(message, fields, groups) {
    const sent = block('sent'), line = sent?.querySelector('p');
    try { sessionStorage.removeItem('core-utm'); } catch { /* storage is off */ }
    let place = status;
    if (line) {
      place = sent;
      if (message && message !== '已收到，謝謝。') line.textContent = message; // the owner's own text goes before the theme's
      // The theme shows invented values here: the visitor's own take their place, and a row without one goes.
      for (const dt of sent.querySelectorAll('dt')) {
        const name = [...groups].find(([, [c]]) => c.labels?.[0]?.textContent.trim().startsWith(dt.textContent.trim()))?.[0];
        const own = fields[name], dd = dt.nextElementSibling, date = /^(\d{4})-(\d\d)-(\d\d)$/.exec(own);
        if (typeof own === 'string' && own) dd.textContent = date ? `${date[1]} 年 ${Number(date[2])} 月 ${Number(date[3])} 日` : own;
        else { dd?.remove(); dt.remove(); }
      }
      sent.hidden = false;
    } else {
      say(message || '已收到，謝謝。');
      form.after(status);
    }
    form.hidden = true;
    place.setAttribute('tabindex', '-1');
    place.focus();
  }

  /* ---- Turnstile ---- */
  let widget, blocked = false;
  if (turnstile) {
    const box = document.createElement('div');
    box.className = 'core-turnstile';
    let row = button ?? status;
    while (row.parentElement !== form) row = row.parentElement;
    row.before(box);
    const script = document.createElement('script');
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    script.onerror = () => { blocked = true; };
    script.onload = () => { widget = window.turnstile.render(box, { sitekey: turnstile, size: 'flexible', 'response-field': false, 'error-callback': () => { blocked = true; return true; }, callback: () => { blocked = false; } }); };
    document.head.append(script);
  }
  const token = () => (widget === undefined ? '' : window.turnstile.getResponse(widget) ?? '');

  /* ---- sending ---- */
  const utm = () => { try { return JSON.parse(sessionStorage.getItem('core-utm')) ?? {}; } catch { return {}; } };
  const minutes = (seconds) => (seconds > 0 ? `過大約 ${Math.ceil(seconds / 60)} 分鐘` : '過幾分鐘');

  function refused(r, body, groups) {
    const code = body?.error?.code, details = body?.error?.details;
    if (r.status === 422 && Array.isArray(details)) {
      const at = details.map((d) => String(d?.pointer));
      if (at.includes('/turnstile_token')) return fail(turnstile ? '防機器人驗證沒有通過，請完成上方的驗證後再送一次。' : '這個表單目前無法送出。');
      const problems = new Map(details.filter((d) => groups.has(String(d?.pointer).replace('/fields/', ''))).map((d) => [d.pointer.replace('/fields/', ''), Object.hasOwn(CODES, d.code ?? d.message) ? CODES[d.code ?? d.message] : '這一欄的內容不符合格式，請檢查後再送一次']));
      if (problems.size) return complainAll(problems, groups);
    }
    if (r.status === 429) return fail(`送出的次數太多了，請${minutes(Number(r.headers.get('Retry-After')))}再送一次。`);
    if (r.status === 413) return fail('內容太長了，請縮短後再送一次。');
    if (code === 'verification_unavailable') return fail('防機器人驗證暫時沒有回應，請稍後再送一次。');
    if (code === 'idempotency_key_in_progress') return fail('上一次送出還在處理，請過幾分鐘再送一次，不會重複。');
    if (r.status < 500 || code === 'site_disabled') return fail('這個表單目前無法送出。');
    return fail(UNSURE); // perhaps from something between here and the platform, which may have it already
  }

  // Once the request has left, a broken connection does not say on which side of the platform it broke.
  const UNSURE = '沒有收到回應，不確定有沒有送到。再送一次可能會重複，填好的內容會留在這裡。';
  // The same content sent again has the same key, so the platform keeps one of them. An older platform ignores the key, and nothing here
  // can tell, so the text above stays careful.
  let last = {};
  const keyOf = (content) => (content === last.content ? last : (last = { content, key: crypto.randomUUID?.() })).key;
  async function send(fields, groups) {
    let r, body;
    const content = { fields, source_url: location.origin + location.pathname, utm: utm(), website: trap.value }, once = keyOf(JSON.stringify(content));
    const stop = new AbortController(), timer = setTimeout(() => stop.abort(), WAIT);
    try {
      r = await fetch(`${api}/api/v1/site/forms/${formKey}/submissions`, {
        method: 'POST', credentials: 'omit', signal: stop.signal,
        headers: { 'Content-Type': 'application/json', 'X-Publishable-Key': key, ...(once ? { 'Idempotency-Key': once } : {}) },
        body: JSON.stringify({ ...content, ...(turnstile ? { turnstile_token: token() } : {}) }),
      });
      body = await r.json().catch(() => null);
    } catch {
      return fail(UNSURE);
    } finally {
      clearTimeout(timer);
      if (widget !== undefined) window.turnstile.reset(widget); // a token is good for one request
    }
    return r.status === 201 ? done(body?.message, fields, groups) : refused(r, body, groups);
  }

  let sending = false;
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (sending) return; // a double click
    for (const name of [...shown.keys()]) clear(name);
    const groups = names(), fields = {}, problems = new Map();
    for (const [name, group] of groups) {
      fields[name] = value(group);
      const text = problem(group, fields[name]);
      if (text) problems.set(name, text);
    }
    if (problems.size) return complainAll(problems, groups);
    if (navigator.onLine === false) return fail('目前沒有網路，還沒有送出。連上網路後再送一次，填好的內容會留在這裡。');
    if (turnstile && !token()) return fail(blocked ? '防機器人驗證載入不了，可能被瀏覽器的外掛擋住了。請關掉外掛後重新整理。' : '防機器人驗證還沒有完成，請看上方的驗證，完成後再送一次。');
    sending = true;
    button?.setAttribute('aria-disabled', 'true'); // not "disabled": that would throw the keyboard focus away
    say('正在送出…');
    try { await send(fields, groups); } finally { sending = false; button?.removeAttribute('aria-disabled'); }
  });
  // A corrected field loses its message; the next attempt checks it again.
  form.addEventListener('input', (e) => clear(e.target.name));
})();
