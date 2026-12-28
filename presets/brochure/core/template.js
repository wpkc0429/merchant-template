// Template language of the design layer (views/*.html). compile() checks and parses one view, render() turns it plus data
// into HTML. Both are pure: no network, no KV, no clock.
//
//   {{text path}}   escaped text          {{link path}}   the whole value of <a href="...">
//   {{rich path}}   sanitized rich text   {{image path}}  the whole value of <img src="...">
//   {{#each path}} ... {{/each}}          the current entry is `item`; {{#each path 3}} stops after 3
//   {{#if path}} ... {{else}} ... {{/if}} "has a value": not missing, "", false or an empty list
//
// Parts of a page that the owner of the site can edit on the platform (content.schema.json). What stands in the view is the
// default: without a value of the owner it is written exactly as it is here.
//
//   <h2 data-edit="page.content.faq.title">...    text only, or a picture: <img data-edit="..."> also takes its alt text
//                                                  from the name with _alt behind it
//   <ul data-edit-list="page.content.faq.items">   every element in it is a pattern for one entry; in there data-edit="item.x"
//   <td data-edit-label="page.content.plans.head_1" data-label="...">   the column's name on a phone: follows the heading that
//                                                  the owner has written in <th data-edit="page.content.plans.head_1">
//   <section data-edit-box>                        goes when the owner has emptied every list in it
//
// The names begin with page.content (the document of the page) or global (one document for all pages).
//
// There is no raw output, no expression and no function call. compile() throws on a slot in a place where it could do
// harm and on markup outside the allowlists below, so a bad view fails in the guard (scripts/check-layers.mjs).
//
// The output is written from the checked tokens, never copied from the source: a tag is its allowlisted name and
// attributes, and every other piece is escaped by itself. So two pieces can never join into a tag, whatever a slot, a block
// or a dropped comment does between them.
import { tokenize, decodeRefs, escapeHtml, escapeMarkupText } from './html.js';
import { sanitize } from './richtext.js';
import { ownText, plain, tiedRich, words } from './text.js';
import { safeHref, safeImage } from './urls.js';

const list = (s) => new Set(s.split(' '));
const VOID = list('br hr img input wbr col');
const SVG = list('svg g path rect circle ellipse line polyline polygon text tspan');
const ELEMENTS = list('a abbr address article aside b blockquote br button caption cite code col colgroup dd del details div dl dt em fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hr i img input ins kbd label legend li main mark nav ol optgroup option p pre q s section select small span strong sub summary sup table tbody td textarea tfoot th thead time tr u ul wbr');
const ATTRS = list('alt autocomplete checked class colspan cx cy d datetime decoding dir disabled fetchpriority fill fill-rule focusable for height hidden href id inputmode label lang loading max maxlength method min minlength multiple name novalidate open pattern placeholder points preserveaspectratio r readonly rel required role rows rowspan rx ry scope selected src start step stroke stroke-linecap stroke-linejoin stroke-width tabindex target text-anchor title transform type value viewbox width x x1 x2 xmlns y y1 y2');
const TEXT_ATTRS = list('alt title datetime placeholder aria-label data-label');
// Rich text brings its own block elements, so it must not sit inside an element that a block element or a link would close.
const NO_RICH = list('a button h1 h2 h3 h4 h5 h6 label p pre span strong em small summary table');
const RESERVED = /(?:^|\s)core-/i;
const BAD_NAMES = new Set(['__proto__', 'prototype', 'constructor']);

const SLOT = /\{\{([^{}\n]*)\}\}/g;
const VALUE_OPS = list('text link image rich');
const PATH = '[A-Za-z_][A-Za-z0-9_-]*(?:\\.[A-Za-z_][A-Za-z0-9_-]*)*';
const VALUE_SLOT = new RegExp(`^(text|link|image|rich) (${PATH})$`);
const BLOCK_SLOT = new RegExp(`^#(?:(if) (${PATH})|(each) (${PATH})(?: ([1-9][0-9]?))?)$`);
const EDIT_PATH = /^(?:page\.content|global)\.[a-z][a-z0-9_]{0,40}\.[a-z][a-z0-9_]{0,40}$/, ITEM_PATH = /^item\.[a-z][a-z0-9_]{0,40}$/;
const IN_EDIT = list('a abbr b br em i small span strong sub sup wbr'); // what an editable text may hold: it goes when the text is the owner's
const CELL = list('td th'); // stays when it is empty, or the others would move into its column
const NO_EDIT = list('br hr input wbr col textarea select option svg form ul ol dl table tbody thead tr');
const ONE_USE = list('id for aria-labelledby aria-describedby aria-controls'); // names one element: not again when a pattern is used twice
const THEIRS = list('aria-label title datetime'); // says the default text in another form
const MARK = /\ue000([0-9]+)\ue001/g; // stands for slot number N while the HTML is tokenized

