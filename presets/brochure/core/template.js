// Template language of the design layer (views/*.html). compile() checks and parses one view, render() turns it plus data
// into HTML. Both are pure: no network, no KV, no clock.
//
//   {{text path}}   escaped text          {{link path}}   the whole value of <a href="...">
//   {{rich path}}   sanitized rich text   {{image path}}  the whole value of <img src="...">
//   {{#each path}} ... {{/each}}          the current entry is `item`; {{#each path 3}} stops after 3
//   {{#if path}} ... {{else}} ... {{/if}} "has a value": not missing, "", false or an empty list
//
// There is no raw output, no expression and no function call. compile() throws on a slot in a place where it could do
// harm and on markup outside the allowlists below, so a bad view fails in the guard (scripts/check-layers.mjs).
//
// The output is written from the checked tokens, never copied from the source: a tag is its allowlisted name and
// attributes, and every other piece is escaped by itself. So two pieces can never join into a tag, whatever a slot, a block
// or a dropped comment does between them.
import { tokenize, decodeRefs, escapeHtml, escapeMarkupText } from './html.js';
import { sanitize } from './richtext.js';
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
const MARK = /\ue000([0-9]+)\ue001/g; // stands for slot number N while the HTML is tokenized

function parseSlot(src) {
  let m = VALUE_SLOT.exec(src);
  if (m) return { op: m[1], path: m[2].split('.') };
  m = BLOCK_SLOT.exec(src);
  if (m) return { op: m[1] || m[3], path: (m[2] || m[4]).split('.'), max: m[5] ? Number(m[5]) : Infinity };
  if (src === 'else' || src === '/if' || src === '/each') return { op: src };
  return null;
}

