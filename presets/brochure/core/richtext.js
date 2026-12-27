// Rich text allowlist, second pass (the API sanitizes on write; this one runs before the text reaches a page).
// The rules are content-allowlist.json, byte for byte the platform's and the storefront template's file.
// The output is written from scratch: allowlisted tags with checked attributes, everything else escaped or dropped.
import allow from './content-allowlist.json' with { type: 'json' };
import { tokenize, decodeRefs, escapeHtml, escapeMarkupText } from './html.js';
import { safeHref, safeImage } from './urls.js';

const MAX_INPUT = 100_000; // UTF-16 units; the platform caps rich text at 50,000 characters
const MAX_DEPTH = 100;
const VOID = new Set(['br', 'hr', 'img']);
const DROP = new Set(allow.drop_with_content);
const PATTERNS = new Map(Object.entries(allow.attribute_patterns).map(([k, v]) => [k, new RegExp(v)]));
// A stray <li> or table part would close the page's own <li> or <td> around the text, so it needs its list or table first.
const NEEDS = { li: ['ul', 'ol'] };
for (const t of ['caption', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td']) NEEDS[t] = ['table'];

function attribute(tag, name, raw, imageOrigin) {
  const value = decodeRefs(raw);
  const pattern = PATTERNS.get(`${tag}.${name}`);
  if (pattern && !pattern.test(value)) return '';
  if (name === 'href') return safeHref(value) && ` href="${escapeHtml(value)}"`;
  if (name === 'src') return safeImage(value, imageOrigin) && ` src="${escapeHtml(value)}"`;
  return ` ${name}="${escapeMarkupText(raw)}"`;
}

/** Sanitized HTML of `input`, always balanced. Anything that is not a string gives ''. */
export function sanitize(input, imageOrigin) {
  if (typeof input !== 'string' || !input) return '';
  const html = input.slice(0, MAX_INPUT);
  const out = [], open = [];
  let drop = '', depth = 0;
  for (const t of tokenize(html)) {
    if (drop) {
      if (t.name === drop && !t.selfClosing) depth += t.type === 'start' ? 1 : -1;
      if (depth === 0) drop = '';
      continue;
    }
    if (t.type === 'text' || t.type === 'raw') out.push(escapeMarkupText(html.slice(t.start, t.end)));
    else if (t.type === 'start') {
      if (DROP.has(t.name)) {
        if (t.name !== 'embed' && !(t.selfClosing && (t.name === 'svg' || t.name === 'math'))) { drop = t.name; depth = 1; }
        continue;
      }
      if (!Object.hasOwn(allow.elements, t.name) || open.length >= MAX_DEPTH) continue;
      if (Object.hasOwn(NEEDS, t.name) && !NEEDS[t.name].some((p) => open.includes(p))) continue;
      const attrs = {};
      for (const a of t.attrs) if (allow.elements[t.name].includes(a.name)) attrs[a.name] = attribute(t.name, a.name, a.value, imageOrigin);
      if (t.name === 'img' && !attrs.src) continue;
      out.push(`<${t.name}${Object.values(attrs).join('')}${attrs.target ? ' rel="noopener noreferrer"' : ''}>`);
      if (!VOID.has(t.name)) open.push(t.name);
    } else if (t.type === 'end' && open.includes(t.name)) {
      let name;
      do { name = open.pop(); out.push(`</${name}>`); } while (name !== t.name);
    }
  }
  while (open.length) out.push(`</${open.pop()}>`);
  return out.join('');
}
