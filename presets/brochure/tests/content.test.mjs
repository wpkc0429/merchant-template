// Page texts and pictures of the owner: the template language, the documents they come from, and content.schema.json.
import test from 'node:test';
import assert from 'node:assert/strict';
import { compile, render } from '../core/template.js';
import { ownText, plain, tied, tiedRich } from '../core/text.js';
import { schemaProblems } from '../scripts/content-schema.mjs';
import { doc, fakeApi, site, TOKEN, views } from './helpers.mjs';

const IMAGES = 'https://images.example.com';
const show = (html, content, global) => render(compile(html), { page: { content }, global }, { imageOrigin: IMAGES }).trim();
const same = (html) => html.replace(/ data-edit(?:-list|-box|-label)?(?:="[^"]*")?/g, '').trim();
const HOSTILE = ['<script>alert(1)</script>', '"><img src=x onerror=alert(1)>', '{{text site.name}}', '</h2><h1>x', "' onclick='x", '&lt;b&gt;'];

const TITLE = '<h2 class="t" aria-label="週一公休" data-edit="page.content.faq.title">週一<wbr>公休，<span class="b-nw">12&nbsp;月</span></h2>';

test('without a text of the owner the view is written byte for byte, without the marks', () => {
  for (const content of [undefined, {}, { faq: {} }, { faq: { title: '' } }, { faq: { title: ' \n' } }, { faq: { title: 7 } }, { faq: { title: null } }, { faq: 'x' }, { faq: { title: '週一公休，12 月' } }, { other: { title: 'x' } }]) assert.equal(show(TITLE, content), same(TITLE), JSON.stringify(content));
});

test('a text of the owner is escaped and marked as theirs', () => {
  assert.equal(show(TITLE, { faq: { title: '全年無休' } }), '<h2 class="t b-own">全年無休</h2>');
  assert.equal(show('<p data-edit="global.header.text">a</p>', {}, { header: { text: 'x\n\n y' } }), '<p class="b-own"><span>x<br>y</span></p>');
  for (const bad of HOSTILE) {
    const out = show(TITLE, { faq: { title: bad } });
    assert.ok(!/<(?!\/?(?:h2|span)\b)/.test(out), out);
    assert.equal(plain(out.replace(/<[^>]*>/g, '')), plain(bad.replace(/&/g, '&amp;').replace(/</g, '&lt;')), out);
  }
});

test('a picture: only from the platform, and the theme\'s alt text never describes another one', () => {
  const IMG = '<img src="/assets/a.webp" alt="一碗飯" width="4" data-edit="page.content.hero.image">';
  const img = (image, image_alt) => show(IMG, { hero: { image, image_alt } });
  assert.equal(img(), same(IMG));
  assert.equal(img('', '一碗飯'), same(IMG));
  assert.equal(img('', '另一碗'), '<img src="/assets/a.webp" alt="另一碗" width="4">');
  assert.equal(img(`${IMAGES}/x.webp`, '一碗飯'), `<img src="${IMAGES}/x.webp" alt="" width="4">`);
  assert.equal(img(`${IMAGES}/x.webp`, '"><script>'), `<img src="${IMAGES}/x.webp" alt="&quot;&gt;&lt;script&gt;" width="4">`);
  for (const bad of ['javascript:alert(1)', 'https://evil.test/x.png', `${IMAGES}.evil.test/x`, 'data:image/svg+xml,x', ['x'], { a: 1 }, 7]) for (const alt of ['一碗飯', '海邊的照片', '']) assert.equal(img(bad, alt), same(IMG), `${bad}: the theme's picture keeps the theme's text`);
});

const LIST = `<section data-edit-box><h2 data-edit="page.content.faq.title">問</h2><ul class="l" data-edit-list="page.content.faq.items">
  <li id="one"><h3 data-edit="item.title">甲</h3><p data-edit="item.text">子<wbr>丑</p></li>
  <li class="big"><h3 data-edit="item.title">乙</h3><p data-edit="item.text">寅</p><p class="n"><b data-edit="item.note">卯</b></p></li>
</ul></section>`;
const items = (...list) => show(LIST, { faq: { items: list } });

test('a list: no list of the owner is the default, and entries can be added, moved, changed and taken out', () => {
  for (const v of [undefined, null, {}, 'x', { 0: { title: 'x' }, length: 1 }]) assert.equal(show(LIST, { faq: { items: v } }), same(LIST));
  const A = { title: '甲', text: '子丑', note: '' }, B = { title: '乙', text: '寅', note: '卯' };
  assert.equal(items(A, B), same(LIST));
  const swapped = items(B, A);
  assert.ok(swapped.indexOf('class="big"') < swapped.indexOf('id="one"') && swapped.includes('子<wbr>丑'), swapped);
  assert.ok(!items(B).includes('甲') && items(B).includes('<li class="big">'));
  const three = items(A, B, { title: '丙', text: '新' });
  assert.equal(three.match(/<li/g).length, 3);
  assert.equal(three.match(/id="one"/g).length, 1, 'an id is never there twice');
  assert.match(three, /<h3 class="b-own">丙<\/h3><p class="b-own">新<\/p>/);
  for (const bad of HOSTILE) assert.ok(!/<(?!\/?(?:section|h2|ul|li|h3|p|b|span|wbr)\b)/.test(items({ title: bad, text: bad, note: bad })), bad);
});

test('an entry never shows a sample text where the owner wrote nothing, nor an empty box', () => {
  const out = items({ title: '丙', text: '', note: '' });
  assert.ok(!/子|寅|卯|<p/.test(out), out);
  assert.match(items({ note: '只有註' }), /<li class="big"><p class="n"><b class="b-own"><span class="b-nw">只有註<\/span><\/b><\/p><\/li>/);
  const cell = '<table><tbody data-edit-list="page.content.plans.items"><tr><th data-edit="item.title">甲</th><td data-edit="item.col_1">子</td></tr></tbody></table>';
  assert.match(show(cell, { plans: { items: [{ title: '丙' }] } }), /<th class="b-own"><span class="b-nw">丙<\/span><\/th><td><\/td>/, 'a cell keeps its column');
});

test('an emptied list goes with its section; a list in which nothing can be used is no list of the owner', () => {
  assert.equal(show(LIST, { faq: { title: '標', items: [] } }), '');
  const theirs = show(LIST, { faq: { title: '標' } });
  for (const list of [[{}], [{ title: ' ', text: '' }], [null, 'x', 3], [[]], [{ title: 7 }], [{ unknown: 'x' }]]) assert.equal(show(LIST, { faq: { title: '標', items: list } }), theirs, JSON.stringify(list));
  assert.equal(items(null, {}, { title: '丙' }).match(/<li/g).length, 1, 'next to a good one they do not count');
  const bare = '<div><ul data-edit-list="page.content.faq.items"><li data-edit="item.text">甲</li></ul></div>';
  assert.equal(show(bare, { faq: { items: [] } }), '<div></div>');
  assert.ok(show(bare, { faq: { items: Array(500).fill({ text: 'x' }) } }).match(/<li/g).length <= 200);
});

test('a picture in a list: the theme\'s photo stays with its own entry only', () => {
  const view = '<ul data-edit-list="page.content.cases.items"><li><img src="/assets/a.webp" alt="甲照" data-edit="item.image"><h3 data-edit="item.title">甲</h3></li></ul>';
  const list = (...l) => show(view, { cases: { items: l } });
  assert.match(list({ title: '甲', image: '', image_alt: '甲照' }), /a\.webp" alt="甲照"/);
  const two = list({ title: '甲', image: '', image_alt: '甲照' }, { title: '乙', image: '', image_alt: '' });
  assert.equal(two.match(/<img/g).length, 1);
  assert.match(list({ title: '甲' }, { title: '乙', image: `${IMAGES}/b.webp`, image_alt: '乙照' }), /b\.webp" alt="乙照"/);
});

const TABLE = `<table><thead><tr><th data-edit="page.content.plans.head">方案</th><th data-edit="page.content.plans.head_1">每人價格</th></tr></thead><tbody data-edit-list="page.content.plans.items">
<tr><th data-edit="item.title">甲</th><td data-label="每人" data-edit-label="page.content.plans.head_1" data-edit="item.col_1">1 元</td></tr><tr><th data-edit="item.title">乙</th><td data-label="每人" data-edit-label="page.content.plans.head_1"><b data-edit="item.col_1">2 元</b></td></tr></tbody></table>`;
test('the name of a column on a phone follows the heading of the owner', () => {
  const table = (plans) => show(TABLE, { plans }), rows = [{ title: '丙', col_1: '3 元' }, { title: '丁', col_1: '4 元' }, { title: '戊', col_1: '5 元' }];
  for (const plans of [{}, { head_1: '' }, { head_1: '每人價格' }, { head_1: 7 }]) assert.equal(table(plans), same(TABLE));
  for (const out of [table({ head_1: '月費' }), table({ head_1: '月費', items: rows })]) {
    assert.match(out, /<th class="b-own"><span class="b-nw">月費<\/span><\/th>/);
    assert.ok(!out.includes('每人') && !out.includes('data-edit'), out);
  }
  assert.equal(table({ head_1: '月費', items: rows }).match(/ data-label="月費"/g).length, 3);
  for (const bad of HOSTILE) assert.ok(!/<(?!\/?(?:table|thead|tbody|tr|th|td|b|span)\b)/.test(table({ head_1: bad, items: rows }).replace(/"[^"]*"/g, '""')), bad);
  assert.throws(() => compile(TABLE.replace('data-edit-label="page.content.plans.head_1"', 'data-edit-label="page.content.plans.head_2"')), /names no heading/);
});

test('marks in the wrong place stop the view', () => {
  for (const [html, why] of [
    ['<p data-edit="page.title">x</p>', /must be page\.content/], ['<p data-edit="page.content.a.__proto__">x</p>', /must be/], ['<p data-edit="item.x">x</p>', /must be/],
    ['<p data-edit="page.content.a.b">{{text site.name}}</p>', /no slot inside data-edit/], ['<p data-edit="page.content.a.b">{{#if site.phone}}x{{/if}}</p>', /no block inside/],
    ['<p data-edit="page.content.a.b"><img src="/assets/a.webp" alt=""></p>', /not allowed inside/], ['<p data-edit="page.content.a.b">x <b data-edit="page.content.a.c">y</b> z</p>', /one piece/],
    ['<ul data-edit-list="page.content.a.b"></ul>', /at least one entry/], ['<ul data-edit-list="page.content.a.b">text</ul>', /elements only/], ['<ul data-edit-list="page.content.a.b"><li>x</li></ul>', /nothing to edit/],
    ['<div data-edit-box><p>x</p></div>', /needs a data-edit-list/], ['<img src="/assets/a.webp" data-edit="page.content.a.b">', /needs src/],
    ['<div><p data-edit="page.content.a.b">x</p><p data-edit="page.content.a.b">y</p></div>', /there twice, not with the same text/],
    ['<ul data-edit-list="page.content.a.b"><li><p data-edit="item.x">x</p><p data-edit="item.x">x</p></li></ul>', /twice in one entry/],
  ]) assert.throws(() => compile(html), why, html);
});

/* ---- the documents ---- */

const HOME = views.home.replace('<p class="lede">', '<h2 data-edit="page.content.hero.title">預設標題</h2><p class="lede">');
const FOOT = (v) => v.replace('<footer class="foot">', '<footer class="foot"><p data-edit="global.footer.text">預設頁尾</p>');
const edited = Object.fromEntries(Object.entries({ ...views, home: HOME }).map(([k, v]) => [k, FOOT(v)]));
const page = (key, content, over = {}) => ({ ...doc(key), type_key: key, title: { home: '首頁', global: '每一頁共用' }[key] ?? key, content, ...over });

test('the page shows its document and the shared one, and its own texts while the platform is offline', async () => {
  const s = site({ sources: edited, docs: [page('home', { hero: { title: '我的標題' } }), page('global', { footer: { text: '我的頁尾' } }), doc('a')] });
  await s.fill();
  const home = (await s.request('/')).html;
  assert.match(home, /<h2 class="b-own">我的標題<\/h2>/);
  for (const p of ['/', '/about', '/news/a', '/none']) assert.match((await s.request(p)).html, /<p class="b-own">我的頁尾<\/p>/, p);
  const titleOf = (html) => /<title>([^<]*)<\/title>/.exec(html)?.[1];
  const without = site({ docs: [] });
  await without.fill();
  assert.ok(!home.includes('data-edit'));
  assert.equal(titleOf(home), titleOf((await without.request('/')).html), 'the name in the list of the platform is not the title of the page');
  assert.equal(titleOf(home), '範例公司');
  s.api.mode = 'down';
  s.time += 3_600_000;
  assert.match((await s.instance().request('/')).html, /我的標題[^]*我的頁尾/, 'the snapshot is kept');
  const cold = site({ sources: edited, api: Object.assign(fakeApi(), { mode: 'down' }) });
  const first = await cold.request('/');
  assert.equal(first.status, 200);
  assert.match(first.html, /<h2>預設標題<\/h2>[^]*<p>預設頁尾<\/p>/);
});

test('extra, missing and wrong parts of a document do no harm', async () => {
  for (const content of [{}, { hero: null }, { hero: { title: { x: 1 }, extra: 'x' }, unknown: { a: 'b' } }, { hero: [] }]) {
    const s = site({ sources: edited, docs: [page('home', content)] });
    await s.fill();
    const r = await s.request('/');
    assert.equal(r.status, 200);
    assert.match(r.html, /<h2>預設標題<\/h2>/, JSON.stringify(content));
  }
});

test('a site without such parts asks for nothing more than before', async () => {
  const docs = () => [page('global', { footer: { text: 'x' } }), doc('a')];
  const s = site({ docs: docs(), drafts: { global: page('global', {}) } });
  await s.preview('/about');
  assert.deepEqual(s.api.calls.filter((c) => /global/.test(c.path)).map((c) => c.path).filter((p) => /preview/.test(p)), []);
});

test('a preview shows the draft of the page and of the shared texts, and nobody else sees it', async () => {
  const s = site({ sources: edited, docs: [page('home', { hero: { title: '已發佈' } })], drafts: { home: page('home', { hero: { title: '草稿標題' } }), global: page('global', { footer: { text: '草稿頁尾' } }) } });
  await s.fill();
  const r = await s.preview('/', TOKEN);
  assert.match(r.html, /草稿標題[^]*草稿頁尾/);
  assert.match(r.headers.get('cache-control'), /no-store/);
  assert.match((await s.preview('/about')).html, /預覽中：頁首與頁尾顯示的是草稿/);
  assert.doesNotMatch((await s.request('/')).html, /草稿/);
});

/* ---- content.schema.json ---- */

const compiledViews = (home) => ({ ...Object.fromEntries(Object.keys(views).map((v) => [v, compile(views[v])])), home: compile(home) });
const text = (value, more = {}) => ({ type: 'string', title: 'x', maxLength: 50, default: value, ...more });
const schema = () => ({ format: 2, documents: { home: { type: 'home' } }, types: { home: { title: '首頁', schema: { type: 'object', additionalProperties: false, properties: {
  faq: { type: 'object', additionalProperties: false, properties: {
    title: text('問'),
    items: { type: 'array', maxItems: 5, items: { type: 'object', additionalProperties: false, properties: { title: text(''), text: text(''), note: text('') } }, default: [{ title: '甲', text: '子丑', note: '' }, { title: '乙', text: '寅', note: '卯' }] },
  } } } } } } });

test('the file and the views have to say the same', () => {
  const V = compiledViews(LIST), faq = (s) => s.types.home.schema.properties.faq.properties;
  assert.deepEqual(schemaProblems(schema(), V), []);
  assert.deepEqual(schemaProblems(null, compiledViews(views.home)), []);
  assert.match(schemaProblems(null, V).join(), /missing, but 2 part/);
  for (const [change, why] of [
    [(s) => { faq(s).title.default = '舊'; }, /home\.faq\.title: its default is not the text in the view/], [(s) => { delete faq(s).title; }, /is in views\/home\.html but not in the file/],
    [(s) => { faq(s).old = text('x'); }, /home\.faq\.old: no view shows it/], [(s) => { faq(s).items.default.pop(); }, /home\.faq\.items: its default/],
    [(s) => { delete faq(s).items.items.properties.note; }, /an entry has no "note"/], [(s) => { faq(s).items.items.properties.x = text(''); }, /no entry in the view has "x"/],
    [(s) => { faq(s).items.maxItems = 1; }, /more entries than maxItems/], [(s) => { faq(s).title['x-editor'] = 'image'; }, /is a text in the view, so its x-editor/], [(s) => { faq(s).title['x-editor'] = 'richtext'; }, /title: is a text in the view/], [(s) => { faq(s).title['x-editor'] = 'link'; }, /title: is a text/],
    [(s) => { faq(s).items.items.properties.text['x-editor'] = 'image'; }, /items\[\]\.text: is a text in the view/], [(s) => { faq(s).title.enum = ['問']; }, /title: "enum" is not possible/], [(s) => { faq(s).title.const = '問'; }, /"const"/],
    [(s) => { faq(s).items.items.properties.note.pattern = 'x'; }, /items\[\]\.note: "pattern"/], [(s) => { s.documents.about = { type: 'home' }; }, /documents\.about must be/], [(s) => { s.documents.start = { type: 'home' }; }, /documents\.start must be/],
    [(s) => { faq(s).title.maxLength = 0; }, /longer than maxLength/], [(s) => { s.documents = {}; }, /documents needs "home"/], [(s) => { s.format = 1; }, /"format": 2/],
  ]) { const s = schema(); change(s); assert.match(schemaProblems(s, V).join('\n'), why); }
  // A picture of a list, and one by itself.
  const P = compiledViews('<div><img src="/assets/a.webp" alt="照" data-edit="page.content.faq.image"><ul data-edit-list="page.content.faq.items"><li><img src="/assets/a.webp" alt="照" data-edit="item.image"><p data-edit="item.text">字</p></li></ul></div>');
  const image = { type: 'string', title: 'x', maxLength: 2048, default: '', 'x-editor': 'image' }, pictures = () => {
    const s = schema(), alt = text('照', { 'x-editor': 'textarea' });
    s.types.home.schema.properties.faq.properties = { image: { ...image }, image_alt: { ...alt }, items: { type: 'array', maxItems: 5, items: { type: 'object', additionalProperties: false, properties: { image: { ...image }, image_alt: text(''), text: text('') } }, default: [{ image: '', image_alt: '照', text: '字' }] } };
    s.documents.article_x = { type: 'article' };
    return s;
  };
  assert.deepEqual(schemaProblems(pictures(), P), []);
  for (const [change, why] of [
    [(s) => { faq(s).image['x-editor'] = 'text'; }, /faq\.image: is a picture in the view/], [(s) => { delete faq(s).image['x-editor']; }, /faq\.image: is a picture/], [(s) => { faq(s).image_alt['x-editor'] = 'image'; }, /image_alt: is a text/],
    [(s) => { faq(s).items.items.properties.image['x-editor'] = 'text'; }, /items\[\]\.image: is a picture/], [(s) => { faq(s).items.items.properties.image_alt['x-editor'] = 'richtext'; }, /items\[\]\.image_alt: is a text/],
  ]) { const s = pictures(); change(s); assert.match(schemaProblems(s, P).join('\n'), why); }
  const s = schema();
  faq(s).title.default = '舊'; faq(s).items.default = [];
  assert.deepEqual(schemaProblems(s, V, { fix: true }), []);
  assert.deepEqual(s, schema());
  assert.match(schemaProblems(schema(), { ...V, article: compile('<p data-edit="page.content.a.b">x</p>') }).join(), /only home, about/);
});

/* ---- numbers and last words ---- */

test('only spans are added to an article: the text is the same for a search engine, a copy and a reader', () => {
  const html = '<p>12 月 28 日（六）開窯，共 12 件，NT$1,200 起，<a href="/x?a=3 件">歡迎帶朋友來</a>看看新的碗。</p><pre>12 件</pre><p>共 <code>3 件</code></p><ul><li>短</li></ul><p>A &amp; B &lt;12 件&gt; 之後還有更多的內容</p>';
  const out = tiedRich(html);
  assert.equal(out.replace(/<\/?span[^>]*>/g, ''), html);
  assert.match(out, /<span class="b-nw">12 月 28 日<\/span>/);
  assert.match(out, /<span class="b-nw">NT\$1,200<\/span>/);
  assert.match(out, /<span class="b-nw">新的碗。<\/span><\/p>/);
  assert.match(out, /<pre>12 件<\/pre><p>共 <code>3 件<\/code>/);
  assert.match(out, /href="\/x\?a=3 件"/);
  assert.equal(tied('短文', true), '短文');
  assert.equal(ownText('從 2026 年 12 月 28 日起'), '<span>從 <span class="b-nw">2026 年</span> <span class="b-nw">12 月 28 日</span>起</span>');
  assert.equal(ownText('NT$800'), '<span class="b-nw">NT$800</span>', 'a price or a button is never broken');
  assert.equal(ownText('聯絡我們', 'h2'), '聯絡我們');
});

test('nothing wider than a narrow column is held together, and a long row of digits costs no time', () => {
  const long = 'a'.repeat(200);
  assert.equal(tied(`這是一段比較長的文字內容 ${long}`, true), `這是一段比較長的文字內容 ${long}`);
  const at = performance.now();
  for (const s of ['1'.repeat(50_000), '1 '.repeat(25_000), '約'.repeat(50_000), '1,'.repeat(25_000), ' '.repeat(50_000)]) assert.equal(tied(s, true).replace(/<\/?span[^>]*>/g, ''), s);
  assert.ok(performance.now() - at < 2_000);
  const blanks = performance.now();
  for (const s of [`甲${' '.repeat(50_000)}乙`, `甲${' \n'.repeat(25_000)}乙`, `甲${'\t'.repeat(50_000)}\n乙`]) assert.match(ownText(s, 'p').replace(/<[^>]*>/g, ''), /^甲[^]*乙$/);
  assert.ok(performance.now() - blanks < 300, `${performance.now() - blanks} ms`);
  assert.equal(ownText(' 甲 \r\n \n\t乙 ', 'p'), '<span>甲<br>乙</span>');
});