/** Compiles one view to { bodyClass, form, fields, nodes }. `form` is the key of its form on the platform, or ''; `fields` what that
    form sends: { name, type, required, options }, with the platform's names for the types (options: null = not known here).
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
  let nodes = root.nodes, used = 0, bodyClass = '', bodyState = 'none', form = '';
  const fields = new Map();
  const emit = (text) => { if (text) nodes.push(text); };

  function value(slot) {
    if (slot.op === 'rich' && open.some((e) => NO_RICH.has(e))) fail(`{{rich}} may not be inside <${open.find((e) => NO_RICH.has(e))}>`);
    if (slot.op === 'link' || slot.op === 'image') fail(`{{${slot.op}}} belongs in ${slot.op === 'link' ? '<a href="...">' : '<img src="...">'} only`);
    if (open.some((e) => SVG.has(e))) fail('no slot inside <svg>');
    nodes.push(slot);
  }
  function block(slot) {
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
  function attribute(tag, a) {
    offset = a.start;
    const isData = /^(?:data|aria)-[a-z][a-z0-9-]*$/.test(a.name);
    if (!ATTRS.has(a.name) && !isData) fail(`attribute ${a.name.replace(MARK, '{{...}}')} is not allowed`);
    if (a.name === 'aria-current') fail('aria-current is set by the core');
    if (['class', 'id'].includes(a.name) && RESERVED.test(decodeRefs(a.value))) fail(`${a.name} "${a.value}": names that start with core- belong to the core`);
    const marks = [...a.value.matchAll(MARK)];
    if (!marks.length) {
      const v = decodeRefs(a.value);
      if (a.name === 'href' && !safeHref(v)) fail(`unsafe href "${a.value}"`);
      if (a.name === 'src' && !safeImage(v)) fail(`src must be a file under /assets/, not "${a.value}"`);
      emit(a.value || a.quote ? ` ${a.name}="${escapeMarkupText(a.value)}"` : ` ${a.name}`);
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
    if (want !== 'text') { nodes.push(slots[marks[0][1]]); return; }
    let at = 0;
    emit(` ${a.name}="`);
    for (const m of marks) {
      emit(escapeMarkupText(a.value.slice(at, m.index)));
      nodes.push(slots[m[1]]);
      at = m.index + m[0].length;
    }
    emit(`${escapeMarkupText(a.value.slice(at))}"`);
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
      emit(`</${t.name}>`);
      continue;
    }
    if (t.name === 'form') {
      if (t.attrs.find((a) => a.name === 'method')?.value.toLowerCase() !== 'post') fail('a form needs method="post", so that its fields can never end up in a URL');
      const key = t.attrs.find((a) => a.name === 'data-form')?.value ?? '';
      if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(key)) fail('a form needs data-form="...", the key of the form on the platform');
      if (form || blocks.some((b) => b.node.op === 'each')) fail('a view has at most one form, outside {{#each}}');
      form = key;
    }
    if (open.includes('form')) {
      if (['input', 'select', 'textarea'].includes(t.name)) field(t);
      if (t.name === 'option' && open.includes('select')) {
        const v = t.attrs.find((a) => a.name === 'value');
        option = { select: [...fields.values()].at(-1), value: v && decodeRefs(v.value), text: '' };
      }
    }
    emit(`<${t.name}`);
    // A link that opens another window gets the same rel as in rich text; the view may add words such as nofollow.
    const newWindow = t.name === 'a' && t.attrs.some((a) => a.name === 'target');
    let rel = 'noopener noreferrer';
    for (const a of t.attrs) {
      if (newWindow && a.name === 'rel' && !a.value.match(MARK)) {
        for (const w of decodeRefs(a.value).toLowerCase().split(/\s+/)) if (w && !/^(?:opener|noopener|noreferrer)$/.test(w)) rel += ` ${w}`;
      } else attribute(t, a);
    }
    if (newWindow) emit(` rel="${escapeHtml(rel)}"`);
    const href = t.name === 'a' && open.includes('nav') && t.attrs.find((a) => a.name === 'href' && /^\/[a-z0-9/-]*$/.test(a.value));
    if (href) nodes.push({ op: 'current', href: href.value });
    emit(isSvg && t.selfClosing ? '/>' : '>');
    if (!VOID.has(t.name) && !(isSvg && t.selfClosing)) open.push(t.name);
  }
  offset = html.length;
  if (blocks.length) fail(`{{#${blocks.at(-1).node.op}}} is not closed`);
  if (open.length) fail(`<${open.at(-1)}> is not closed`);
  if (bodyState === 'open') fail('<body> is not closed');
  if (used !== slots.length) fail('a slot sits where no slot is allowed (tag, attribute name, comment, script, style or textarea)');
  for (const f of fields.values()) if (f.type === 'multiselect' && f.options.length < 2) fail(`"${f.name}" is a single box in a <fieldset> and would be sent as a list; a yes is called consent`, f.line);
  return { bodyClass, form, fields: [...fields.values()].map(({ name: n, type, required, options }) => ({ name: n, type, required, options })), nodes: root.nodes };
}

function lookup(scope, path) {
  let v = scope;
  for (const p of path) {
    if (v === null || typeof v !== 'object' || Array.isArray(v) || !Object.hasOwn(v, p)) return undefined;
    v = v[p];
  }
  return v;
}
const filled = (v) => (Array.isArray(v) ? v.length > 0 : v !== undefined && v !== null && v !== '' && v !== false);

/** Renders a compiled view. `path` is the page's own path (for aria-current), `form` trusted core markup for the end of a form. */
export function render(view, data, { path = '/', imageOrigin = '', form = '' } = {}) {
  const out = [];
  const run = (nodes, scope) => {
    for (const n of nodes) {
      if (typeof n === 'string') { out.push(n); continue; }
      if (n.op === 'form') { out.push(form); continue; }
      if (n.op === 'current') {
        if (n.href === path) out.push(' aria-current="page"');
        else if (n.href !== '/' && path.startsWith(`${n.href}/`)) out.push(' aria-current="true"');
        continue;
      }
      const v = lookup(scope, n.path);
      if (n.op === 'text') { if (typeof v === 'string' || Number.isFinite(v)) out.push(escapeHtml(v)); }
      else if (n.op === 'rich') out.push(sanitize(v, imageOrigin));
      else if (n.op === 'link') { if (safeHref(v)) out.push(` href="${escapeHtml(v)}"`); }
      else if (n.op === 'image') { if (safeImage(v, imageOrigin)) out.push(` src="${escapeHtml(v)}"`); }
      else if (n.op === 'if') run(filled(v) ? n.nodes : n.otherwise, scope);
      else if (Array.isArray(v)) for (const item of v.slice(0, n.max)) run(n.nodes, { ...scope, item });
    }
  };
  run(view.nodes, data);
  return out.join('');
}