function parseSlot(src) {
  let m = VALUE_SLOT.exec(src);
  if (m) return { op: m[1], path: m[2].split('.') };
  m = BLOCK_SLOT.exec(src);
  if (m) return { op: m[1] || m[3], path: (m[2] || m[4]).split('.'), max: m[5] ? Number(m[5]) : Infinity };
  if (src === 'else' || src === '/if' || src === '/each') return { op: src };
  return null;
}

/** Compiles one view to { bodyClass, form, fields, edits, menu, nodes }. `form` is the key of its form on the platform, or ''; `fields` what that
    form sends: { name, type, required, options }, with the platform's names for the types (options: null = not known here).
    `edits`: its editable parts, { path, kind: 'text' | 'image' | 'list', text } with the default text (of a picture: its alt text);
    a list has `items` instead, one object of default texts for every pattern.
    `menu`: it has a menu that folds away, a <nav> in a <details>.
    Throws an Error that names the view and the line. */
export function compile(source, name = 'view') {
  const src = String(source).replace(/\r\n?/g, '\n');
  const slots = [];
  let html, offset = 0;
  // Offsets are of the marked text; the line number is the same in both texts because a slot holds no line break.
  const fail = (msg, at = offset) => { throw new Error(`${name}:${(html ?? src).slice(0, at).split('\n').length}: ${msg}`); };
  if (/[\ue000\ue001]/.test(src)) fail('private use characters U+E000 and U+E001 are reserved');
  const marked = src.replace(SLOT, (all, body, at) => {
    const slot = parseSlot(body.trim());
    if (!slot) fail(`unknown slot ${all}`, at);
    if (slot.path?.some((p) => BAD_NAMES.has(p))) fail(`forbidden name in ${all}`, at);
    slots.push(slot);
    return `\ue000${slots.length - 1}\ue001`;
  });
  const stray = marked.search(/\{\{|\}\}|\{\ue000|\ue001\}/);
  if (stray >= 0) fail('unmatched {{ or }}', stray);
  html = marked;

  const root = { nodes: [] };
  const blocks = [];  // open {{#if}} and {{#each}}
  const open = [];    // open elements
  const frames = []; // beside `open`: what each open element is for the owner's text
  const edits = [], labels = [];
  let nodes = root.nodes, used = 0, bodyClass = '', bodyState = 'none', form = '', menu = false;
  const fields = new Map();
  const emit = (text) => { if (text) nodes.push(text); };

  const inside = (kind) => frames.findLast((f) => f.kind === kind);
  /** The text of an editable element is about to go on. Only its middle is replaced by the owner's text. */
  function ownPart({ node }) {
    if (nodes === node.tail) fail('the text of a data-edit must be in one piece, not on both sides of another data-edit');
    nodes = node.middle;
  }
  /** An editable part is complete: its name and default text for the caller, and for its pattern when it is in a list. */
  function part(frame, path, kind, text) {
    const list = inside('list');
    if (frame.item) {
      if (list.pattern.texts.has(path[1])) fail(`"${path.join('.')}" is there twice in one entry`);
      list.pattern.texts.set(path[1], text);
      list.kinds[path[1]] = kind;
      return;
    }
    const name = path.join('.'), old = edits.find((e) => e.path === name);
    if (old && (kind === 'list' || old.kind !== kind || old.text !== text)) fail(`"${name}" is there twice, not with the same text`);
    if (!old) edits.push({ path: name, kind, text });
  }
  /** Before a start tag: where its output goes. Returns what it is for the owner's text. */
  function enter(t) {
    const get = (k) => t.attrs.find((a) => a.name === k)?.value;
    const [edit, list] = [get('data-edit'), get('data-edit-list')], box = get('data-edit-box') !== undefined;
    const around = inside('edit'), inList = inside('list'), top = frames.at(-1);
    const frame = { kind: '', parent: nodes, start: nodes.length };
    if ([edit !== undefined, list !== undefined, box].filter(Boolean).length > 1) fail('only one of data-edit, data-edit-list and data-edit-box');
    if (around && edit === undefined) { if (!IN_EDIT.has(t.name) || list !== undefined || box) fail(`<${t.name}> is not allowed inside data-edit`); ownPart(around); frame.parent = nodes; }
    if (top?.kind === 'list') {
      if (VOID.has(t.name)) fail(`<${t.name}> cannot be an entry of a data-edit-list by itself`);
      top.pattern = { nodes: [], after: [], texts: new Map() };
      top.node.patterns.push(top.pattern);
      frame.entry = top.pattern;
      nodes = top.pattern.nodes;
    }
    const open = (kind, node) => { frame.kind = kind; frame.node = node; nodes.push(node); nodes = node.open; return frame; };
    if (edit !== undefined) {
      if (!(inList ? ITEM_PATH : EDIT_PATH).test(edit)) fail(`data-edit="${edit}" must be ${inList ? 'item.name' : 'page.content.section.name or global.section.name'}`);
      frame.item = Boolean(inList);
      const path = edit.split('.');
      if (t.name === 'img') {
        if (around) fail('no picture inside data-edit');
        return open('img', { op: 'img', path, altPath: [...path.slice(0, -1), `${path.at(-1)}_alt`], open: [] });
      }
      if (NO_EDIT.has(t.name)) fail(`<${t.name}> cannot take data-edit`);
      if (around) {
        if (top !== around) fail('a data-edit inside another one must be directly in it');
        if (around.node.middle.length) nodes = around.node.tail;
        frame.parent = nodes;
      }
      return open('edit', { op: 'edit', path, cell: CELL.has(t.name), tag: t.name, open: [], lead: [], middle: [], tail: [], close: `</${t.name}>`, text: '' });
    }
    if (list !== undefined) {
      if (inList) fail('no data-edit-list inside another one');
      if (!EDIT_PATH.test(list)) fail(`data-edit-list="${list}" must be page.content.section.name or global.section.name`);
      const node = { op: 'list', path: list.split('.'), open: [], gap: [], patterns: [], close: `</${t.name}>` };
      for (const f of frames) if (f.kind === 'box') f.node.lists.push(node);
      frame.kinds = {};
      return open('list', node);
    }
    if (box) {
      if (inList || VOID.has(t.name)) fail('data-edit-box goes around a list');
      const node = { op: 'box', open: [], lists: [] };
      return open('box', node);
    }
    return frame;
  }
  /** After the end tag, or after a start tag that has none. */
  function leave(frame, name) {
    const { node, kind } = frame;
    if (kind === 'edit') { node.text = plain(node.text); part(frame, node.path, 'text', node.text); } else if (kind === 'img') {
      const alt = node.open.find((n) => n.op === 'alt');
      if (!alt || !node.open.some((n) => n.op === 'src')) fail('a picture with data-edit needs src="/assets/..." and alt');
      node.alt = alt.nodes.every((n) => typeof n === 'string') ? plain(alt.nodes.join('')) : '';
      part(frame, node.path, 'image', node.alt);
    } else if (kind === 'list') {
      if (!node.patterns.length) fail('a data-edit-list needs at least one entry');
      const names = Object.keys(frame.kinds);
      if (!names.length) fail('the entries of a data-edit-list have nothing to edit');
      node.names = names;
      for (const p of node.patterns) p.main = names.find((k) => frame.kinds[k] === 'text' && p.texts.get(k));
      if (edits.some((e) => e.path === node.path.join('.'))) fail(`"${node.path.join('.')}" is there twice`);
      edits.push({ path: node.path.join('.'), kind: 'list', kinds: frame.kinds, items: node.patterns.map((p) => Object.fromEntries(p.texts)) });
    } else if (kind === 'box') {
      if (!node.lists.length) fail('a data-edit-box needs a data-edit-list in it');
      emit(`</${name}>`);
    } else {
      emit(`</${name}>`);
      // In a list, an element that holds nothing but editable parts goes with them.
      const body = inside('list') && !frame.entry && !CELL.has(name) && !inside('edit') && nodes === frame.parent ? nodes.slice(frame.body, -1) : [];
      if (body.some((n) => typeof n !== 'string') && body.every((n) => (typeof n === 'string' ? !n.trim() : ['edit', 'img', 'wrap'].includes(n.op)))) {
        nodes.splice(frame.start, nodes.length, { op: 'wrap', nodes: nodes.slice(frame.start, frame.body), body, close: `</${name}>` });
      }
    }
    nodes = frame.entry ? frame.entry.after : frame.parent;
  }

  function value(slot) {
    if (slot.op === 'rich' && open.some((e) => NO_RICH.has(e))) fail(`{{rich}} may not be inside <${open.find((e) => NO_RICH.has(e))}>`);
    if (slot.op === 'link' || slot.op === 'image') fail(`{{${slot.op}}} belongs in ${slot.op === 'link' ? '<a href="...">' : '<img src="...">'} only`);
    if (open.some((e) => SVG.has(e))) fail('no slot inside <svg>');
    if (inside('edit')) fail('no slot inside data-edit');
    if (inside('list')) fail('no slot inside data-edit-list');
    nodes.push(slot);
  }
  function block(slot) {
    if (inside('edit') || inside('list')) fail('no block inside data-edit or data-edit-list');
    const top = blocks.at(-1);
    if (slot.op === 'if' || slot.op === 'each') {
      const node = { ...slot, nodes: [], otherwise: [] };
      nodes.push(node);
      blocks.push({ node, parent: nodes, elements: open.join(' ') });
      nodes = node.nodes;
      return;
    }
    if (!top || (slot.op === 'else' ? top.node.op !== 'if' || nodes === top.node.otherwise : slot.op !== `/${top.node.op}`)) fail(`{{${slot.op}}} has no matching start`);
    // Every branch must leave the same elements open; otherwise the place checks above would not hold at run time.
    if (open.join(' ') !== top.elements) fail(`elements opened inside {{#${top.node.op}}} must be closed inside it`);
    if (slot.op === 'else') nodes = top.node.otherwise;
    else { nodes = top.parent; blocks.pop(); }
  }
  function text(from, to) {
    const lone = html.slice(from, to).indexOf('<');
    if (lone >= 0) fail('a "<" that starts no tag must be written as &lt;', from + lone);
    const blank = !html.slice(from, to).trim(), edit = inside('edit');
    if (!blank && frames.at(-1)?.kind === 'list') fail('a data-edit-list holds elements only');
    if (edit && !blank) ownPart(edit);
    if (edit && nodes === edit.node.middle) edit.node.text += html.slice(from, to);
    let at = from;
    for (const m of html.slice(from, to).matchAll(MARK)) {
      offset = from + m.index;
      emit(escapeMarkupText(html.slice(at, offset)));
      const slot = slots[m[1]];
      used++;
      if (VALUE_OPS.has(slot.op)) value(slot); else block(slot);
      at = offset + m[0].length;
    }
    emit(escapeMarkupText(html.slice(at, to)));
  }
  function attribute(tag, a, mine) {
    offset = a.start;
    const isData = /^(?:data|aria)-[a-z][a-z0-9-]*$/.test(a.name);
    if (!ATTRS.has(a.name) && !isData) fail(`attribute ${a.name.replace(MARK, '{{...}}')} is not allowed`);
    if (a.name === 'aria-current') fail('aria-current is set by the core');
    if (/^data-edit(?:-list|-box|-label)?$/.test(a.name)) return; // read by enter(), never published
    if (['class', 'id'].includes(a.name) && RESERVED.test(decodeRefs(a.value))) fail(`${a.name} "${a.value}": names that start with core- belong to the core`);
    const marks = [...a.value.matchAll(MARK)];
    if (!marks.length) {
      const v = decodeRefs(a.value);
      if (a.name === 'href' && !safeHref(v)) fail(`unsafe href "${a.value}"`);
      if (a.name === 'src' && !safeImage(v)) fail(`src must be a file under /assets/, not "${a.value}"`);
      if (mine.kind === 'img' && a.name === 'src') { nodes.push({ op: 'src', value: a.value }); return; }
      if (mine.kind === 'img' && a.name === 'alt') { nodes.push({ op: 'alt', nodes: [escapeMarkupText(a.value)] }); return; }
      const out = a.value || a.quote ? ` ${a.name}="${escapeMarkupText(a.value)}"` : ` ${a.name}`;
      if (a.name === 'data-label' && tag.attrs.some((b) => b.name === 'data-edit-label')) { const n = { op: 'label', path: tag.attrs.find((b) => b.name === 'data-edit-label').value.split('.'), text: out, at: offset }; labels.push(n); nodes.push(n); return; }
      if (mine.kind === 'edit' && a.name === 'class') nodes.push({ op: 'class', value: escapeMarkupText(a.value) });
      else if (mine.kind === 'edit' && THEIRS.has(a.name)) nodes.push({ op: 'theirs', text: out });
      else if (inside('list') && ONE_USE.has(a.name)) nodes.push({ op: 'once', text: out });
      else emit(out);
      return;
    }
    if (a.quote !== '"') fail(`a slot in ${a.name} needs double quotes around the value`);
    const whole = marks.length === 1 && marks[0][0] === a.value;
    const want = a.name === 'href' && tag.name === 'a' ? 'link' : a.name === 'src' && tag.name === 'img' ? 'image' : TEXT_ATTRS.has(a.name) ? 'text' : null;
    if (!want) fail(`no slot is allowed in ${a.name} of <${tag.name}>`);
    for (const m of marks) if (slots[m[1]].op !== want) fail(`${a.name} takes {{${want}}} only`);
    if (want !== 'text' && !whole) fail(`{{${want}}} must be the whole value of ${a.name}`);
    used += marks.length;
    // render() writes the whole attribute, so an unsafe or missing link or image leaves no attribute behind.
    if (want !== 'text') { if (mine.kind === 'img' || inside('list')) fail(`no slot in ${a.name} of a part that the owner can edit`); nodes.push(slots[marks[0][1]]); return; }
    if (inside('list') || inside('edit') === mine) fail(`no slot in ${a.name} of a part that the owner can edit`);
    let at = 0;
    const back = nodes, alt = mine.kind === 'img' && a.name === 'alt' ? { op: 'alt', nodes: [] } : null;
    if (alt) { nodes.push(alt); nodes = alt.nodes; }
    if (!alt) emit(` ${a.name}="`);
    for (const m of marks) {
      emit(escapeMarkupText(a.value.slice(at, m.index)));
      nodes.push(slots[m[1]]);
      at = m.index + m[0].length;
    }
    emit(`${escapeMarkupText(a.value.slice(at))}${alt ? '' : '"'}`);
    nodes = back;
  }

  // What public/_core/form.js would send for a control. Anything it cannot send as the platform wants it is refused here.
  function field(t) {
    const attr = (k) => t.attrs.find((a) => a.name === k)?.value, has = (k) => t.attrs.some((a) => a.name === k);
    const kind = t.name === 'input' ? (attr('type') ?? 'text').toLowerCase() : t.name, name = attr('name') ?? '';
    if (['submit', 'button', 'reset'].includes(kind)) { if (name) fail('a button is no field: it needs no name'); return; }
    const boxes = kind === 'checkbox' && name !== 'consent' && open.includes('fieldset');
    const type = boxes ? 'multiselect' : { text: 'text', email: 'email', tel: 'phone', date: 'date', textarea: 'textarea', select: 'select', radio: 'select', checkbox: 'consent' }[kind];
    if (!type || (kind === 'select' && has('multiple'))) fail(`the platform has no field for <${t.name}${kind === t.name ? ' multiple' : ` type="${kind}"`}>`);
    if (!/^[a-z][a-z0-9_]{0,31}$/.test(name)) fail(`a field needs a name of a-z, 0-9 and _, not "${name}"`);
    if (type === 'consent' && name !== 'consent') fail(`a checkbox by itself must be called consent, not "${name}"; boxes of one question belong in a <fieldset>`);
    const old = fields.get(name), several = kind === 'radio' || boxes;
    if (old && (old.kind !== kind || !several)) fail(`two fields are called "${name}"`);
    if (several && !attr('value')) fail(`a choice of "${name}" needs a value, the text of its option on the platform`);
    const f = old ?? { name, kind, type, required: false, options: [], line: offset };
    f.required ||= has('required');
    if (several) f.options.push(decodeRefs(attr('value')));
    fields.set(name, f);
  }
  let option = null; // the <option> that is open: { select, value, text }

  const tokens = tokenize(html);
  if (html && tokens.at(-1)?.end !== html.length) fail('a tag is cut off', tokens.at(-1)?.end ?? 0);
  for (const t of tokens) {
    offset = t.start;
    if (t.type === 'text') { if (option) option.text += html.slice(t.start, t.end); text(t.start, t.end); continue; }
    if (t.type === 'comment') continue; // comments are not published; a slot in one is caught by the count below
    if (t.type === 'raw') { emit(escapeMarkupText(html.slice(t.start, t.end))); continue; }
    if (t.name === 'body') { // optional wrapper that carries the page's body class
      if (t.type === 'start') {
        if (bodyState !== 'none' || root.nodes.some((n) => typeof n !== 'string' || n.trim()) || t.attrs.some((a) => a.name !== 'class')) fail('<body> may only wrap the whole view and carry a class');
        bodyClass = t.attrs[0]?.value ?? '';
        if (!/^[A-Za-z0-9_ -]*$/.test(bodyClass)) fail('unexpected character in the body class');
        if (RESERVED.test(bodyClass)) fail('names that start with core- belong to the core');
      } else if (bodyState !== 'open' || open.length) fail('unexpected </body>');
      bodyState = t.type === 'start' ? 'open' : 'closed';
      continue;
    }
    const isSvg = SVG.has(t.name) && (t.name === 'svg' || open.includes('svg'));
    if (!isSvg && !ELEMENTS.has(t.name)) fail(`element <${t.name.replace(MARK, '{{...}}')}> is not allowed`);
    if (t.type === 'end') {
      if (open.pop() !== t.name) fail(`</${t.name}> does not close the last open element`);
      if (t.name === 'option' && option) {
        const v = option.value ?? decodeRefs(option.text).replace(/[\t\n\f ]+/g, ' ').replace(/^ | $/g, ''); // as option.value in a browser
        if (/\ue000/.test(v)) option.select.options = null; else if (v) option.select.options?.push(v);
        option = null;
      }
      if (t.name === 'form') nodes.push({ op: 'form' }); // what the core adds to a form comes last in it
      leave(frames.pop(), t.name);
      continue;
    }
    if (t.name === 'nav' && open.includes('details')) menu = true;
    if (t.name === 'form') {
      if (t.attrs.find((a) => a.name === 'method')?.value.toLowerCase() !== 'post') fail('a form needs method="post", so that its fields can never end up in a URL');
      const key = t.attrs.find((a) => a.name === 'data-form')?.value ?? '';
      if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(key)) fail('a form needs data-form="...", the key of the form on the platform');
      if (form || blocks.some((b) => b.node.op === 'each')) fail('a view has at most one form, outside {{#each}}');
      form = key;
      if (inside('list')) fail('no form inside data-edit-list');
    }
    if (open.includes('form')) {
      if (['input', 'select', 'textarea'].includes(t.name)) field(t);
      if (t.name === 'option' && open.includes('select')) {
        const v = t.attrs.find((a) => a.name === 'value');
        option = { select: [...fields.values()].at(-1), value: v && decodeRefs(v.value), text: '' };
      }
    }
    const mine = enter(t);
    emit(`<${t.name}`);
    // A link that opens another window gets the same rel as in rich text; the view may add words such as nofollow.
    const newWindow = t.name === 'a' && t.attrs.some((a) => a.name === 'target');
    let rel = 'noopener noreferrer';
    for (const a of t.attrs) {
      if (newWindow && a.name === 'rel' && !a.value.match(MARK)) {
        for (const w of decodeRefs(a.value).toLowerCase().split(/\s+/)) if (w && !/^(?:opener|noopener|noreferrer)$/.test(w)) rel += ` ${w}`;
      } else attribute(t, a, mine);
    }
    if (newWindow) emit(` rel="${escapeHtml(rel)}"`);
    const href = t.name === 'a' && open.includes('nav') && t.attrs.find((a) => a.name === 'href' && /^\/[a-z0-9/-]*$/.test(a.value));
    if (href) nodes.push({ op: 'current', href: href.value });
    if (mine.kind === 'edit' && !nodes.some((n) => n.op === 'class')) nodes.push({ op: 'class', value: null });
    emit(isSvg && t.selfClosing ? '/>' : '>');
    if (VOID.has(t.name) || (isSvg && t.selfClosing)) { if (mine.kind) leave(mine); else nodes = mine.entry ? mine.entry.after : mine.parent; continue; }
    open.push(t.name);
    frames.push(mine);
    mine.body = nodes.length;
    if (mine.kind === 'edit') nodes = mine.node.lead; else if (mine.kind === 'list') nodes = mine.node.gap;
  }
  offset = html.length;
  if (blocks.length) fail(`{{#${blocks.at(-1).node.op}}} is not closed`);
  if (open.length) fail(`<${open.at(-1)}> is not closed`);
  if (bodyState === 'open') fail('<body> is not closed');
  if (used !== slots.length) fail('a slot sits where no slot is allowed (tag, attribute name, comment, script, style or textarea)');
  for (const l of labels) {
    const heading = edits.find((e) => e.path === l.path.join('.') && e.kind === 'text');
    if (!heading) fail(`data-edit-label="${l.path.join('.')}" names no heading with that data-edit`, l.at);
    l.heading = heading.text;
  }
  for (const f of fields.values()) if (f.type === 'multiselect' && f.options.length < 2) fail(`"${f.name}" is a single box in a <fieldset> and would be sent as a list; a yes is called consent`, f.line);
  return { bodyClass, form, fields: [...fields.values()].map(({ name: n, type, required, options }) => ({ name: n, type, required, options })), edits, menu, nodes: root.nodes };
}

