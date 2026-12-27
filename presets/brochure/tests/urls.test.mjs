import test from 'node:test';
import assert from 'node:assert/strict';
import { safeHref, safeImage, safePath } from '../core/urls.js';
import { storefrontContent } from './helpers.mjs';

const IMG = 'https://images.example.com';
const HREFS = {
  ok: ['https://a.test/x?y=1#z', 'HTTP://a.test', 'mailto:a@b.test', 'tel:+8862', '/about', '/', '#top', 'about', 'a/b:c', '?q=1'],
  bad: ['', 'javascript:alert(1)', 'JAVASCRIPT:alert(1)', 'java\nscript:alert(1)', ' javascript:alert(1)', '\u0001javascript:x', 'data:text/html,x', 'vbscript:x', 'file:///etc/passwd', 'blob:https://a.test/1',
    '//evil.test', '/\\evil.test', '\\\\evil.test', 'x\\y', '/a\r\nSet-Cookie: x=1', '/a ', `/${'a'.repeat(2048)}`, '\u2028/a', null, undefined, 1, {}, ['/a']],
};
const IMAGES = {
  ok: [`${IMG}/a.webp`, `${IMG}/shops/1/a.webp?x=1`],
  bad: ['', 'https://images.example.com.evil.test/a.png', 'https://user@images.example.com/a.png', 'https://evil.test/a.png', 'http://images.example.com/a.png', 'data:image/png;base64,AA', 'javascript:alert(1)', `${IMG}/a b.png`, `${IMG}/a.png\n`, '//images.example.com/a.png', 'a.png', null, {}],
};

test('links and images get the same answers here and in the storefront template', () => {
  const other = storefrontContent();
  for (const v of HREFS.ok) { assert.equal(safeHref(v), v); assert.equal(other.safeHref(v), v); }
  for (const v of HREFS.bad) { assert.equal(safeHref(v), '', String(v)); assert.equal(other.safeHref(v), '', String(v)); }
  for (const v of IMAGES.ok) { assert.equal(safeImage(v, IMG), v); assert.equal(other.safeImageSrc(v), v); }
  for (const v of IMAGES.bad) { assert.equal(safeImage(v, IMG), '', String(v)); assert.equal(other.safeImageSrc(v), '', String(v)); }
});

test('files of this site are images only under /assets/', () => {
  assert.equal(safeImage('/assets/img/a-1.webp', IMG), '/assets/img/a-1.webp');
  for (const v of ['/other/a.png', '/assets/../x.png', '/assets/%2e%2e/x.png', '/assets/a.png?x', '/assets\\a.png']) assert.equal(safeImage(v, IMG), '', v);
  assert.equal(safeImage('https://x.test/a.png', ''), '');
});

test('paths for a Location header', () => {
  for (const v of ['/', '/about', '/news/hello-1']) assert.equal(safePath(v), v);
  for (const v of ['', '//evil.test', '/\\evil', '/a\r\nX: 1', '/a%0d%0a', '/A', '/a/', '/a?b', 'https://evil.test', undefined, null]) assert.equal(safePath(v), '', String(v));
});
