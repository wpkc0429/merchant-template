import test from 'node:test';
import assert from 'node:assert/strict';
import { compile, render } from '../core/template.js';

const run = (src, data = {}, opt) => render(compile(src), data, { imageOrigin: 'https://images.example.com', ...opt });

test('values, lists and conditions', () => {
  assert.equal(run('<p title="{{text a.b}}">{{ text a.b }}{{text n}}</p>', { a: { b: '<"\'&' }, n: 0 }), '<p title="&lt;&quot;&#39;&amp;">&lt;&quot;&#39;&amp;0</p>');
  assert.equal(run('{{#each l 2}}<i>{{text item.t}}</i>{{/each}}', { l: [{ t: 1 }, { t: 2 }, { t: 3 }] }), '<i>1</i><i>2</i>');
  assert.equal(run('{{#each l}}{{#each item.tags}}{{text item}},{{/each}}{{text item.t}};{{/each}}', { l: [{ t: 'a', tags: ['x', 'y'] }, { t: 'b', tags: [] }] }), 'x,y,a;b;');
  for (const [v, want] of [['x', 'Y'], [0, 'Y'], [['a'], 'Y'], [{}, 'Y'], ['', 'N'], [null, 'N'], [undefined, 'N'], [false, 'N'], [[], 'N']]) assert.equal(run('{{#if v}}Y{{else}}N{{/if}}', { v }), want, JSON.stringify(v));
  assert.equal(run('<!-- note --><p>a</p>'), '<p>a</p>');
});

test('a missing or wrongly typed value gives an empty string, never an error', () => {
  const src = '<p>{{text a.b.c}}</p><div>{{rich a.b}}</div><a href="{{link a}}">x</a><img src="{{image a.b}}" alt="">{{#each a}}x{{/each}}';
  for (const a of [undefined, null, 1, {}, { b: { c: {} } }, () => 1]) assert.equal(run(src, { a }), '<p></p><div></div><a >x</a><img  alt="">', String(a));
});

test('inherited names are out of reach', () => {
  for (const p of ['__proto__', 'a.__proto__.x', 'constructor', 'a.constructor.name', 'a.prototype']) for (const op of ['text', '#if', '#each', 'rich']) assert.throws(() => compile(`<div>{{${op} ${p}}}</div>`), /forbidden name/);
  // even names the compiler does not know: only own properties are read
  const data = JSON.parse('{"a":{"__proto__":{"evil":"<x>"}},"l":["a"]}');
  assert.equal(run('{{text a.evil}}{{text a.toString}}{{text hasOwnProperty.name}}{{text l.length}}', data), '');
  assert.equal({}.evil, undefined);
});

