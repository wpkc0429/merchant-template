// Core: a preview link of the platform's admin, /_preview#token=...&path=... A browser never sends the part after the "#", so the code is in
// no log and no referrer. It leaves the address before anything else happens and then goes the way of a code that was pasted: the
// form of this page. Not deferred, for that reason. Without a link the page stays as it is.
(() => {
  function take() {
    const link = new URLSearchParams(location.hash.slice(1)), token = link.get('token');
    if (location.hash) history.replaceState(null, '', location.pathname);
    if (!token) return;
    const start = () => {
      const form = document.querySelector('form');
      form.querySelector('#token').value = token;
      form.querySelector('#path').value = link.get('path') ?? ''; // the Worker takes a page of this site only
      form.submit();
      form.reset(); // nothing of it is left when somebody comes back to this page
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
  }
  take();
  window.addEventListener('hashchange', take); // the link was opened in a tab that already shows this page
})();
