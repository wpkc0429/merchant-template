import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { scanHtml } from '../../../scripts/lib/html-scan.mjs'; // an independent tokenizer, used as the judge
import { sanitize } from '../core/richtext.js';
import { read } from './helpers.mjs';

const IMG = 'https://images.example.com';
const allow = JSON.parse(read('core/content-allowlist.json'));
const clean = (s) => sanitize(s, IMG);

// Whatever went in: only allowlisted tags and attributes, checked URLs, and balanced tags.
function assertSafe(out, input) {
  const open = [];
  for (const t of scanHtml(out).tokens) {
    const where = `${JSON.stringify(input.slice(0, 200))} -> ${JSON.stringify(out.slice(0, 300))}`;
    assert.ok(t.type === 'start' || t.type === 'end', where);
    assert.ok(Object.hasOwn(allow.elements, t.name), where);
    if (t.type === 'end') { assert.equal(open.pop(), t.name, where); continue; }
    for (const [name, value] of t.attrs) {
      assert.ok(allow.elements[t.name].includes(name) || (name === 'rel' && value === 'noopener noreferrer'), where);
      if (name === 'src') assert.ok(value.startsWith(`${IMG}/`) || value.startsWith('/assets/'), where);
      if (name === 'href') assert.match(value, /^(?:https?:|mailto:|tel:|[/#]|[^:]*(?:[/?#&]|$))/i, where);
    }
    if (!['br', 'hr', 'img'].includes(t.name)) open.push(t.name);
  }
  assert.deepEqual(open, []);
}

test('the allowlist is the same file as the storefront template and, by content, the platform', () => {
  assert.equal(read('core/content-allowlist.json'), readFileSync(new URL('../../../public/commerce/content-allowlist.json', import.meta.url), 'utf8'));
});

// [input, what may not appear in the output (lower case)]
const HOSTILE = [
  // the platform's own vectors (api/internal/cms/richtext)
  ['<p>hi<img src="https://images.example.com/a.png" onerror="alert(1)"></p>', 'onerror', 'alert'],
  ['<p>a</p><script>alert(1)</script>', 'script', 'alert'],
  ['<style>body{display:none}</style><p>x</p>', 'style', 'display'],
  ['<iframe src="https://evil.test">fallback</iframe>', 'iframe', 'evil', 'fallback'],
  ['<a href="javascript:alert(1)">x</a>', 'javascript', 'alert'],
  ['<a href=" java\tscript:alert(1)">x</a>', 'script:', 'alert'],
  ['<a href="vbscript:msgbox(1)">x</a>', 'vbscript'],
  ['<a href="data:text/html;base64,PHNjcmlwdD4=">x</a>', 'data:'],
  ['<img src="data:image/svg+xml;base64,PHN2Zz4=">', '<img', 'data:'],
  ['<img src="http://images.example.com/a.png">', '<img'],
  ['<img src="https://evil.test/a.png"><img src="https://images.example.com.evil.test/a.png">', '<img', 'evil'],
  ['<svg><script>alert(1)</script></svg>', 'svg', 'alert'],
  ['<noscript><p title="</noscript><img src=x onerror=alert(1)>"></noscript>', '<img', 'title'],
  ['<p style="background:url(javascript:alert(1))" class="evil" id="x">x</p>', 'style', 'class', 'id='],
  ['<a href="/ok" onclick="steal()">x</a>', 'onclick', 'steal'],
  ['<a href="/x" rel="opener">x</a>', 'rel'],
  ['<form action="https://evil.test"><input name="pw"></form>', '<form', '<input', 'evil'],
  ['<table><tr><td colspan="2;x">c</td></tr></table>', 'colspan'],
  ['<a href="/x" target="_top">x</a>', 'target'],
  // letter case and character references
  ['<ScRiPt>alert(1)</sCrIpT>', 'script', 'alert'],
  ['<a HREF="JaVaScRiPt:alert(1)">x</a>', 'href', 'alert'],
  ['<a href="&#106;avascript:alert(1)">x</a>', 'href', 'alert'],
  ['<a href="&#0000106avascript:alert(1)">x</a>', 'href', 'alert'],
  ['<a href="&#x6A;&#x61vascript:alert(1)">x</a>', 'href', 'alert'],
  ['<a href="javascript&colon;alert(1)">x</a>', 'href', 'alert'],
  ['<a href="java&Tab;script:alert(1)">x</a>', 'href', 'alert'],
  ['<a href="java&NewLine;script&#58;alert(1)">x</a>', 'href', 'alert'],
  ['<a href="&#1;javascript:alert(1)">x</a>', 'href', 'alert'],
  ['<a href="//evil.test/x">x</a><a href="/\\evil.test">y</a><a href="\\\\evil.test">z</a>', 'evil'],
  // nested, malformed and cut off tags
  ['<scr<script>ipt>alert(1)</scr</script>ipt>', '<script'],
  ['<<script>alert(1)//<</script>', '<script', 'alert'],
  ['<script/x>alert(1)</script/y>', 'script', 'alert'],
  ['<img/src="x"/onerror=alert(1)>', '<img', 'alert'],
  ['<img src="https://images.example.com/a.png"onerror=alert(1)>', 'onerror'],
  ['<p <img src=x onerror=alert(1)>>x</p>', '<img', 'onerror='],
  ['<p title="><script>alert(1)</script>">x</p>', '<script', 'title'],
  ['<img src="https://images.example.com/a.png" onerror="alert(1)', '<img', 'alert'],
  ['<a href="/x" title="a', '<a'],
  ['<!--<img src="--><img src=x onerror=alert(1)//">', '<img', 'onerror='],
  ['<!--> <script>alert(1)</script> -->', '<script', 'alert'],
  ['<![CDATA[<script>alert(1)</script>]]>', '<script'], // a comment up to the first >, then plain text
  ['<?php <script>alert(1)</script> ?>', '<script'],
  ['</p></div></article><script>alert(1)</script>', '</', 'alert'],
  // foreign content and raw text tricks (parser differences)
  ['<math><mtext><table><mglyph><style><!--</style><img title="--&gt;&lt;img src=1 onerror=alert(1)&gt;">', '<img', 'math'],
  ['<svg></p><style><a id="</style><img src=1 onerror=alert(1)>">', '<img', 'svg'],
  ['<template><img src="https://images.example.com/a.png"></template>', '<img'],
  ['<select><option><img src="https://images.example.com/a.png"></select>', '<img'],
  ['<textarea><img src="https://images.example.com/a.png"></textarea>', '<img'],
  ['<xmp><img src=x onerror=alert(1)></xmp><plaintext><script>', '<img', '<script', '<xmp'],
  ['<object data="x"><embed src="y">z</object>', 'object', 'embed', 'z'],
  // breaking out of an attribute
  ['<a href="/x&quot; onmouseover=&quot;alert(1)">x</a>', '" onmouseover'],
  ["<a href='/x\" onmouseover=\"alert(1)'>x</a>", '" onmouseover'],
  ["<a href='/ok' title='\" onclick=\"alert(1)'>x</a>", '" onclick'],
  ['<a href=/ok title=a"onclick="alert(1)>x</a>', 'a"onclick'],
  // names that exist on Object.prototype
  ['<constructor>a</constructor><__proto__ x=1>b</__proto__><toString>c</toString>', '<constructor', '<__proto__', '<tostring'],
];

test('hostile rich text', async (t) => {
  for (const [input, ...banned] of HOSTILE) {
    await t.test(input.slice(0, 70), () => {
      const out = clean(input);
      assertSafe(out, input);
      for (const b of banned) assert.ok(!out.toLowerCase().includes(b), `${b} in ${out}`);
    });
  }
});

test('allowed formatting survives', () => {
  for (const same of [
    '<h2>標題</h2><p><strong>粗體</strong> 與 <em>斜體</em></p>', '<a href="/about">關於</a>', '<a href="https://ok.test/x?a=1&amp;b=2" title="t">x</a>',
    '<a href="mailto:hi@ok.test">m</a><a href="tel:+886212345678">t</a>', '<ul><li>a</li></ul><ol><li>b</li></ol><blockquote>q</blockquote><hr>',
    '<img src="https://images.example.com/a.webp" alt="花" width="300" height="200">', '<p>5 &lt; 6 &amp; &#34;引號&#34;</p>',
    '<table><caption>價目</caption><thead><tr><th scope="col" colspan="2">尺寸</th></tr></thead><tbody><tr><td rowspan="2">S</td></tr></tbody></table>',
  ]) assert.equal(clean(same), same);
  assert.equal(clean('<h1>大標</h1>'), '大標');
  assert.equal(clean('<a href="javascript:x">文字</a>'), '<a>文字</a>');
  assert.equal(clean('<a href="https://ok.test" target="_blank" rel="opener">x</a>'), '<a href="https://ok.test" target="_blank" rel="noopener noreferrer">x</a>');
  assert.equal(clean('a & b < c'), 'a &amp; b &lt; c');
});

test('the text cannot close or reopen the elements around it', () => {
  assert.equal(clean('<b>a</p></div></b>'), '<b>a</b>');
  assert.equal(clean('<li>a</li><td>b</td><tr><th>c'), 'abc');
  assert.equal(clean('<ul><li>a'), '<ul><li>a</li></ul>');
});

test('anything that is not text gives nothing', () => {
  for (const v of [undefined, null, 1, true, {}, ['<p>x</p>']]) assert.equal(clean(v), '');
});

test('size and depth are limited', () => {
  assert.equal(clean('x'.repeat(150_000)).length, 100_000);
  const deep = clean('<b>'.repeat(300) + 'x');
  assert.equal(deep, `${'<b>'.repeat(100)}x${'</b>'.repeat(100)}`);
});

test('random tag soup stays inside the allowlist, and a second pass changes nothing', () => {
  const parts = ['<', '>', '</', '/>', '"', "'", '=', ' ', '\n', '<!--', '-->', '--!>', '<!', '<?', '&', '&lt;', '&#x3c;', '&quot;', 'script', 'style', 'svg', 'math', 'title', 'textarea', 'p', 'a', 'img', 'td', 'li', 'table', 'ul', 'href', 'src', 'onerror', 'javascript:', 'https://images.example.com/x', '\0', '文', ']]>', 'template', 'noscript', '<p>', '<a href="', '<img src="', '<script>', '</script>'];
  let seed = 42;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed >> 8) % n; };
  for (let i = 0; i < 20_000; i++) {
    const input = Array.from({ length: 1 + rnd(18) }, () => parts[rnd(parts.length)]).join('');
    const out = clean(input);
    assertSafe(out, input);
    assert.equal(clean(out), out, JSON.stringify(input));
  }
});

test('the cost stays linear on input built to be slow', () => {
  for (const [name, unit] of Object.entries({ open: '<b>', lt: '<', comment: '<!-- -->', cut: '<!--', attrs: ' a', quote: '<a b="', close: '</b>', raw: '<title>', drop: '<object>', ref: '&#' })) {
    const attr = name === 'attrs';
    let input = (attr ? '<a' : '') + unit.repeat(100_000 / unit.length);
    if (attr) input = `<a ${Array.from({ length: 16_000 }, (_, i) => `a${i}`).join(' ')}>`;
    const t = process.cpuUsage();
    assertSafe(clean(input), name);
    const ms = process.cpuUsage(t).user / 1000;
    assert.ok(ms < 1500, `${name}: ${ms} ms`);
  }
});
