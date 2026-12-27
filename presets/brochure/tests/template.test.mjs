import test from 'node:test';
import assert from 'node:assert/strict';
import { scanHtml } from '../../../scripts/lib/html-scan.mjs';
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
  for (const a of [undefined, null, 1, {}, { b: { c: {} } }, () => 1]) assert.equal(run(src, { a }), '<p></p><div></div><a>x</a><img alt="">', String(a));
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
  assert.equal(run('<a href="{{link u}}">x</a>', { u: 'JaVascript:alert(1)' }), '<a>x</a>');
  assert.equal(run('<img src="{{image u}}" alt="a">', { u: 'https://evil.test/x.png' }), '<img alt="a">');
  assert.equal(run('<img src="{{image u}}" alt="a">', { u: 'https://images.example.com/x.png' }), '<img src="https://images.example.com/x.png" alt="a">');
});

test('a link that opens another window gets the same rel as in rich text', () => {
  const plain = '<a href="https://a.test/" target="_blank" rel="noopener noreferrer">x</a>';
  const src = '<a href="https://a.test/" target="_blank">x</a>';
  assert.equal(run(src), plain);
  assert.equal(run('<div>{{rich b}}</div>', { b: src }), `<div>${plain}</div>`);
  assert.equal(run('<a href="{{link u}}" target="_blank">x</a>', { u: 'https://a.test/' }), plain);
  for (const rel of ['opener', 'OPENER', '&#111;pener', '', 'noreferrer opener']) assert.equal(run(`<a rel="${rel}" href="https://a.test/" target="_blank">x</a>`), plain, rel);
  assert.equal(run('<a rel="nofollow &quot;x" href="/" target="other">x</a>'), '<a href="/" target="other" rel="noopener noreferrer nofollow &quot;x">x</a>');
  assert.equal(run('<a rel="nofollow" href="https://a.test/">x</a>'), '<a rel="nofollow" href="https://a.test/">x</a>');
  assert.throws(() => compile('<a target="_blank" rel="{{text a}}" href="/">x</a>'), /no slot is allowed in rel/);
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
  assert.deepEqual(compile('<body class="l-first l-first--data"><p>a</p></body>\n'), { bodyClass: 'l-first l-first--data', form: '', fields: [], edits: [], menu: false, nodes: ['<p', '>', 'a', '</p>', '\n'] });
  for (const bad of ['<p>a</p><body></body>', '<body id="x"></body>', '<body>', '<body><p></body></p>', '<body></body><body></body>', '<body class="a&quot;b"></body>', '<div></body></div>']) assert.throws(() => compile(bad), /<\/?body>|does not close|is not closed|element <body>|body class/, bad);
});

const inForm = (html) => `<form method="post" data-form="contact">${html}</form>`;
test('what a form sends', () => {
  const v = compile(inForm(`<input name="name" required><input type="tel" name="phone"><select name="size"><option value="">請選擇</option><option>\n 1&nbsp;到  2 位 </option><option value="b&amp;c">x</option></select>
<fieldset><input type="checkbox" name="days" value="一"><input type="checkbox" name="days" value="二"></fieldset><fieldset><input type="checkbox" name="consent" required></fieldset><button type="submit">送出</button>`));
  assert.deepEqual(v.fields, [
    { name: 'name', type: 'text', required: true, options: [] }, { name: 'phone', type: 'phone', required: false, options: [] },
    { name: 'size', type: 'select', required: false, options: ['1\u00a0到 2 位', 'b&c'] }, { name: 'days', type: 'multiselect', required: false, options: ['一', '二'] },
    { name: 'consent', type: 'consent', required: true, options: [] },
  ]);
  assert.equal(compile(inForm('<select name="a"><option>{{text site.name}}</option></select>')).fields[0].options, null);
  assert.deepEqual(compile('<input type="checkbox" class="b-toggle" id="menu">').fields, []); // outside a form nothing is sent
});

