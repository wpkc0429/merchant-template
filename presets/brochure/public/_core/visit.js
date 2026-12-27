// Core, on every page of a site that counts page views or has a form. No cookie and no identifier.
//   * utm_* of the address a visitor arrived with stays in this tab (sessionStorage) until the form is sent or the tab closes.
//   * With data-api: one report per page view: the path, the host a visitor came from, utm_source. Nothing waits for the
//     answer, and a failure changes nothing. Do Not Track and Global Privacy Control: no report at all.
(() => {
  const { api, key } = document.currentScript.dataset;
  const query = new URLSearchParams(location.search), utm = {};
  for (const k of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content']) if (query.get(k)) utm[k] = query.get(k).slice(0, 100);
  try { if (Object.keys(utm).length) sessionStorage.setItem('core-utm', JSON.stringify(utm)); } catch { /* storage is off */ }

  if (!api || navigator.doNotTrack === '1' || navigator.globalPrivacyControl) return;
  const report = (more) => {
    fetch(`${api}/api/v1/site/analytics/hit`, {
      method: 'POST', keepalive: true, credentials: 'omit',
      headers: { 'Content-Type': 'application/json', 'X-Publishable-Key': key }, body: JSON.stringify({ path: location.pathname, ...more }),
    }).catch(() => {});
  };
  const arrive = () => {
    let from = '';
    try { from = new URL(document.referrer).origin; } catch { /* no referrer */ }
    report({ ...(/^https?:/.test(from) && from !== location.origin ? { referrer: from } : {}), ...(utm.utm_source ? { utm_source: utm.utm_source.slice(0, 60) } : {}) });
  };
  // A page the browser loads ahead counts when it is shown, and a page it brings back from its memory counts again.
  if (document.prerendering) document.addEventListener('prerenderingchange', arrive, { once: true }); else arrive();
  addEventListener('pageshow', (e) => { if (e.persisted) report({}); });
})();
