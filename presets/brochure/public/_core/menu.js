// Core, on every page with a folded menu (<details> around a <nav>). The menu itself is HTML and works without this script,
// which only closes it: with Escape, when the keyboard moves on to something behind it, and with a press outside it.
(() => {
  for (const menu of document.querySelectorAll('details')) {
    if (!menu.querySelector('nav')) continue;
    const outside = (el) => Boolean(el) && !menu.contains(el);
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || !menu.open || e.defaultPrevented || e.isComposing) return;
      // The focus must not stay on a link that is no longer there.
      const back = menu.contains(document.activeElement);
      menu.open = false;
      if (back) menu.querySelector('summary')?.focus();
    });
    // No target: the window lost the focus, or a press on something that takes none. That says nothing about the menu.
    menu.addEventListener('focusout', (e) => { if (outside(e.relatedTarget)) menu.open = false; });
    document.addEventListener('pointerdown', (e) => { if (menu.open && outside(e.target)) menu.open = false; });
  }
})();
