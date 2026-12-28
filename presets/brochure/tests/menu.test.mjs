// public/_core/menu.js on a rendered page: what closes the folded menu, and that the page is whole without it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { site, views } from './helpers.mjs';
import { open } from './dom.mjs';

const MENU = '<details class="b-menu"><summary>選單</summary><nav aria-label="選單"><a href="/about">關於</a></nav></details><details class="q"><summary>問</summary><p>答</p></details>';
const with_ = { ...views, home: views.home.replace('</header>', `${MENU}</header>`) };

async function page() {
  const { html, headers } = await site({ sources: with_ }).request('/');
  const p = await open(html, { url: 'https://www.example.com/' }), menu = p.document.querySelector('details.b-menu');
  p.fire = (t, e) => { for (const f of p.events[t] ?? []) f({ defaultPrevented: false, ...e }); };
  return Object.assign(p, { html, headers, menu, summary: menu.querySelector('summary'), link: menu.querySelector('a'), other: p.document.querySelector('details.q') });
}
const hold = (p) => { p.menu.contains = (e) => [p.menu, p.summary, p.link].includes(e); p.menu.open = true; p.other.open = true; };

test('Escape closes it and gives the focus back; other keys and other <details> are left alone', async () => {
  const p = await page();
  hold(p);
  p.link.focus();
  p.fire('keydown', { key: 'a' });
  p.fire('keydown', { key: 'Escape', isComposing: true });
  assert.equal(p.menu.open, true);
  p.fire('keydown', { key: 'Escape' });
  assert.deepEqual([p.menu.open, p.other.open, p.document.activeElement === p.summary], [false, true, true]);
  p.other.focus();
  p.fire('keydown', { key: 'Escape' });
  assert.equal(p.document.activeElement, p.other, 'a closed menu takes no focus');
});

test('it closes when the focus or a press goes elsewhere, not when the window loses the focus', async () => {
  const p = await page(), leave = (to) => { for (const f of p.menu.on.focusout) f({ relatedTarget: to }); };
  hold(p);
  leave(null); leave(p.link);
  p.fire('pointerdown', { target: p.link });
  assert.equal(p.menu.open, true);
  leave(p.other);
  assert.equal(p.menu.open, false);
  hold(p);
  p.fire('pointerdown', { target: p.other });
  assert.equal(p.menu.open, false);
});

test('the script comes from the site itself, and only on a page with such a menu', async () => {
  const p = await page();
  assert.match(p.html, /<script src="\/_core\/menu\.js" defer><\/script>/);
  assert.match(p.headers.get('content-security-policy'), /script-src[^;]*'self'/);
  assert.doesNotMatch((await site().request('/')).html, /menu\.js/);
  assert.match(p.html, /<details class="b-menu"><summary>/, 'the menu itself is HTML');
});
