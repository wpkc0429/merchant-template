// Text as a visitor reads it. Pure. No character is ever added, changed or removed here: words that belong together are only
// put into <span class="b-nw"> (the theme's "stay on one line"), so copying, searching and reading aloud give the same text.
import { decodeRefs, escapeHtml } from './html.js';

/** A text for "is it still the same one?": layout characters gone (no-break space and hyphen as the ordinary ones, no word
    joiner), spaces as one. */
export const words = (v) => v.replace(/[\u2060\u200b\ufeff]/g, '').replace(/\u2011/g, '-').replace(/\s+/g, ' ').trim();
/** The same of a piece of markup text. */
export const plain = (markup) => words(decodeRefs(markup));

// A space between a number and its unit may be written in any of these ways.
const GAP = '(?:[ \\t\\u00a0\\u2060]|&nbsp;|&#160;|&#8288;){0,4}';
const UNIT = '(?:個工作天|個月|週年|小時|分鐘|公尺|公分|公里|公斤|公克|毫升|平方公尺|[坪年月日週天位件頁人名場次號樓層戶家項堂期折萬億千百元款道組篇張瓶碼歲班窯度]|%|°C|(?:km|cm|mm|kg|ml|GB|MB|TB)(?![A-Za-z]))';
// Bounded on both sides, so that a long row of digits costs no time and is never taken from its middle.
const NUMBERS = new RegExp(`(?<![\\d,.])(?:${[
  '(?:\\d{4}_年_)?\\d{1,2}_月_\\d{1,2}_日', '\\d{4}_年_\\d{1,2}_月', '(?:NT|US)\\$_\\d[\\d,.]{0,15}', `(?:(?:大?約|共|第)_)?\\d[\\d,.:]{0,15}_${UNIT}`,
].join('|').replaceAll('_', GAP)})`, 'g');
const LETTER = /[\p{L}\p{N}]/u, WORD = /[A-Za-z0-9]/;
// How wide the part that stays together may be, in Latin letters (a Chinese one is two): more could stand out of a narrow column.
// In headings and cells of the owner a date has room without its year only.
const LONGEST = 20, LONGEST_OWN = 12, wide = (s) => [...s.replace(/&[^;]*;/g, ' ')].reduce((n, c) => n + (c > '\u2e7f' ? 2 : 1), 0);

/** Escaped text (character references stay whole) with its numbers and units, and with `end` its last three characters,
    each in a span. `more`: other text stands before it in the same paragraph. `longest`: see LONGEST. */
export function tied(text, end = false, more = false, longest = LONGEST) {
  const spans = [...text.matchAll(NUMBERS)].flatMap((m) => {
    const to = m.index + m[0].length, year = wide(m[0]) > longest ? m[0].indexOf('年') + 1 : 0;
    return year ? [[m.index, m.index + year], [m.index + year + /^(?:&[^;]*;|\s)*/.exec(m[0].slice(year))[0].length, to]] : [[m.index, to]];
  });
  if (end) {
    const chars = [...text.matchAll(/&(?:#\d+|#x[0-9a-f]+|[a-z][a-z0-9]*);|[^]/giu)];
    const last = chars.findLastIndex((m) => m[0].trim() && m[0] !== '&nbsp;');
    let i = last, letters = 0;
    for (; i > 0; i -= 1) {
      const c = chars[i][0];
      if (/[\s，。；：、？！]/.test(c) && letters) { i += 1; break; } // the line may end at a mark
      if (LETTER.test(c)) letters += 1;
      if (letters >= 3 && !(WORD.test(c) && WORD.test(chars[i - 1][0]))) break; // never from the middle of a word
    }
    // A short text is seldom broken, and one with nothing before the last words needs no span.
    if (letters && i > 0 && last >= (more ? 4 : 12)) spans.push([chars[i].index, chars[last].index + chars[last][0].length]);
  }
  spans.sort((a, b) => a[0] - b[0]);
  let out = '', at = 0;
  for (let k = 0; k < spans.length; k += 1) {
    let [from, to] = spans[k];
    for (; spans[k + 1]?.[0] < to; k += 1) { // two that overlap are one, unless that is too wide: then the number stays whole
      const both = Math.max(to, spans[k + 1][1]);
      if (wide(text.slice(from, both)) <= longest) to = both;
    }
    if (wide(text.slice(from, to)) > longest) continue;
    out += `${text.slice(at, from)}<span class="b-nw">${text.slice(from, to)}</span>`;
    at = to;
  }
  return out + text.slice(at);
}

/** The same for sanitized rich text: every text outside <pre> and <code>, and the ends of paragraphs and list items. */
export function tiedRich(html) {
  const parts = html.split(/(<[^>]*>)/);
  let code = 0;
  return parts.map((p, i) => {
    if (i % 2) { if (/^<\/?(?:pre|code)\b/.test(p)) code += p[1] === '/' ? -1 : 1; return p; }
    return p && !code ? tied(p, /^<\/(?:p|li)>$/.test(parts[i + 1] ?? ''), !/^<(?:p|li)>$/.test(parts[i - 1] ?? '')) : p;
  }).join('');
}

/** A text of the owner for an element that holds text only; `tag`: its name. With several parts in it the text gets one more
    span around it, or a flex container would take every part as a column of its own. */
export function ownText(v, tag = 'span') {
  const prose = tag === 'p' || tag === 'li', heading = /^h\d$/.test(tag);
  // Not one pattern for the break and the blanks around it: that takes the square of the time on a long row of blanks.
  const out = v.split('\n').map((line) => line.trim()).filter(Boolean).map((line) => {
    const safe = escapeHtml(line);
    // A price, a time or the words on a button: never broken, however little room the column leaves it.
    if (!prose && !heading && wide(line) <= LONGEST_OWN) return `<span class="b-nw">${safe}</span>`;
    return tied(safe, true, false, prose ? LONGEST : LONGEST_OWN);
  }).join('<br>');
  return !out.includes('<') || /^<span class="b-nw">[^<]*<\/span>$/.test(out) ? out : `<span>${out}</span>`;
}