function lookup(scope, path) {
  let v = scope;
  for (const p of path) {
    if (v === null || typeof v !== 'object' || Array.isArray(v) || !Object.hasOwn(v, p)) return undefined;
    v = v[p];
  }
  return v;
}
const MAX_ENTRIES = 200; // the platform's own limit for a list
const filled = (v) => (Array.isArray(v) ? v.length > 0 : v !== undefined && v !== null && v !== '' && v !== false);

/** Renders a compiled view. `path` is the page's own path (for aria-current), `form` trusted core markup for the end of a form. */
export function render(view, data, { path = '/', imageOrigin = '', form = '' } = {}) {
  let out = [];
  /** What `fn` writes, as one string. */
  const apart = (fn) => { const before = out; out = []; fn(); const s = out.join(''); out = before; return s; };
  const text = (scope, p) => { const v = lookup(scope, p); return typeof v === 'string' ? v : ''; };
  // `how` says what is written: entry: an entry of the owner's list, so an empty part is left out and never the default;
  // again: its pattern was used before; own: the owner's value stands in this element.
  const run = (nodes, scope, how = {}) => {
    for (const n of nodes) {
      if (typeof n === 'string') { out.push(n); continue; }
      switch (n.op) {
        case 'class': if (how.own || n.value !== null) out.push(` class="${[n.value, how.own && 'b-own'].filter(Boolean).join(' ')}"`); continue;
        case 'theirs': if (!how.own) out.push(n.text); continue;
        case 'label': { const v = words(text(scope, n.path)); out.push(v && v !== n.heading ? ` data-label="${escapeHtml(v)}"` : n.text); continue; }
        case 'once': if (!how.again) out.push(n.text); continue;
        case 'edit': {
          const v = text(scope, n.path), now = words(v), given = Boolean(now) && now !== n.text;
          if (how.entry && !now && !n.cell) continue;
          run(n.open, scope, { ...how, own: given });
          run(n.lead, scope, how);
          if (given) out.push(ownText(v, n.tag)); else if (!how.entry || now) run(n.middle, scope, how);
          run(n.tail, scope, how);
          out.push(n.close);
          continue;
        }
        case 'img': {
          const wanted = lookup(scope, n.path), src = safeImage(text(scope, n.path), imageOrigin);
          // A picture that cannot be shown leaves the theme's, and what the owner wrote about theirs does not describe that one.
          const unusable = !src && (typeof wanted === 'string' ? Boolean(wanted.trim()) : filled(wanted));
          const alt = unusable ? '' : text(scope, n.altPath).trim();
          if (how.again && !src) continue;
          // The default alt text describes the theme's picture, so it never goes with another one.
          for (const a of n.open) {
            if (a.op === 'src') out.push(` src="${src ? escapeHtml(src) : escapeMarkupText(a.value)}"`);
            else if (a.op !== 'alt') run([a], scope, how);
            else if (src ? words(alt) !== n.alt : words(alt) && words(alt) !== n.alt) out.push(` alt="${escapeHtml(alt)}"`);
            else { out.push(' alt="'); if (!src) run(a.nodes, scope, how); out.push('"'); }
          }
          continue;
        }
        case 'wrap': {
          const body = apart(() => run(n.body, scope, how));
          if (!how.entry || body.trim()) { run(n.nodes, scope, how); out.push(body, n.close); }
          continue;
        }
        case 'list': entries(n, scope); continue;
        case 'box': if (!n.lists.every((l) => emptied(l, scope))) run(n.open, scope, how); continue;
      }
      if (n.op === 'form') { out.push(form); continue; }
      if (n.op === 'current') {
        if (n.href === path) out.push(' aria-current="page"');
        else if (n.href !== '/' && path.startsWith(`${n.href}/`)) out.push(' aria-current="true"');
        continue;
      }
      const v = lookup(scope, n.path);
      if (n.op === 'text') { if (typeof v === 'string' || Number.isFinite(v)) out.push(escapeHtml(v)); }
      else if (n.op === 'rich') out.push(tiedRich(sanitize(v, imageOrigin)));
      else if (n.op === 'link') { if (safeHref(v)) out.push(` href="${escapeHtml(v)}"`); }
      else if (n.op === 'image') { if (safeImage(v, imageOrigin)) out.push(` src="${escapeHtml(v)}"`); }
      else if (n.op === 'if') run(filled(v) ? n.nodes : n.otherwise, scope, how);
      else if (Array.isArray(v)) for (const item of v.slice(0, n.max)) run(n.nodes, { ...scope, item }, how);
    }
  };

  /** The entries of the owner for a list that say something, or null when the owner has no list of their own: also when nothing
      in it can be used. Only a list that was emptied is one with nothing in it. */
  const given = (n, scope) => {
    const v = lookup(scope, n.path);
    if (!Array.isArray(v)) return null;
    const says = v.filter((e) => n.names.some((k) => words(text({ e }, ['e', k])))).slice(0, MAX_ENTRIES);
    return says.length || !v.length ? says : null;
  };
  const emptied = (n, scope) => given(n, scope)?.length === 0;
  function entries(n, scope) {
    const list = given(n, scope), { patterns } = n;
    if (!list) { run([...n.open, ...n.gap], scope); for (const p of patterns) { run(p.nodes, scope); run(p.after, scope); } out.push(n.close); return; }
    if (!list.length) return;
    // Every entry gets a pattern: the one whose first text it still has, else the one at its own place, else any free one,
    // else one is used again. An entry with a text that its pattern has no place for takes one that has it.
    const free = new Set(patterns), chosen = new Map();
    const fits = (p, e) => n.names.every((k) => p.texts.has(k) || !words(text({ e }, ['e', k])));
    const take = (e, p) => { chosen.set(e, { p, again: !free.delete(p) }); };
    list.forEach((e, i) => {
      const same = [...free].find((p) => p.main && words(text({ e }, ['e', p.main])) === p.texts.get(p.main) && fits(p, e));
      if (same) take(e, same); else chosen.set(e, i);
    });
    list.forEach((e, i) => {
      if (typeof chosen.get(e) !== 'number') return;
      const at = patterns[i % patterns.length];
      take(e, (free.has(at) && fits(at, e) && at) || [...free].find((p) => fits(p, e)) || (fits(at, e) && at) || patterns.find((p) => fits(p, e)) || at);
    });
    run([...n.open, ...n.gap], scope);
    list.forEach((e, i) => {
      const { p, again } = chosen.get(e);
      run(p.nodes, { ...scope, item: e }, { entry: true, again });
      run(i === list.length - 1 ? patterns.at(-1).after : p === patterns.at(-1) ? patterns[0].after : p.after, scope);
    });
    out.push(n.close);
  }
  run(view.nodes, data);
  return out.join('');
}