// name: [view, the exact reason]. The reason matters: a view may also be refused for something else in it.
const REFUSED = {
  'slot in script': ['<script>var a = "{{text a}}"</script>', 'element <script> is not allowed'],
  'slot in style': ['<style>a{color:{{text a}} }</style>', 'element <style> is not allowed'],
  'slot in textarea': ['<textarea>{{text a}}</textarea>', 'a slot sits where no slot is allowed (tag, attribute name, comment, script, style or textarea)'],
  'slot in a comment': ['<!-- {{text a}} -->', 'a slot sits where no slot is allowed (tag, attribute name, comment, script, style or textarea)'],
  'slot in on*': ['<p onclick="{{text a}}">x</p>', 'attribute onclick is not allowed'],
  'slot in style=': ['<p style="{{text a}}">x</p>', 'attribute style is not allowed'],
  'slot in class': ['<p class="{{text a}}">x</p>', 'no slot is allowed in class of <p>'],
  'slot in id': ['<p id="{{text a}}">x</p>', 'no slot is allowed in id of <p>'],
  'slot as attribute name': ['<p {{text a}}>x</p>', 'attribute {{...}} is not allowed'],
  'slot in attribute name': ['<p data-{{text a}}="1">x</p>', 'attribute data-{{...}} is not allowed'],
  'slot as tag name': ['<{{text a}}>x', 'a "<" that starts no tag must be written as &lt;'],
  'slot as tag name in an element': ['<p><{{text a}}></p>', 'a "<" that starts no tag must be written as &lt;'],
  'tag built by a block': ['<{{#if a}}meta http-equiv="refresh" content="0;url=https://evil.test">{{/if}}', 'a "<" that starts no tag must be written as &lt;'],
  'script built by a block': ['<{{#if a}}script src="/assets/a.js">{{/if}}', 'a "<" that starts no tag must be written as &lt;'],
  'tag built by a list': ['<{{#each a}}{{text item}}{{/each}}>', 'a "<" that starts no tag must be written as &lt;'],
  'tag built by else': ['{{#if a}}<{{else}}{{/if}}base href="https://evil.test">', 'a "<" that starts no tag must be written as &lt;'],
  'tag built by a dropped comment': ['<<!-- x -->img src=x onerror=alert(1)>', 'a "<" that starts no tag must be written as &lt;'],
  'end tag built by a dropped comment': ['<div><<!-- x -->/div><b>x</b></div>', 'a "<" that starts no tag must be written as &lt;'],
  'end tag built by a slot': ['<div></{{text a}}></div>', 'a slot sits where no slot is allowed (tag, attribute name, comment, script, style or textarea)'],
  'lone < in text': ['<p>1 < 2</p>', 'a "<" that starts no tag must be written as &lt;'],
  'lone < at the end': ['<p>x</p><', 'a "<" that starts no tag must be written as &lt;'],
  'slot in tag name': ['<p{{text a}}>x</p>', 'element <p{{...}}> is not allowed'],
  'slot without quotes': ['<p title={{text a}}>x</p>', 'a slot in title needs double quotes around the value'],
  'slot in single quotes': ["<p title='{{text a}}'>x</p>", 'a slot in title needs double quotes around the value'],
  'slot in svg': ['<svg><text>{{text a}}</text></svg>', 'no slot inside <svg>'],
  'block in a tag': ['<p {{#if a}}hidden{{/if}}>x</p>', 'attribute {{...}}hidden{{...}} is not allowed'],
  'block in an attribute': ['<p title="{{#if a}}x{{/if}}">x</p>', 'title takes {{text}} only'],
  'text in href': ['<a href="{{text a}}">x</a>', 'href takes {{link}} only'],
  'rich in an attribute': ['<p title="{{rich a}}">x</p>', 'title takes {{text}} only'],
  'link in text': ['<p>{{link a}}</p>', '{{link}} belongs in <a href="..."> only'],
  'link in src': ['<img src="{{link a}}">', 'src takes {{image}} only'],
  'link with a prefix': ['<a href="https://x.test/{{link a}}">x</a>', '{{link}} must be the whole value of href'],
  'link twice': ['<a href="{{link a}}{{link b}}">x</a>', '{{link}} must be the whole value of href'],
  'image in text': ['<p>{{image a}}</p>', '{{image}} belongs in <img src="..."> only'],
  'image in href': ['<a href="{{image a}}">x</a>', 'href takes {{link}} only'],
  'image on input': ['<input type="image" src="{{image a}}">', 'no slot is allowed in src of <input>'],
  'rich in p': ['<p>{{rich a}}</p>', '{{rich}} may not be inside <p>'],
  'rich in a': ['<a href="/"><div>{{rich a}}</div></a>', '{{rich}} may not be inside <a>'],
  'script': ['<script src="/x.js"></script>', 'element <script> is not allowed'],
  'script in capitals': ['<ScRiPt>x</sCrIpT>', 'element <script> is not allowed'],
  'style element': ['<style>a{}</style>', 'element <style> is not allowed'],
  'iframe': ['<iframe src="/"></iframe>', 'element <iframe> is not allowed'],
  'object': ['<object data="/x"></object>', 'element <object> is not allowed'],
  'base': ['<base href="https://evil.test/">', 'element <base> is not allowed'],
  'meta': ['<meta http-equiv="refresh" content="0;url=https://evil.test">', 'element <meta> is not allowed'],
  'link element': ['<link rel="stylesheet" href="https://evil.test/x.css">', 'element <link> is not allowed'],
  'foreignObject': ['<svg><foreignObject></foreignObject></svg>', 'element <foreignobject> is not allowed'],
  'svg use': ['<svg><use href="#a"/></svg>', 'element <use> is not allowed'],
  'svg animate': ['<svg><animate attributeName="href"/></svg>', 'element <animate> is not allowed'],
  'svg part outside svg': ['<path d="M0"/>', 'element <path> is not allowed'],
  'on* attribute': ['<p onclick="x()">x</p>', 'attribute onclick is not allowed'],
  'on* in capitals': ['<p OnClick="x()">x</p>', 'attribute onclick is not allowed'],
  'on* after a slash': ['<img/onerror=x>', 'attribute onerror is not allowed'],
  'style attribute': ['<p style="color:red">x</p>', 'attribute style is not allowed'],
  'srcdoc': ['<p srcdoc="x">x</p>', 'attribute srcdoc is not allowed'],
  'formaction': ['<button formaction="https://evil.test">x</button>', 'attribute formaction is not allowed'],
  'form action': ['<form method="post" data-form="contact" action="https://evil.test"></form>', 'attribute action is not allowed'],
  'form without a key': ['<form method="post"><button>x</button></form>', 'a form needs data-form="...", the key of the form on the platform'],
  'form with a bad key': ['<form method="post" data-form="../x"></form>', 'a form needs data-form="...", the key of the form on the platform'],
  'form key from content': ['<form method="post" data-form="{{text a}}"></form>', 'a form needs data-form="...", the key of the form on the platform'],
  'class of the core': ['<p class="b core-trap">x</p>', 'class "b core-trap": names that start with core- belong to the core'],
  'class of the core, written with a reference': ['<p class="&#99;ore-status">x</p>', 'class "&#99;ore-status": names that start with core- belong to the core'],
  'id of the core': ['<p id="core-website">x</p>', 'id "core-website": names that start with core- belong to the core'],
  'body class of the core': ['<body class="core-page"><p>x</p></body>', 'names that start with core- belong to the core'],
  'field without a name': [inForm('<input type="text">'), 'a field needs a name of a-z, 0-9 and _, not ""'],
  'field with a bad name': [inForm('<input name="First-Name">'), 'a field needs a name of a-z, 0-9 and _, not "First-Name"'],
  'file': [inForm('<input type="file" name="cv">'), 'the platform has no field for <input type="file">'],
  'select with several answers': [inForm('<select name="a" multiple><option>x</option></select>'), 'the platform has no field for <select multiple>'],
  'button with a name': [inForm('<input type="submit" name="go">'), 'a button is no field: it needs no name'],
  'two fields of one name': [inForm('<input name="a"><textarea name="a"></textarea>'), 'two fields are called "a"'],
  'a box alone with another name': [inForm('<label><input type="checkbox" name="agree">x</label>'), 'a checkbox by itself must be called consent, not "agree"; boxes of one question belong in a <fieldset>'],
  'a single box in a fieldset': [inForm('<fieldset><input type="checkbox" name="agree" value="x"></fieldset>'), '"agree" is a single box in a <fieldset> and would be sent as a list; a yes is called consent'],
  'a box without a value': [inForm('<fieldset><input type="checkbox" name="a"><input type="checkbox" name="a" value="x"></fieldset>'), 'a choice of "a" needs a value, the text of its option on the platform'],
  'two forms': ['<form method="post" data-form="a"></form><form method="post" data-form="b"></form>', 'a view has at most one form, outside {{#each}}'],
  'form in a loop': ['{{#each a}}<form method="post" data-form="a"></form>{{/each}}', 'a view has at most one form, outside {{#each}}'],
  'form without post': ['<form data-form="contact"></form>', 'a form needs method="post", so that its fields can never end up in a URL'],
  'javascript: link': ['<a href="javascript:alert(1)">x</a>', 'unsafe href "javascript:alert(1)"'],
  'encoded javascript: link': ['<a href="java&#115;cript&colon;alert(1)">x</a>', 'unsafe href "java&#115;cript&colon;alert(1)"'],
  'image from elsewhere': ['<img src="https://evil.test/x.png">', 'src must be a file under /assets/, not "https://evil.test/x.png"'],
  'aria-current': ['<a href="/" aria-current="page">x</a>', 'aria-current is set by the core'],
  'unknown slot': ['{{raw a}}', 'unknown slot {{raw a}}'],
  'triple braces': ['{{{text a}}}', 'unmatched {{ or }}'],
  'expression': ['{{text a + b}}', 'unknown slot {{text a + b}}'],
  'call': ['{{text a()}}', 'unknown slot {{text a()}}'],
  'index': ['{{text a[0]}}', 'unknown slot {{text a[0]}}'],
  'open braces': ['{{text a', 'unmatched {{ or }}'],
  'close braces': ['a}}', 'unmatched {{ or }}'],
  'reserved characters': ['\ue0000\ue001', 'private use characters U+E000 and U+E001 are reserved'],
  'unclosed if': ['{{#if a}}x', '{{#if}} is not closed'],
  'crossed blocks': ['{{#if a}}{{#each b}}{{/if}}{{/each}}', '{{/if}} has no matching start'],
  'else in each': ['{{#each a}}{{else}}{{/each}}', '{{else}} has no matching start'],
  'two else': ['{{#if a}}{{else}}{{else}}{{/if}}', '{{else}} has no matching start'],
  'block opens an element': ['{{#if a}}<b>{{/if}}{{text c}}</b>', 'elements opened inside {{#if}} must be closed inside it'],
  'else swaps elements': ['<div>{{#if a}}</div><p>{{else}}{{/if}}</p>', 'elements opened inside {{#if}} must be closed inside it'],
  'unclosed element': ['<div><p>x</p>', '<div> is not closed'],
  'wrong end tag': ['<div></p></div>', '</p> does not close the last open element'],
  'tag cut off': ['<p>{{text a}}</p><a href="', 'a tag is cut off'],
  'slot in a cut off tag': ['<p>x</p><a title="{{text a}}"', 'a tag is cut off'],
};
test('refused by the compiler', async (t) => {
  for (const [name, [src, reason]] of Object.entries(REFUSED)) await t.test(name, () => assert.throws(() => compile(src, 'views/x.html'), { message: `views/x.html:1: ${reason}` }));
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

test('every piece of text is escaped by itself', () => {
  assert.equal(run('a > b & "c" \'d\' &lt;b&gt;'), 'a &gt; b &amp; &quot;c&quot; &#39;d&#39; &lt;b&gt;');
  assert.equal(run('&l<!-- x -->t;b'), '&amp;lt;b');       // a dropped comment does not complete a reference
  assert.equal(run('&#x3{{text a}}', { a: 'c;' }), '&amp;#x3c;'); // nor does a value
  assert.equal(run('<p title="&#x2{{text a}}" lang=zh>x</p>', { a: '2;' }), '<p title="&amp;#x22;" lang="zh">x</p>');
  assert.equal(run('<textarea>a "b" > </textarea>'), '<textarea>a &quot;b&quot; &gt; </textarea>');
  assert.equal(run('<a title="1" title="2" href="/x" href="javascript:alert(1)">x</a>'), '<a title="1" href="/x">x</a>'); // a duplicate is not written
});

test('random views: what compiles only ever writes allowlisted tags, the same ones for every value', () => {
  const parts = ['<', '>', '</', '/>', '"', "'", '=', ' ', '&', '&lt;', '<!--', '-->', '<!', '<?', 'p', 'b', 'img', 'script', 'meta', 'title', 'onclick', 'href', '<b>', '</b>', '<p>', '</p>', '<p title="', '<a href="', '">', '</a>', '<svg>', '</svg>', '<path d="M0"/>', '<br>', '<textarea>', '</textarea>',
    '{{text v}}', '{{text v}}', '{{rich v}}', '{{link v}}', '{{#if v}}', '{{else}}', '{{/if}}', '{{#each l}}', '{{/each}}', '{{text item}}'];
  let seed = 7, accepted = 0;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed >> 8) % n; };
  const tags = (html) => scanHtml(html).tokens.map((t) => {
    assert.ok(t.type === 'start' || t.type === 'end', html);
    assert.match(t.name, /^(?:p|b|a|img|svg|path|br|textarea)$/, html);
    for (const [name] of t.attrs ?? []) assert.match(name, /^(?:title|href|d)$/, html);
    return t.type + t.name;
  }).join();
  for (let i = 0; i < 60_000; i++) {
    const src = Array.from({ length: 1 + rnd(7) }, () => parts[rnd(parts.length)]).join('');
    let view;
    try { view = compile(src); } catch { continue; }
    accepted++;
    const out = (v) => tags(render(view, { v, l: [v] }));
    const plain = out('x');
    for (const v of ['img src=x onerror=alert(1)>', '"><script>1</script>', '/b>', '!--', 'lt;script&gt;']) assert.equal(out(v), plain, src);
  }
  assert.ok(accepted > 2000, String(accepted));
});