test('links and images are checked and leave no attribute behind when unsafe', () => {
  assert.equal(run('<a class="b" href="{{link u}}">x</a>', { u: '/news/a?x=1&y="2"' }), '<a class="b" href="/news/a?x=1&amp;y=&quot;2&quot;">x</a>');
  for (const u of ['javascript:alert(1)', 'data:text/html,x', '//evil.test', '&#106;avascript:x', '']) assert.ok(!run('<a href="{{link u}}">x</a>', { u }).match(/href="(?:javascript|data|\/\/)/), u);
  assert.equal(run('<a href="{{link u}}">x</a>', { u: 'JaVascript:alert(1)' }), '<a >x</a>');
  assert.equal(run('<img src="{{image u}}" alt="a">', { u: 'https://evil.test/x.png' }), '<img  alt="a">');
  assert.equal(run('<img src="{{image u}}" alt="a">', { u: 'https://images.example.com/x.png' }), '<img src="https://images.example.com/x.png" alt="a">');
});

test('rich text is sanitized on the way out', () => {
  assert.equal(run('<div>{{rich b}}</div>', { b: '<p onclick=x>a</p><script>1</script></div>' }), '<div><p>a</p></div>');
});

test('the current page is marked by the core', () => {
  const src = '<nav><a href="/">h</a><a class="n" href="/news">n</a></nav><a href="/news">f</a>';
  assert.equal(run(src, {}, { path: '/news' }), '<nav><a href="/">h</a><a class="n" href="/news" aria-current="page">n</a></nav><a href="/news">f</a>');
  assert.match(run(src, {}, { path: '/news/a' }), /href="\/news" aria-current="true"/);
  assert.match(run(src, {}, { path: '/' }), /href="\/" aria-current="page">h<\/a><a class="n" href="\/news">/);
});

test('body class', () => {
  assert.deepEqual(compile('<body class="l-first l-first--data"><p>a</p></body>\n'), { bodyClass: 'l-first l-first--data', nodes: ['<p>', 'a', '</p>', '\n'] });
  for (const bad of ['<p>a</p><body></body>', '<body id="x"></body>', '<body>', '<body><p></body></p>', '<body></body><body></body>', '<body class="a&quot;b"></body>', '<div></body></div>']) assert.throws(() => compile(bad), Error, bad);
});

const REFUSED = {
  'slot in script': '<script>var a = "{{text a}}"</script>',
  'slot in style': '<style>a{color:{{text a}}}</style>',
  'slot in textarea': '<textarea>{{text a}}</textarea>',
  'slot in a comment': '<!-- {{text a}} -->',
  'slot in on*': '<p onclick="{{text a}}">x</p>',
  'slot in style=': '<p style="{{text a}}">x</p>',
  'slot in class': '<p class="{{text a}}">x</p>',
  'slot in id': '<p id="{{text a}}">x</p>',
  'slot as attribute name': '<p {{text a}}>x</p>',
  'slot in attribute name': '<p data-{{text a}}="1">x</p>',
  'slot as tag name': '<{{text a}}>x</p>',
  'slot in tag name': '<p{{text a}}>x</p>',
  'slot without quotes': '<p title={{text a}}>x</p>',
  'slot in single quotes': "<p title='{{text a}}'>x</p>",
  'slot in svg': '<svg><text>{{text a}}</text></svg>',
  'block in a tag': '<p {{#if a}}hidden{{/if}}>x</p>',
  'block in an attribute': '<p title="{{#if a}}x{{/if}}">x</p>',
  'text in href': '<a href="{{text a}}">x</a>',
  'rich in an attribute': '<p title="{{rich a}}">x</p>',
  'link in text': '<p>{{link a}}</p>',
  'link in src': '<img src="{{link a}}">',
  'link with a prefix': '<a href="https://x.test/{{link a}}">x</a>',
  'link twice': '<a href="{{link a}}{{link b}}">x</a>',
  'image in text': '<p>{{image a}}</p>',
  'image in href': '<a href="{{image a}}">x</a>',
  'image on input': '<input type="image" src="{{image a}}">',
  'rich in p': '<p>{{rich a}}</p>',
  'rich in a': '<a href="/"><div>{{rich a}}</div></a>',
  'script': '<script src="/x.js"></script>',
  'script in capitals': '<ScRiPt>x</sCrIpT>',
  'style element': '<style>a{}</style>',
  'iframe': '<iframe src="/"></iframe>',
  'object': '<object data="/x"></object>',
  'base': '<base href="https://evil.test/">',
  'meta': '<meta http-equiv="refresh" content="0;url=https://evil.test">',
  'link element': '<link rel="stylesheet" href="https://evil.test/x.css">',
  'foreignObject': '<svg><foreignObject></foreignObject></svg>',
  'svg use': '<svg><use href="#a"/></svg>',
  'svg animate': '<svg><animate attributeName="href"/></svg>',
  'svg part outside svg': '<path d="M0"/>',
  'on* attribute': '<p onclick="x()">x</p>',
  'on* in capitals': '<p OnClick="x()">x</p>',
  'on* after a slash': '<img/onerror=x>',
  'style attribute': '<p style="color:red">x</p>',
  'srcdoc': '<p srcdoc="x">x</p>',
  'formaction': '<button formaction="https://evil.test">x</button>',
  'form action': '<form method="post" action="https://evil.test"></form>',
  'form without post': '<form data-form="contact"></form>',
  'javascript: link': '<a href="javascript:alert(1)">x</a>',
  'encoded javascript: link': '<a href="java&#115;cript&colon;alert(1)">x</a>',
  'image from elsewhere': '<img src="https://evil.test/x.png">',
  'aria-current': '<a href="/" aria-current="page">x</a>',
  'unknown slot': '{{raw a}}',
  'triple braces': '{{{text a}}}',
  'expression': '{{text a + b}}',
  'call': '{{text a()}}',
  'index': '{{text a[0]}}',
  'open braces': '{{text a',
  'close braces': 'a}}',
  'reserved characters': '\ue0000\ue001',
  'unclosed if': '{{#if a}}x',
  'crossed blocks': '{{#if a}}{{#each b}}{{/if}}{{/each}}',
  'else in each': '{{#each a}}{{else}}{{/each}}',
  'two else': '{{#if a}}{{else}}{{else}}{{/if}}',
  'block opens an element': '{{#if a}}<b>{{/if}}{{text c}}</b>',
  'else swaps elements': '<div>{{#if a}}</div><p>{{else}}{{/if}}</p>',
  'unclosed element': '<div><p>x</p>',
  'wrong end tag': '<div></p></div>',
  'tag cut off': '<p>{{text a}}</p><a href="',
  'slot in a cut off tag': '<p>x</p><a title="{{text a}}"',
};
test('refused by the compiler', async (t) => {
  for (const [name, src] of Object.entries(REFUSED)) await t.test(name, () => assert.throws(() => compile(src, 'views/x.html'), /^Error: views\/x\.html:1: /));
});

test('errors name the line', () => {
  assert.throws(() => compile('<p>\n{{text a}}\n<b onclick="x">x</b></p>', 'v'), /^Error: v:3: attribute onclick/);
});

test('hostile values cannot leave their place', () => {
  const src = '<p title="{{text v}}">{{text v}}</p><a href="{{link v}}">l</a><img src="{{image v}}" alt="{{text v}}"><div>{{rich v}}</div>';
  for (const v of ['"><script>alert(1)</script>', "' onmouseover='alert(1)", '</title></style><img src=x onerror=alert(1)>', '{{text secret}}', '\ue0000\ue001', '${1}', '$&']) {
    const out = run(src, { v, secret: 'SECRET' });
    assert.ok(!/<script|<img src=x|onmouseover='|SECRET/.test(out), out);
    assert.equal((out.match(/<[a-z]/g) ?? []).length, 4, out);
  }
});
