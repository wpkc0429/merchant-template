// Minimal HTML tokenizer shared by the rich text sanitizer (richtext.js) and the template compiler (template.js).
// Follows the WHATWG tokenizer for tags, attributes, comments and raw text elements; it builds no tree. Every scan moves
// forward only, so the cost is linear in the input. Nobody relies on it to PRESERVE markup safely: both callers write
// their own output from what it reports.

const RAW = new Set(['script', 'style', 'xmp', 'iframe', 'noembed', 'noframes', 'noscript', 'textarea', 'title', 'plaintext']);
const rawEnd = new Map([...RAW].map((n) => [n, new RegExp(`</${n}(?=[\\t\\n\\f\\r />])`, 'gi')]));
const NAME = /[^\t\n\f\r />]+/y;
const ATTR_NAME = /[\t\n\f\r /]*(=?[^\t\n\f\r />=]*)/y;
const EQUALS = /[\t\n\f\r ]*=[\t\n\f\r ]*/y;
const UNQUOTED = /[^\t\n\f\r >]*/y;
const COMMENT_END = /--!?>/g;

function match(re, s, at) { re.lastIndex = at; return re.exec(s); }

// Reads the tag whose "<" is at `start`. Returns null when the input ends inside it (a browser drops such a tag).
function readTag(s, start) {
  const end = s[start + 1] === '/';
  const name = match(NAME, s, start + (end ? 2 : 1));
  const tag = { type: end ? 'end' : 'start', name: name[0].toLowerCase(), attrs: [], start };
  const seen = new Set();
  let i = NAME.lastIndex;
  for (;;) {
    const a = match(ATTR_NAME, s, i);
    i = ATTR_NAME.lastIndex;
    if (!a[1]) {
      if (s[i] !== '>') return null;
      tag.selfClosing = a[0].endsWith('/');
      tag.end = i + 1;
      return tag;
    }
    const attr = { name: a[1].toLowerCase(), value: '', quote: '', start: i - a[1].length };
    if (match(EQUALS, s, i)) {
      i = EQUALS.lastIndex;
      if (s[i] === '"' || s[i] === "'") {
        const close = s.indexOf(s[i], i + 1);
        if (close < 0) return null;
        attr.quote = s[i];
        attr.value = s.slice(i + 1, close);
        i = close + 1;
      } else {
        attr.value = match(UNQUOTED, s, i)[0];
        i = UNQUOTED.lastIndex;
      }
    }
    attr.end = i;
    if (!seen.has(attr.name)) tag.attrs.push(attr); // the first duplicate wins, as in a browser
    seen.add(attr.name);
  }
}

/** Tokens: text and raw (content of a raw text element), start, end, comment. All carry start and end offsets. */
export function tokenize(s) {
  const out = [];
  let i = 0, text = 0;
  const flush = (to) => { if (to > text) out.push({ type: 'text', start: text, end: to }); };
  while (i < s.length) {
    const lt = s.indexOf('<', i);
    if (lt < 0) break;
    const next = s[lt + 1] === '/' ? s[lt + 2] : s[lt + 1];
    if (/[A-Za-z]/.test(next || '')) {
      const tag = readTag(s, lt);
      flush(lt);
      if (!tag) { text = s.length; break; }
      out.push(tag);
      i = text = tag.end;
      if (tag.type === 'start' && RAW.has(tag.name)) {
        const close = match(rawEnd.get(tag.name), s, i);
        i = text = close ? close.index : s.length;
        if (i > tag.end) out.push({ type: 'raw', start: tag.end, end: i });
      }
    } else if (s[lt + 1] === '!' || s[lt + 1] === '?' || (s[lt + 1] === '/' && next !== undefined)) {
      flush(lt);
      let end;
      if (s.startsWith('<!--', lt)) end = /^<!--(>|->)/.test(s.slice(lt, lt + 6)) ? s.indexOf('>', lt) + 1 : (match(COMMENT_END, s, lt + 4) ? COMMENT_END.lastIndex : s.length);
      else end = s.indexOf('>', lt) + 1 || s.length;
      out.push({ type: 'comment', start: lt, end });
      i = text = end;
    } else i = lt + 1; // "<" that starts nothing is text
  }
  flush(s.length);
  return out;
}

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
/** Escapes a plain value for element text and quoted attributes. */
export const escapeHtml = (v) => String(v).replace(/[&<>"']/g, (c) => ESC[c]);

/** Escapes source markup text but keeps its character references: a reference can never open a tag or close a quote. */
export const escapeMarkupText = (v) => v.replace(/&(?!(?:[A-Za-z][A-Za-z0-9]{1,31}|#[0-9]{1,7}|#[xX][0-9A-Fa-f]{1,6});)|[<>"']/g, (c) => ESC[c]);

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", colon: ':', sol: '/', tab: '\t', newline: '\n', nbsp: '\u00a0' };
/** Decodes the references that matter for a URL check. What it does not know stays literal, and callers re-escape the
    result, so a browser reads exactly the string that was checked. */
export function decodeRefs(v) {
  return v.replace(/&(?:#[xX]([0-9A-Fa-f]+)|#([0-9]+)|([A-Za-z]+)(?=;));?/g, (all, hex, dec, name) => {
    if (name) return Object.hasOwn(NAMED, name.toLowerCase()) ? NAMED[name.toLowerCase()] : all;
    const code = hex ? parseInt(hex, 16) : parseInt(dec, 10);
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : '\ufffd';
  });
}
