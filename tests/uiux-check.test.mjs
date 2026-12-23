// D34: the first automatic UIUX checks (scripts/check-uiux.mjs + scripts/uiux.config.json). Template-only.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { TEMPLATE, tmp, cleanup, node } from './helpers.mjs';
import { parseColor, ratio, readTokens, scanCss, scanH1, lexJs, run, LABEL_WORDS, H1_MAX_BYTES, H1_MAX_SWITCHES, stripSelArgs, LABEL_SEL_MAX, CSS_PRELUDE_MAX, CSS_MAX_BYTES, cssUnescape } from '../scripts/check-uiux.mjs';

after(cleanup);
const CFG = JSON.parse(readFileSync(path.join(TEMPLATE, 'scripts/uiux.config.json'), 'utf8'));

// A tiny tree: one storefront token file and a config that names only what the fixture defines.
function tree({ css, allowlist = [], pairs, scan = [], extra = {}, failOn = [], required, maxUnresolvedPairs = 2 }) {
  const d = tmp('mt-uiux-');
  mkdirSync(path.join(d, 'scripts'), { recursive: true });
  mkdirSync(path.join(d, 'public'), { recursive: true });
  writeFileSync(path.join(d, 'public/styles.css'), css);
  for (const [p, c] of Object.entries(extra)) { mkdirSync(path.dirname(path.join(d, p)), { recursive: true }); writeFileSync(path.join(d, p), c); }
  writeFileSync(path.join(d, 'scripts/uiux.config.json'), JSON.stringify({
    sites: { storefront: { tokens: 'public/styles.css', required, maxUnresolvedPairs, pairs: pairs || [{ fg: 'ink', bg: 'paper' }, { fg: 'muted', bg: 'paper' }] } }, allowlist, scan, failOn,
  }));
  return d;
}
const GOOD = ':root { --paper: #fafafa; --ink: #1c1c1e; --muted: #636366; }';
const one = (css, pair) => run(tree({ css, pairs: [pair] }));

test('contrast maths: WCAG reference values', () => {
  assert.equal(ratio(parseColor('#000'), parseColor('#fff')).toFixed(2), '21.00');
  assert.equal(ratio(parseColor('#777777'), parseColor('#ffffff')).toFixed(2), '4.48');
  assert.equal(ratio(parseColor('#767676'), parseColor('#ffffff')).toFixed(2), '4.54');
  assert.equal(parseColor('rgba(0, 0, 0, .5)').a, 0.5);
  assert.equal(parseColor('red'), null);
  assert.equal(parseColor('rgb(300,0,0)'), null);
});

test('the real tree passes: no failure, the allowlist is empty, the scan only warns', () => {
  const r = node(['scripts/check-uiux.mjs'], TEMPLATE);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /uiux guard ok/);
  assert.deepEqual(CFG.allowlist, []);
  assert.deepEqual(CFG.failOn, []);
  assert.ok(CFG.sites.storefront.pairs.length > 10 && CFG.sites.admin.pairs.length > 10);
});

test('the real default palette: every declared pair meets its minimum (computed here, independent of the CLI)', () => {
  for (const [site, spec] of Object.entries(CFG.sites)) {
    const { light } = readTokens(readFileSync(path.join(TEMPLATE, spec.tokens), 'utf8'));
    for (const p of spec.pairs) {
      const f = parseColor(light[p.fg]), b = parseColor(light[p.bg]);
      assert.ok(f && b, `${site} ${p.fg}/${p.bg}`);
      assert.ok(ratio(f, b) >= (p.kind === 'large' || p.kind === 'ui' ? 3 : 4.5), `${site} ${p.fg} on ${p.bg}`);
    }
  }
});

test('bad contrast fails (exit 1) and names the pair and the ratio', () => {
  const d = tree({ css: ':root { --paper: #fafafa; --ink: #1c1c1e; --muted: #8e8e93; }' });
  const r = node(['scripts/check-uiux.mjs', '--root', d], TEMPLATE);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /FAIL .*--muted on --paper.*3\.\d\d:1 is below AA/);
  assert.doesNotMatch(r.out, /FAIL .*--ink/);
});

test('the boundary: 4.5 passes, just under fails; large and ui pairs need only 3', () => {
  const w = (ink) => `:root { --paper: #ffffff; --ink: ${ink}; }`;
  assert.equal(one(w('#767676'), { fg: 'ink', bg: 'paper' }).fails.length, 0); // 4.54
  assert.equal(one(w('#777777'), { fg: 'ink', bg: 'paper' }).fails.length, 1); // 4.48
  assert.equal(one(w('#949494'), { fg: 'ink', bg: 'paper', kind: 'large' }).fails.length, 0); // 3.03
  assert.equal(one(w('#949494'), { fg: 'ink', bg: 'paper', kind: 'ui' }).fails.length, 0);
  assert.equal(one(w('#949494'), { fg: 'ink', bg: 'paper', kind: 'text' }).fails.length, 1);
  assert.equal(one(w('#aaaaaa'), { fg: 'ink', bg: 'paper', kind: 'ui' }).fails.length, 1); // 2.32
  assert.equal(one(GOOD, { fg: 'ink', bg: 'paper', kind: 'bogus' }).fails.length, 1);
});

const BAD = ':root { --paper: #fafafa; --ink: #1c1c1e; --muted: #8e8e93; }';
const ENTRY = { site: 'storefront', fg: 'muted', bg: 'paper', kind: 'text', reason: 'decorative caption, owner approved 2026-11-29', maxRatioSeen: 3.12 };

test('an allowlisted pair passes with a note; the entry needs a reason and the recorded ratio', () => {
  const r = run(tree({ css: BAD, allowlist: [ENTRY] }));
  assert.equal(r.fails.length, 0, r.fails.join('\n'));
  assert.ok(r.notes.some((n) => /allowlisted/.test(n)));
  assert.equal(run(tree({ css: BAD, allowlist: [{ ...ENTRY, reason: 'x' }] })).fails.length, 1);
  assert.equal(run(tree({ css: BAD, allowlist: [{ ...ENTRY, maxRatioSeen: undefined }] })).fails.length, 1);
});

test('an allowlist entry covers only its own pair, kind and site, and not a lower ratio', () => {
  assert.equal(run(tree({ css: BAD, allowlist: [{ ...ENTRY, fg: 'ink' }] })).fails.length, 1);
  assert.equal(run(tree({ css: BAD, allowlist: [{ ...ENTRY, site: 'admin' }] })).fails.length, 1);
  assert.equal(run(tree({ css: BAD, allowlist: [{ ...ENTRY, kind: 'ui' }] })).fails.length, 1);
  const worse = run(tree({ css: ':root { --paper: #fafafa; --ink: #1c1c1e; --muted: #b0b0b5; }', allowlist: [ENTRY] }));
  assert.equal(worse.fails.length, 1);
  assert.match(worse.fails[0], /lower than the allowlisted/);
});

test('an allowlist entry that is no longer needed is a warning, not a failure', () => {
  const r = run(tree({ css: GOOD, allowlist: [ENTRY] }));
  assert.equal(r.fails.length, 0);
  assert.ok(r.warns.some((w) => /not needed any more/.test(w)));
});

test('fail closed on a colour that cannot be read; a missing non-core token only warns (within the limit); var() chains resolve', () => {
  const unreadable = run(tree({ css: ':root { --paper: #fafafa; --ink: hsl(0 0% 10%); --muted: #636366; }' }));
  assert.equal(unreadable.fails.length, 1);
  assert.match(unreadable.fails[0], /cannot read/);
  const missing = run(tree({ css: ':root { --paper: #fafafa; --ink: #1c1c1e; }' }));
  assert.equal(missing.fails.length, 0);
  assert.ok(missing.warns.some((w) => /--muted is not defined/.test(w)));
  assert.equal(run(tree({ css: ':root { --paper: #fafafa; --base: #8e8e93; --ink: #1c1c1e; --muted: var(--base); }' })).fails.length, 1);
  assert.equal(run(tree({ css: ':root { --paper: #fafafa; --base: #636366; --ink: #1c1c1e; --muted: var(--base); }' })).fails.length, 0);
});

const REQ = { required: ['ink', 'paper'] };
const PAIRS5 = ['a', 'b', 'c', 'd', 'e'].map((n) => ({ fg: n, bg: 'paper' }));
const DEF5 = (n) => ':root { --paper: #fff; --ink: #111; ' + ['a', 'b', 'c', 'd', 'e'].slice(0, n).map((x) => '--' + x + ': #111;').join(' ') + ' }';

test('a core token (ink, paper) that is renamed or removed FAILS, in light and in the dark scheme', () => {
  const noInk = run(tree({ css: ':root { --paper: #fafafa; --text: #1c1c1e; --muted: #636366; }', ...REQ }));
  assert.ok(noInk.fails.some((f) => /core token --ink is not defined/.test(f)), noInk.fails.join('\n'));
  assert.ok(run(tree({ css: ':root { --bg: #fafafa; --ink: #1c1c1e; --muted: #636366; }', ...REQ })).fails.some((f) => /core token --paper/.test(f)));
  assert.ok(run(tree({ css: ':root { --paper: var(--gone); --ink: #111; }', ...REQ })).fails.some((f) => /core token --paper/.test(f)));
  assert.equal(run(tree({ css: GOOD, ...REQ })).fails.length, 0);
  const r = node(['scripts/check-uiux.mjs', '--root', tree({ css: ':root { --paper: #fafafa; --text: #111; }', ...REQ })], TEMPLATE);
  assert.equal(r.status, 1, r.out);
});

test('the unresolved-pair limit: at the limit passes, one over FAILS; counted per scheme', () => {
  assert.equal(run(tree({ css: DEF5(3), pairs: PAIRS5 })).fails.length, 0); // 2 unresolved = limit
  const over = run(tree({ css: DEF5(2), pairs: PAIRS5 })); // 3 unresolved
  assert.equal(over.fails.length, 1);
  assert.match(over.fails[0], /3 of 5 declared pairs could not be resolved \(limit 2\)/);
  assert.equal(run(tree({ css: DEF5(2), pairs: PAIRS5, maxUnresolvedPairs: 3 })).fails.length, 0);
  assert.equal(run(tree({ css: DEF5(4), pairs: PAIRS5, maxUnresolvedPairs: 0 })).fails.length, 1);
  assert.equal(run(tree({ css: DEF5(5), pairs: PAIRS5, maxUnresolvedPairs: 0 })).fails.length, 0);
  // no limit in the config at all: strict default 0
  const d = tree({ css: DEF5(4), pairs: PAIRS5 });
  const cfg = path.join(d, 'scripts/uiux.config.json');
  const j = JSON.parse(readFileSync(cfg, 'utf8')); delete j.sites.storefront.maxUnresolvedPairs;
  writeFileSync(cfg, JSON.stringify(j));
  assert.equal(run(d).fails.length, 1);
});

test('var(--x, fallback): the fallback is used when --x is undefined, and read for contrast', () => {
  const pair = { fg: 'ink', bg: 'paper' };
  assert.equal(one(':root { --paper: #fff; --ink: var(--nope, #111); }', pair).fails.length, 0);
  assert.equal(one(':root { --paper: #fff; --ink: var(--nope, #aaa); }', pair).fails.length, 1); // fallback is low contrast
  assert.equal(one(':root { --paper: #fff; --base: #111; --ink: var(--nope, var(--base)); }', pair).fails.length, 0);
  assert.equal(one(':root { --paper: #fff; --ink: var(--nope, rgb(17, 17, 17)); }', pair).fails.length, 0);
  assert.equal(one(':root { --paper: #fff; --base: #111; --ink: var(--base, #aaa); }', pair).fails.length, 0); // defined: fallback ignored
  assert.equal(one(':root { --paper: #fff; --base: #aaa; --ink: var(--base, #111); }', pair).fails.length, 1);
  const none = one(':root { --paper: #fff; --ink: var(--nope); }', pair);
  assert.ok(none.warns.some((w) => /not defined/.test(w)));
  assert.ok(one(':root { --paper: #fff; --ink: var(--nope, ); }', pair).warns.some((w) => /not defined/.test(w)));
});

test('a token in a var() cycle is INVALID (unresolved), not resolved to its fallback', () => {
  const pair = { fg: 'ink', bg: 'paper' };
  const cyc = one(':root { --paper: #fff; --a: var(--b, #111); --b: var(--a, #111); --ink: var(--a, #111); }', pair); // a, b are cyclic; ink uses its own fallback because --a is invalid
  assert.equal(cyc.fails.length, 0);
  const direct = one(':root { --paper: #fff; --ink: var(--a); --a: var(--b); --b: var(--a, #111); }', pair);
  assert.equal(direct.fails.length, 0);
  assert.ok(direct.warns.some((w) => /not defined/.test(w)), 'ink -> a (cyclic, invalid) has no fallback: unresolved');
  const self = one(':root { --paper: #fff; --ink: var(--ink, #111); }', pair); // self reference: invalid even with a fallback
  assert.ok(self.warns.some((w) => /--ink is not defined/.test(w)));
  const lowCyc = one(':root { --paper: #fff; --a: var(--b, #aaa); --b: var(--a, #aaa); --ink: var(--a); }', pair);
  assert.equal(lowCyc.fails.length, 0); // not silently "resolved" to the low-contrast fallback either
  assert.ok(lowCyc.warns.some((w) => /not defined/.test(w)));
  // a required core token in a cycle fails closed
  assert.ok(run(tree({ css: ':root { --paper: #fff; --ink: var(--ink, #111); }', required: ['ink', 'paper'] })).fails.some((f) => /core token --ink/.test(f)));
  assert.ok(run(tree({ css: ':root { --paper: #fff; --x: var(--ink); --ink: var(--x, #111); }', required: ['ink', 'paper'] })).fails.some((f) => /core token --ink/.test(f)));
});

test('prototype names never resolve: var(--constructor, #ccc) fails closed without a crash', () => {
  const pair = { fg: 'muted', bg: 'paper' };
  for (const name of ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf']) {
    const r = one(`:root { --paper: #fafafa; --muted: var(--${name}, #ccc); }`, pair); // the fallback #ccc is read, fails AA, no TypeError
    assert.equal(r.fails.length, 1, name + ': ' + r.fails.join('|'));
    const r2 = one(`:root { --paper: #fafafa; --muted: var(--${name}); }`, pair); // no fallback: unresolved warning, no crash
    assert.ok(r2.warns.some((w) => /not defined/.test(w)), name);
    const r3 = run(tree({ css: ':root { --paper: #fafafa; --ink: #111; --muted: #636366; }', pairs: [{ fg: name, bg: 'paper' }], required: [name, 'paper'] }));
    assert.ok(r3.fails.some((f) => new RegExp(`core token --${name} is not defined`).test(f)), name);
  }
  const cli = node(['scripts/check-uiux.mjs', '--root', tree({ css: ':root { --paper: #fafafa; --ink: #111; --muted: var(--constructor, #ccc); }' })], TEMPLATE);
  assert.equal(cli.status, 1, cli.out);
  assert.doesNotMatch(cli.out, /TypeError/);
});

test('"required" must be an array of strings, else the site fails closed with a clear message', () => {
  for (const bad of ['ink', { ink: 1 }, [1, 'ink'], [''], [null], 5]) {
    const r = run(tree({ css: GOOD, required: bad }));
    assert.ok(r.fails.some((f) => /"required" in scripts\/uiux\.config\.json must be an array of token names/.test(f)), JSON.stringify(bad) + ' ' + r.fails.join('|'));
  }
  assert.equal(run(tree({ css: GOOD, required: ['ink', 'paper'] })).fails.length, 0);
  assert.equal(run(tree({ css: GOOD, required: [] })).fails.length, 0);
});

test('static limits (documented in D34): overrides outside plain :root and the top-level dark block are NOT seen', () => {
  const pair = { fg: 'ink', bg: 'paper' };
  const low = '#aaa';
  for (const extra of [
    `@layer x { :root { --ink: ${low}; } }`, `@supports (color: red) { :root { --ink: ${low}; } }`, `@media (min-width: 1px) { :root { --ink: ${low}; } }`,
    `:root[data-theme="dark"] { --ink: ${low}; }`, `body { --ink: ${low}; }`, `.card { --ink: ${low}; color: ${low}; }`,
  ]) assert.equal(one(':root { --paper: #fff; --ink: #111; } ' + extra, pair).fails.length, 0, extra);
});

test('a missing token file, a missing config and an invalid config are failures', () => {
  const d = tree({ css: GOOD });
  const cfg = path.join(d, 'scripts/uiux.config.json');
  writeFileSync(cfg, JSON.stringify({ sites: { storefront: { tokens: 'public/nope.css', pairs: [] } } }));
  assert.equal(run(d).fails.length, 1);
  writeFileSync(cfg, '{ nope');
  assert.equal(run(d).fails.length, 1);
  assert.equal(run(tmp('mt-uiux-')).fails.length, 1);
});

test('transparency: a translucent foreground is composited over its background', () => {
  assert.equal(one(':root { --paper: #fff; --ink: rgba(0,0,0,.5); }', { fg: 'ink', bg: 'paper' }).fails.length, 1);
  assert.equal(one(':root { --paper: #fff; --ink: rgba(0,0,0,.7); }', { fg: 'ink', bg: 'paper' }).fails.length, 0);
});

test('dark scheme: a prefers-color-scheme: dark block is checked as its own scheme over the light values', () => {
  const pair = { fg: 'ink', bg: 'paper' };
  assert.equal(one(':root { --paper: #fff; --ink: #111; }\n@media (prefers-color-scheme: dark) { :root { --paper: #111; --ink: #ddd; } }', pair).fails.length, 0);
  const r = one(':root { --paper: #fff; --ink: #111; }\n@media (prefers-color-scheme: dark) { :root { --paper: #111; --ink: #333; } }', pair);
  assert.equal(r.fails.length, 1);
  assert.match(r.fails[0], /dark/);
  assert.equal(run(tree({ css: GOOD + '\n@media (min-width: 900px) { :root { --gutter: 32px; } }' })).fails.length, 0);
});

test('comments and strings do not hide or fake tokens', () => {
  const r = run(tree({ css: '/* :root { --muted: #000; } */\n:root { --paper: #fafafa; --ink: #1c1c1e; --muted: #8e8e93; }' }));
  assert.equal(r.fails.length, 1);
});

test('CSS scan: finds the four warning classes and ignores clean or token-only rules', () => {
  const css = [
    ':root { --c: #ff0000; --t: 8px; }',
    '.btn-x { height: 30px; font-size: 11px; font-weight: 300; color: #333; }',
    '.card { width: 20px; background: rgba(0,0,0,.1); font-size: .7rem; }',
    '.btn-ok { min-height: 44px; height: 3rem; font-size: 1rem; font-weight: 400; color: var(--ink); }',
    'a:focus-visible { min-width: 24px; }',
    '.a::before { width: 4px; }',
    '@media (max-width: 600px) { button.go { min-height: 36px; } }',
    '@keyframes k { from { color: #fff; } }',
  ].join('\n');
  const h = scanCss(css, 'x.css');
  const by = (r) => h.filter((x) => x.rule === r);
  assert.equal(by('touch-target').length, 3); // .btn-x height, a:focus-visible min-width, button.go in @media
  assert.equal(by('font-size').length, 2); // 11px and .7rem
  assert.equal(by('font-weight').length, 1);
  assert.equal(by('raw-colour').length, 2); // .btn-x color, .card background; not :root, not keyframes
  assert.ok(!h.some((x) => /btn-ok|before/.test(x.text)));
});

test('CSS scan results are warnings unless failOn or --strict promotes them', () => {
  const extra = { 'public/x.css': '.btn { height: 20px; font-weight: 200; }' };
  const warn = run(tree({ css: GOOD, extra, scan: ['public/x.css'] }));
  assert.equal(warn.fails.length, 0);
  assert.equal(warn.warns.length, 2);
  assert.equal(run(tree({ css: GOOD, extra, scan: ['public/x.css'], failOn: ['font-weight'] })).fails.length, 1);
  const d = tree({ css: GOOD, extra, scan: ['public/x.css'] });
  assert.equal(run(d, { strict: true }).fails.length, 2);
  assert.equal(node(['scripts/check-uiux.mjs', '--root', d, '--strict'], TEMPLATE).status, 1);
  assert.equal(node(['scripts/check-uiux.mjs', '--bogus'], TEMPLATE).status, 2);
});

test('wiring: locked paths, CI step, skill mention, decision and changelog', () => {
  const rd = (p) => readFileSync(path.join(TEMPLATE, p), 'utf8').replace(/\r\n/g, '\n');
  const tj = JSON.parse(rd('template.json'));
  for (const p of ['scripts/check-uiux.mjs', 'scripts/uiux.config.json']) assert.ok(tj.lockedPaths.includes(p), p);
  assert.match(rd('.github/workflows/guards.yml'), /name: UIUX guard[^\n]*\n\s+run: node scripts\/check-uiux\.mjs\n/);
  assert.match(rd('.claude/skills/uiux-design/SKILL.md'), /node scripts\/check-uiux\.mjs/);
  const dec = rd('docs/DECISIONS.md');
  assert.ok(dec.indexOf('### D34.') > 0 && dec.indexOf('### D34.') < dec.indexOf('### D33.'));
  for (const n of ['maxRatioSeen', 'fail closed', 'WARNINGS today', 'lockedPaths']) assert.ok(dec.includes(n), n);
  const cl = rd('docs/CORE-CHANGELOG.md');
  assert.ok(cl.indexOf('## v0.8.0 (2026-11-30)') >= 0 && cl.indexOf('## v0.8.0') < cl.indexOf('## v0.7.0'));
  assert.match(cl, /^Design-layer action: none for D34/m);
  assert.match(tj.version, /^\d+\.\d+\.\d+$/); // not pinned: a release bump must not break this wiring test
  assert.match(rd('docs/DECISIONS.md'), /Token rename or removal FAILS/);
  assert.match(rd('.claude/skills/uiux-design/SKILL.md'), /does not see/);
  // D35 (documentation only): process reference, skill pointer, decision, changelog line, no external code or repo link in the skill
  const skill = rd('.claude/skills/uiux-design/SKILL.md'), proc = rd('.claude/skills/uiux-design/references/process.md');
  assert.match(skill, /references\/process\.md/);
  for (const n of ['15 lines', 'ONE slice', 'visual anchor', 'about the first 60 stops', 'could not verify', 'denied or offline', 'not authorization', 'WebGL']) assert.ok((skill + proc).includes(n), n);
  assert.doesNotMatch(skill + proc, /akseolabs|cinematic-ui|https?:\/\//i);
  assert.ok(dec.indexOf('### D35.') > 0 && dec.indexOf('### D35.') < dec.indexOf('### D34.'));
  assert.ok(dec.includes('akseolabs-seo/cinematic-ui') && dec.includes('Deliberately NOT adopted') && dec.includes('`!important` order') && dec.includes('counts declared PAIRS, not tokens'));
  assert.match(cl, /^Design-layer action: none for D35/m);
});

/* ---- D38: design-layer lint (important, letter-spacing, one h1 per route) ---- */
const sc = (css) => scanCss(css, 'x.css');
const rules = (css, r) => sc(css).filter((x) => x.rule === r);

test('D38 important: any !important is reported (also "! important", custom properties), the reduced-motion reset is exempt', () => {
  assert.equal(rules('.a { color: red !important; }', 'important').length, 1);
  assert.equal(rules('.a { color: red ! important }', 'important').length, 1);
  assert.equal(rules('.a { --x: 1 !IMPORTANT; }', 'important').length, 1);
  assert.equal(rules('.a { color: red; } /* !important in a comment */ .b { content: "!important"; }', 'important').length, 0);
  const rm = '@media (prefers-reduced-motion: reduce) { * { animation-duration: .001ms !important; transition-duration: .001ms !important; scroll-behavior: auto !important; } }';
  assert.equal(rules(rm, 'important').length, 0);
  assert.equal(rules('@media (prefers-reduced-motion: reduce) { .a { color: red !important; } }', 'important').length, 1, 'only motion properties are exempt');
  assert.equal(rules('@media (max-width: 600px) { .a { animation: none !important; } }', 'important').length, 1, 'only inside the reduced-motion query');
  // decls() still strips it from the value, so the existing rules still see the plain value
  assert.equal(sc('.btn { height: 20px !important; }').filter((x) => x.rule === 'touch-target').length, 1);
});

test('D38 letter-spacing: reported on running text, allowed for uppercase and small label classes, zero values never reported', () => {
  assert.equal(rules('p { letter-spacing: .05em; }', 'letter-spacing').length, 1);
  assert.equal(rules('.lede { letter-spacing: 1px; }', 'letter-spacing').length, 1);
  assert.equal(rules('h1, .title { letter-spacing: -.01em; }', 'letter-spacing').length, 1);
  assert.equal(rules('.card .body-text { letter-spacing: .02em }', 'letter-spacing').length, 1);
  assert.equal(rules('p { letter-spacing: 0; } .a { letter-spacing: normal } .b { letter-spacing: 0em } .c { letter-spacing: inherit } .d { letter-spacing: 0.0px }', 'letter-spacing').length, 0);
  assert.equal(rules('.t { letter-spacing: .1em; text-transform: uppercase; }', 'letter-spacing').length, 0);
  assert.equal(rules('.t { text-transform: UPPERCASE }\n.t { letter-spacing: .1em }', 'letter-spacing').length, 0, 'same selector, another rule');
  assert.equal(rules('.t { text-transform: capitalize; letter-spacing: .1em }', 'letter-spacing').length, 1);
  for (const sel of ['.eyebrow', '.eyebrow--muted', '.m-opt__cap', '.header-meta', '.btn-primary', '.page .tag', '.nav-badge, .brand', '.rule-link', '.Site-Label']) assert.equal(rules(`${sel} { letter-spacing: .2em }`, 'letter-spacing').length, 0, sel);
  for (const sel of ['.capture', '.tagline-x', '.labelled', 'dt', '.brand p', '.eyebrow, p', '.metadata']) assert.equal(rules(`${sel} { letter-spacing: .2em }`, 'letter-spacing').length, 1, sel);
  assert.equal(rules('@media (min-width: 900px) { p { letter-spacing: .05em } }', 'letter-spacing').length, 1);
  assert.equal(rules(':root { --ls: .3em; }', 'letter-spacing').length, 0, 'a token is not a declaration of the property');
});

test('D38 CSS rules are warnings by default, failOn promotes each, --strict promotes all', () => {
  const extra = { 'public/x.css': 'p { letter-spacing: .1em; color: red !important; }' };
  const w = run(tree({ css: GOOD, extra, scan: ['public/x.css'] }));
  assert.equal(w.fails.length, 0);
  assert.ok(w.warns.some((m) => /1 important finding/.test(m)) && w.warns.some((m) => /1 letter-spacing finding/.test(m)));
  assert.equal(run(tree({ css: GOOD, extra, scan: ['public/x.css'], failOn: ['important'] })).fails.length, 1);
  assert.equal(run(tree({ css: GOOD, extra, scan: ['public/x.css'], failOn: ['letter-spacing'] })).fails.length, 1);
  assert.equal(run(tree({ css: GOOD, extra, scan: ['public/x.css'] }), { strict: true }).fails.length, 2);
});

// A minimal storefront app.js: a page function with a route switch.
const APP = (views, sw = "switch (state.route) { case 'shop': main = shopView(); break; case 'story': main = storyView(); break; default: main = homeView(); }", shell = "'<header>' + brand() + '</header>'") =>
  `(function () {\n  var state = {};\n${views}\n  function page() {\n    var main;\n    ${sw}\n    return ${shell} + '<main>' + main + '</main>';\n  }\n})();`;
const GOODV = "function homeView() { return '<h1>Home</h1>'; }\nfunction shopView() { return '<h1>Shop</h1>'; }\nfunction storyView() { return head('x'); }\nfunction head(t) { return '<h1>' + t + '</h1>'; }\nfunction brand() { return '<b>x</b>'; }";
const h1 = (src, r) => scanH1(src, 'app.js').filter((x) => !r || x.rule === r);

test('D38 h1: a clean page passes; helpers, template literals, arrows and fall-through labels are followed', () => {
  assert.deepEqual(h1(APP(GOODV)), []);
  assert.deepEqual(h1(APP("const homeView = () => { return `<h1>${t()}</h1>`; };\nconst shopView = function () { return '<H1 class=\"a\">s</H1>'; };\nvar storyView = function () { return '<h1>s</h1>'; };\nfunction t() { return 'x'; }\nfunction brand() { return ''; }", "switch (state.route) { case 'shop': case 'cart': main = shopView(); break; case 'story': main = storyView(); break; default: main = homeView(); }")), []);
  // the h1 is two helpers away
  assert.deepEqual(h1(APP("function homeView() { return wrap(); }\nfunction wrap() { return inner(); }\nfunction inner() { return '<h1>a</h1>'; }\nfunction shopView() { return wrap(); }\nfunction storyView() { return wrap(); }\nfunction brand() { return ''; }")), []);
});

test('D38 h1-missing: a route whose view reaches no <h1 literal is named, fall-through routes share one clause', () => {
  const views = GOODV.replace("return '<h1>Shop</h1>'", "return '<h2>Shop</h2>'");
  const r = h1(APP(views));
  assert.equal(r.length, 1, JSON.stringify(r));
  assert.equal(r[0].rule, 'h1-missing');
  assert.match(r[0].text, /route 'shop' \(shopView, line \d+\) reaches no <h1 literal/);
  const ft = h1(APP(views, "switch (state.route) { case 'shop': case 'cart': main = shopView(); break; default: main = homeView(); }"));
  assert.equal(ft.length, 1);
  assert.match(ft[0].text, /route 'shop'\/'cart'/);
  // a view with no function call at all
  assert.match(h1(APP(GOODV, "switch (state.route) { case 'x': main = '<p>x</p>'; break; default: main = homeView(); }"))[0].text, /route 'x' \(no function/);
  // an h1 in a comment or in a string that is not html does not count
  assert.equal(h1(APP("function homeView() { return '<h1>a</h1>'; }\nfunction shopView() { /* <h1>x</h1> */ return '<p>h1</p>'; }\nfunction storyView() { // '<h1>'\n return '<h1>s</h1>'; }\nfunction brand() { return ''; }"), 'h1-missing').length, 1);
});

test('D38 h1-multiple: two literals in one expression, or a shell h1 plus a route h1; exclusive branches are fine', () => {
  const dup = h1(APP(GOODV.replace("return '<h1>Shop</h1>'", "return '<h1>a</h1>' + '<p>x</p>' + '<h1>b</h1>'")));
  assert.equal(dup.length, 1);
  assert.equal(dup[0].rule, 'h1-multiple');
  assert.match(dup[0].text, /shopView\(\): two <h1 literals in one expression/);
  for (const ok of ["return c ? '<h1>a</h1>' : '<h1>b</h1>';", "if (c) { return '<h1>a</h1>'; } return '<h1>b</h1>';", "return (c && '<h1>a</h1>') + (d || '<h1>b</h1>');", "if (c) return '<h1>a</h1>'; else return '<h1>b</h1>';"]) {
    assert.deepEqual(h1(APP(GOODV.replace("return '<h1>Shop</h1>';", ok))), [], ok);
  }
  const shell = h1(APP(GOODV, undefined, "'<header><h1>' + brand() + '</h1></header>'"));
  assert.equal(shell.length, 3, shell.map((x) => x.text).join('|')); // home, shop, story all add a second h1 to the shell
  assert.ok(shell.every((x) => x.rule === 'h1-multiple' && /shared page shell \(page\)/.test(x.text)));
  // a shell h1 and routes without their own h1: the shell supplies it, nothing is reported
  assert.deepEqual(h1(APP("function homeView() { return 'a'; }\nfunction shopView() { return 'b'; }\nfunction storyView() { return 'c'; }\nfunction brand() { return ''; }", undefined, "'<h1>' + brand() + '</h1>'")), []);
});

test('D38 h1-unchecked: no route switch, or a source that cannot be read, is reported instead of passing silently', () => {
  assert.deepEqual(h1('function a() { return "<h1>x</h1>"; }').map((x) => x.rule), ['h1-unchecked']);
  assert.deepEqual(h1("switch (kind) { case 'a': x(); }").map((x) => x.rule), ['h1-unchecked']); // not a route
  for (const broken of ["var a = 'unterminated;\nfunction f() {}", 'var a = /* never closed', 'var a = `open ${ x '])
    assert.deepEqual(h1(broken).map((x) => x.rule), ['h1-unchecked'], broken);
  assert.equal(lexJs("var a = 'x';\n/* c */ var b = `t${ f('}') }u`;\nvar r = /['\"/]+/g;").strs.length, 4);
});

test('D38 tokeniser: comments, strings with braces and quotes, regex literals and template expressions do not confuse the route switch', () => {
  const views = "function homeView() { var re = /['\"{]/g; return '<h1>' + '{' + '</h1>'; }\nfunction shopView() { return `<h1>${ '}' }</h1>`; }\nfunction storyView() { return \"<h1 class='x'>s</h1>\"; } // trailing }\nfunction brand() { return ''; }";
  assert.deepEqual(h1(APP(views)), []);
  // a division is not a regex
  assert.deepEqual(h1(APP("function homeView() { var h = 4 / 2, g = 6 / 3; return '<h1>' + h + g + '</h1>'; }\nfunction shopView() { return '<h1>s</h1>'; }\nfunction storyView() { return '<h1>s</h1>'; }\nfunction brand() { return ''; }")), []);
});

test('D38 config and wiring: the real tree runs the h1 check on public/app.js, the guard still passes, decision and changelog are recorded, skill mentions it', () => {
  const rd = (p) => readFileSync(path.join(TEMPLATE, p), 'utf8').replace(/\r\n/g, '\n');
  assert.deepEqual(CFG.h1, ['public/app.js']);
  assert.deepEqual(CFG.failOn, [], 'the new rules are warnings until the owner promotes them');
  const real = run(TEMPLATE);
  assert.equal(real.fails.length, 0, real.fails.join('|'));
  // the default design reaches an h1 on every route (v0.12.4 gave the five phone views theirs); a regression reappears as h1-missing
  const hits = scanH1(rd('public/app.js'), 'public/app.js');
  assert.deepEqual(hits.map((x) => x.rule + ' ' + x.text), []);
  // each view (shop and favourites are one page for phone and desk) holds its own h1 literal and no h2 title; the runtime proof is tests/e2e/search-storefront.mjs section 8
  const app = rd('public/app.js');
  for (const fn of ['shopView', 'favouritesView', 'mCartView', 'mSearchView', 'mAccountView']) {
    const at = app.indexOf('function ' + fn + '()');
    const body = app.slice(at, app.indexOf('\n  }\n', at));
    assert.ok(at > 0 && /<h1[\s>]/.test(body) && !/<h2[\s>]/.test(body), fn + ' holds an <h1 literal and no <h2 title');
  }
  assert.equal(scanCss(rd('public/styles.css'), 'public/styles.css').filter((x) => x.rule === 'important').length, 0, 'the default storefront has only the reduced-motion !important');
  const dec = rd('docs/DECISIONS.md');
  assert.ok(dec.indexOf('### D38.') > 0 && dec.indexOf('### D38.') < dec.indexOf('### D37.'));
  for (const n of ['template core v0.12.3, released 2026-12-05', 'reduced-motion', 'text-transform: uppercase', 'h1-missing', 'h1-multiple', 'h1-unchecked', 'NOT proved', 'failOn', 'no version bump']) assert.ok(dec.includes(n), n);
  const cl = rd('docs/CORE-CHANGELOG.md');
  const sec = cl.slice(cl.indexOf('## v0.12.3 (2026-12-05)'), cl.indexOf('## v0.12.2'));
  assert.ok(sec.length > 100 && cl.indexOf('## v0.12.3') < cl.indexOf('## v0.12.2'));
  assert.equal((sec.match(/^Design-layer action:/gm) || []).length, 1);
  assert.match(rd('.claude/skills/uiux-design/SKILL.md'), /D38/);
  assert.match(rd('template.json'), /"version": "0.14.3"/, 'the release bumps the version');
});

test('D38 review fixes: a CSS escape in the !important token cannot hide it', () => {
  for (const v of ['!\\69mportant', '!\\000069mportant', '! \\69 mportant', '!i\\6dportant', '!\\i\\6dportant', '!IMPORTAN\\54', '!\\important', '!imp\\ortant']) assert.equal(rules('.a { color: red ' + v + '; }', 'important').length, 1, v);
  assert.equal(rules('.a { color: red !ie; } .b { content: "a!\\"b"; } .c { background: url(a!b.png); }', 'important').length, 0, 'not important: no false positive on other bangs');
  assert.equal(sc('.btn { height: 20px !\\69mportant; }').filter((x) => x.rule === 'touch-target').length, 1, 'the value is still read');
});

test('D38 review fixes: the reduced-motion exemption is only the exact bare query', () => {
  const body = '{ * { animation-duration: .001ms !important; } }';
  for (const q of ['@media (prefers-reduced-motion: reduce)', '@media   ( prefers-reduced-motion:reduce )', '@MEDIA (prefers-reduced-motion : reduce)']) assert.equal(rules(q + ' ' + body, 'important').length, 0, q);
  for (const q of ['@media (prefers-reduced-motion: reduce) and (min-width: 1px)', '@media (prefers-reduced-motion: reduce), print', '@media not (prefers-reduced-motion: reduce)', '@media (prefers-reduced-motion: no-preference)', '@media screen and (prefers-reduced-motion: reduce)', '@media (min-width: 1px)'])
    assert.equal(rules(q + ' ' + body, 'important').length, 1, q);
  assert.equal(rules('@media (min-width: 1px) { @media (prefers-reduced-motion: reduce) { * { animation-duration: .001ms !important; } } }', 'important').length, 1, 'nested in another at-rule');
  assert.equal(rules('@supports (color: red) { @media (prefers-reduced-motion: reduce) { * { transition: none !important; } } }', 'important').length, 1);
});

test('D38 review fixes: letter-spacing exemptions are narrower', () => {
  for (const sel of ['p:not(.label)', '.x:not(.eyebrow)', 'p:is(.label)', 'p:where(.badge, .tag)', 'p[class\\="label"]', '.x:not(.a:not(.b)) p']) assert.equal(rules(sel + ' { letter-spacing: .1em }', 'letter-spacing').length, 1, sel);
  assert.equal(rules('.label:not(.x) { letter-spacing: .1em }', 'letter-spacing').length, 0, 'a real label class that also has a :not');
  for (const z of ['-0', '-0.0', '+0', '-0px', '-0.00em', '0.', '00', '.0em']) assert.equal(rules('p { letter-spacing: ' + z + ' }', 'letter-spacing').length, 0, z);
  for (const z of ['-.01em', '0.01em', '1px', '-1px']) assert.equal(rules('p { letter-spacing: ' + z + ' }', 'letter-spacing').length, 1, z);
  // text-transform: uppercase counts only from the same selector in the same at-rule context, and the last one wins
  assert.equal(rules('.t { text-transform: uppercase } @media (min-width: 1px) { .t { letter-spacing: .1em } }', 'letter-spacing').length, 1, 'other context');
  assert.equal(rules('@media (min-width: 1px) { .t { text-transform: uppercase } .t { letter-spacing: .1em } }', 'letter-spacing').length, 0, 'same context');
  assert.equal(rules('.t { text-transform: uppercase } .t { text-transform: none } .t { letter-spacing: .1em }', 'letter-spacing').length, 1, 'overridden');
  assert.equal(rules('.t { text-transform: uppercase } .u { letter-spacing: .1em }', 'letter-spacing').length, 1, 'another selector');
  assert.equal(rules('.t { text-transform: none; letter-spacing: .1em; text-transform: uppercase }', 'letter-spacing').length, 0, 'last declaration in the rule');
});

test('D38 review fixes: label list in code, D38 and the changelog agree, and the h1 limits are written down', () => {
  const rd = (p) => readFileSync(path.join(TEMPLATE, p), 'utf8').replace(/\r\n/g, '\n');
  const dec = rd('docs/DECISIONS.md'), cl = rd('docs/CORE-CHANGELOG.md');
  const d38 = dec.slice(dec.indexOf('### D38.'), dec.indexOf('### D37.')), sec = cl.slice(cl.indexOf('## v0.12.3'), cl.indexOf('## v0.12.2'));
  assert.ok(LABEL_WORDS.has('overline'));
  for (const w of LABEL_WORDS) { assert.ok(d38.includes('`' + w + '`'), 'D38 lists ' + w); assert.ok(sec.includes('`' + w + '`'), 'changelog lists ' + w); }
  for (const n of ['if`-chain', 'object map', 'accepted limitation', String(H1_MAX_BYTES), String(H1_MAX_SWITCHES), 'innermost named function', 'exact bare', 'same at-rule context', ':not(', 'escape', 'single passes', 'outermost switches', '5 seconds', 'work budget', 'unclosed block at the end of a file', '`@font-face`', '2000 characters']) assert.ok(d38.includes(n), n);
  assert.doesNotMatch(d38, /stays linear/);
});

test('D38 timing: hostile shapes at the 1 MB cap finish within a firm bound (JS, CSS), and the caps are clear h1-unchecked messages', () => {
  const M = H1_MAX_BYTES, BOUND = 5000;
  const fill = (unit, n) => unit.repeat(Math.floor(n / unit.length));
  const js = {
    'block comment of spaces': '/*' + ' '.repeat(M - 4) + '*/',
    'blank lines': '\n'.repeat(M),
    'template literal with newlines': '`' + '\n'.repeat(M - 2) + '`',
    'spaces': ' '.repeat(M),
    'identifier then spaces, no paren': fill('a' + ' '.repeat(99), M),
    'function keyword then spaces': fill('function' + ' '.repeat(92), M),
    'division': fill('a / b ', M),
    'regex openers': fill('(/[', M),
    'equals-slash': fill('= / ', M),
    'comment openers': fill('x(/*', M),
    'quotes': "'".repeat(M),
    'unclosed parens': fill('function f( ', M),
    'unclosed functions': fill('function f(){', M),
    'functions without a body': fill('function f() ', M),
    'var x = function;': fill('var a=function;', M),
    'sequential route switches': fill('switch(route){case "a": x(); }', M),
    'nested route switches around 1 MB of calls': 'function f(){}\n' + 'switch(route){case "a":'.repeat(200) + fill('f(); ', M - 6000) + '}'.repeat(200),
    'many functions and calls': fill('function f(){return 1}\n', 400000) + fill('f(); ', 500000) + "switch (route) { case 'a': f(); }",
    'one switch, many cases': 'function x(){ switch(route){' + fill('case "c1": y(); break;', M - 100) + '}}',
    'deeply nested functions': Array.from({ length: 4000 }, (_, i) => 'function f' + i + '(){').join('') + '}'.repeat(4000),
  };
  const C = CSS_MAX_BYTES - 100; // css shapes stay under the file cap, otherwise the scan would not run at all
  const css = {
    'unclosed [': '.a[' + 'x'.repeat(C),
    'nested :not( at 1 MB': '.a' + fill(':not(', C) + ' { letter-spacing: 1px }',
    'nested :not( x 20000': '.a' + ':not('.repeat(20000) + ' { letter-spacing: 1px }',
    'long selector': fill('.a', C) + ' { letter-spacing: 1px }',
    'many rules': fill('.a { letter-spacing: 1px; color: red !important }\n', C),
    'many declarations': '.a {' + fill('color:red;', C) + '}',
    'many commas': '.a' + fill(',.b', C) + '{letter-spacing:1px}',
    'many closed :not()': '.a' + fill(':not(.b)', C) + '{letter-spacing:1px}',
    'spaces in a selector': '.a' + ' '.repeat(C) + '.b { letter-spacing: 1px }',
    'spaces in the important token': '.a { color: red !' + ' '.repeat(C) + 'important }',
    'bangs': '.a { x: ' + '!'.repeat(C) + ' }',
    'unclosed comment': '/*' + 'x'.repeat(C),
    'nested @font-face': fill('@font-face {', C),
    'nested @media, closed': '@media x{'.repeat(20000) + '.a{color:red}' + '}'.repeat(20000),
    'nested @media, unclosed': fill('@media x{', C),
    'rules in one @media': '@media x{' + fill('.a { letter-spacing: 1px }\n', C) + '}',
    'long text then a closing brace': '@media x{' + 'a'.repeat(C) + '}',
    // the exact shapes of the third review (per-declaration work that depended on the selector or the at-rule prelude)
    'selector x many letter-spacing declarations': '.a '.repeat(600) + '{' + fill('letter-spacing:1px;', C - 1800) + '}',
    'long selector x many letter-spacing declarations': fill('.a ', 200000) + '{' + fill('letter-spacing:1px;', 390000) + '}',
    'many text-transform declarations': '.a{' + fill('text-transform:none;', C) + '}',
    'long at-rule prelude x many !important declarations': '@media ' + fill('(a) ', 125000) + '{b{' + fill('x:y!important;', 800000) + '}}',
    'at-rule prelude at the cap x many !important': '@media ' + fill('(a) ', 1900) + '{b{' + fill('x:y!important;', C - 2000) + '}}',
    'escaped property names': fill('.a{letter-spac' + String.fromCharCode(92) + '69ng:1px}', C),
    'native nesting': fill('.x{.y{color:red}}', C),
  };
  const slow = [], times = [];
  for (const [name, src] of Object.entries(js)) { assert.ok(src.length <= M, name + ' fits under the cap'); const t = Date.now(); scanH1(src, 'a.js'); const d = Date.now() - t; times.push(`js  ${name} (${src.length} bytes): ${d} ms`); if (d > BOUND) slow.push(`js ${name}: ${d} ms`); }
  for (const [name, src] of Object.entries(css)) { assert.ok(src.length <= CSS_MAX_BYTES, name + ' fits under the css cap'); const t = Date.now(); scanCss(src, 'a.css'); const d = Date.now() - t; times.push(`css ${name} (${src.length} bytes): ${d} ms`); if (d > BOUND) slow.push(`css ${name}: ${d} ms`); }
  console.log(times.join('\n'));
  assert.deepEqual(slow, [], 'each shape must finish within ' + BOUND + ' ms');
  assert.deepEqual(scanH1('`${'.repeat(30000), 'a.js').map((x) => x.rule), ['h1-unchecked'], 'deep template nesting is unreadable, not a crash');
  assert.equal(lexJs('`${'.repeat(30000)), null);
  const big = scanH1('x'.repeat(H1_MAX_BYTES + 1), 'a.js');
  assert.deepEqual(big.map((x) => x.rule), ['h1-unchecked']);
  assert.match(big[0].text, /larger than 1000000 bytes/);
  const many = scanH1('function f(){}\n' + 'switch (route) { case "a": f(); }\n'.repeat(H1_MAX_SWITCHES + 5), 'a.js');
  assert.ok(many.some((x) => x.rule === 'h1-unchecked' && /more than 200 switches/.test(x.text)));
  const work = scanH1('function f(){}\n' + 'f()'.repeat(325000) + 'switch (route) { case "a": f(); }\n'.repeat(H1_MAX_SWITCHES), 'a.js');
  assert.ok(work.some((x) => x.rule === 'h1-unchecked' && /work cap/.test(x.text)), JSON.stringify(work.map((x) => x.text).slice(0, 2)));
  // only OUTERMOST route switches are read: the inner one is part of the clause of the outer one
  const nested = scanH1('function h(){ return "<h1>x</h1>"; }\nfunction page(){ var m;\n switch (route) { case "a": switch (route) { case "z": m = "p"; } m = h(); break; case "b": m = "q"; } return m; }', 'a.js');
  assert.deepEqual(nested.map((x) => /route '(\w+)'/.exec(x.text)[1]), ['b']);
  // results are unchanged by the single-pass rewrite: an <h1 reached through a callee chain is found, line numbers are source lines
  const src = '// c\nfunction a(){ return b(); }\nfunction b(){ return "<h1>x</h1>"; }\nfunction page(){ var m;\n switch (route) { case "x": m = a(); break; case "y": m = "p"; }\n return m; }';
  const r = scanH1(src, 'a.js');
  assert.equal(r.length, 1);
  assert.match(r[0].text, /route 'y' \(no function, line 5\)/);
  // a declaration name is not a call; a call across a long whitespace run still is
  assert.equal(scanH1('function a(){ return "<h1>x</h1>"; }\nfunction page(){ var m;\n switch (route) { case "x": m = a' + ' '.repeat(5000) + '(); break; case "y": m = a' + '\n'.repeat(5000) + '(); } return m; }', 'a.js').length, 0);
  const decl = scanH1('function page(){ function z(){ return "<h1>x</h1>"; }\n var m; switch (route) { case "q": m = "p"; } return m; }', 'a.js');
  assert.deepEqual(decl.map((x) => x.rule), ['h1-missing'], 'the name in `function z(` is no call, so page does not reach the nested helper');
});

test('D38 css: selector arguments are stripped in one pass; over-long selectors, the nest depth and the line numbers', () => {
  assert.equal(stripSelArgs('p:not(.a:not(.b)) .c[x="y"]:is(.d, .e)'), 'p .c');
  assert.equal(stripSelArgs('.a[x'), '.a');
  assert.equal(stripSelArgs('.a:not(.b'), '.a');
  const longSel = '.label' + ' '.repeat(10) + '.x'.repeat(CSS_PRELUDE_MAX) + ' { letter-spacing: .1em }';
  assert.equal(rules(longSel, 'letter-spacing').length, 0, 'a selector over the cap is not read ...');
  assert.match(sc(longSel).find((x) => x.rule === 'css-unchecked').text, /1 rule\(s\) with a selector or an at-rule prelude over 2000 characters were not read/, '... and says so');
  assert.ok(sc('@media ' + '(a) '.repeat(600) + '{ .a { letter-spacing: .1em } }').some((x) => x.rule === 'css-unchecked'), 'an at-rule prelude over the cap too');
  assert.equal(rules('.' + 'a'.repeat(100) + '-label { letter-spacing: .1em }', 'letter-spacing').length, 0);
  assert.equal(sc('.a {\n}\n\n\n.b { letter-spacing: 1px }').find((x) => x.rule === 'letter-spacing').line, 5);
  assert.equal(sc('@media x {\n .a { letter-spacing: 1px }\n}').find((x) => x.rule === 'letter-spacing').line, 2);
  const deep = '@media x{'.repeat(40) + '.a{ letter-spacing: 1px }' + '}'.repeat(40);
  assert.equal(rules(deep, 'letter-spacing').length, 0, 'rules nested deeper than 32 at-rules are not read ...');
  assert.match(sc(deep).find((x) => x.rule === 'css-unchecked').text, /more than 32 deep/, '... and it is reported');
  assert.equal(rules('@media x{'.repeat(5) + '.a{ letter-spacing: 1px }' + '}'.repeat(5), 'letter-spacing').length, 1);
});

test('D38 round 3: css-unchecked is reported for every silent skip, escaped property names are decoded, the file cap is visible', () => {
  const BS = String.fromCharCode(92);
  // escaped property names and keyword values
  assert.equal(rules('p { letter-spac' + BS + '69ng: .1em }', 'letter-spacing').length, 1);
  assert.equal(rules('p { ' + BS + '6c ' + 'etter-spacing: .1em }', 'letter-spacing').length, 1);
  assert.equal(rules('.t { text-transform: upper' + BS + '63 ase; letter-spacing: .1em }', 'letter-spacing').length, 0, 'an escaped keyword is still uppercase');
  assert.equal(rules('.t { text-' + BS + '74ransform: uppercase; letter-spacing: .1em }', 'letter-spacing').length, 0, 'an escaped property name of text-transform');
  assert.equal(rules('p { letter-spacing: ' + BS + '30 }', 'letter-spacing').length, 0, 'an escaped zero');
  assert.equal(cssUnescape('a' + BS + '41 b' + BS + '.c'), 'aAb.c');
  assert.equal(cssUnescape('plain'), 'plain');
  // native nesting, nested at-rule in a rule, unread at-rules and the depth limit: one css-unchecked each, never silent
  const un = (css) => sc(css).filter((x) => x.rule === 'css-unchecked').map((x) => x.text);
  assert.match(un('.x { color: red; .y { letter-spacing: 1px } }').join('|'), /1 block\(s\) were not read, e\.g. line 1: a nested block inside a rule \(native CSS nesting\)/);
  assert.match(un('.x { &:hover { color: red } }').join('|'), /native CSS nesting/);
  assert.match(un('.x { @media (min-width: 1px) { color: red } }').join('|'), /native CSS nesting/);
  assert.match(un('@starting-style { .a { color: red } }').join('|'), /the rules inside @starting-style are not read/);
  assert.match(un('@media x { .a { .b { color: red } } }').join('|'), /native CSS nesting/);
  assert.deepEqual(un('@font-face { font-family: x; src: url(a.woff) } @keyframes k { from { color: red } } @page { margin: 1cm } @property --p { syntax: "*"; inherits: false }'), [], 'declaration-only at-rules are the documented blind spot, not reported');
  assert.deepEqual(un('.a { color: red } @media x { .b { color: red } }'), []);
  // the file cap
  const huge = sc('.a{color:red}' + ' '.repeat(CSS_MAX_BYTES));
  assert.deepEqual(huge.map((x) => x.rule), ['css-unchecked']);
  assert.match(huge[0].text, /larger than 1000000 bytes/);
  // run(): a warning, never a failure; --strict does not turn it into one; failOn can
  const extra = { 'public/x.css': '.x { .y { color: red } }' };
  const r = run(tree({ css: GOOD, extra, scan: ['public/x.css'] }));
  assert.equal(r.fails.length, 0);
  assert.ok(r.warns.some((m) => /1 css-unchecked finding/.test(m)));
  assert.equal(run(tree({ css: GOOD, extra, scan: ['public/x.css'] }), { strict: true }).fails.length, 0);
  assert.equal(run(tree({ css: GOOD, extra, scan: ['public/x.css'], failOn: ['css-unchecked'] })).fails.length, 1);
  // the real tree has nothing unchecked
  assert.ok(!run(TEMPLATE).warns.some((m) => /css-unchecked/.test(m)));
});

test('D38 round 3: the changelog line is "Design-layer action: none" so sync-core does not demand --ack-design-actions, and D38 documents the limits', async () => {
  const rd = (p) => readFileSync(path.join(TEMPLATE, p), 'utf8').replace(/\r\n/g, '\n');
  const cl = rd('docs/CORE-CHANGELOG.md');
  const sec = cl.slice(cl.indexOf('## v0.12.3'), cl.indexOf('## v0.12.2'));
  assert.deepEqual(sec.match(/^.*Design-layer action.*$/gim), ['Design-layer action: none']);
  const { designActions } = await import('../scripts/sync-core.mjs');
  assert.deepEqual(designActions({ fromVersion: '0.12.2', toVersion: '0.12.3', changelogText: cl, apiPairs: [] }), [], 'no blocking notice for the new section');
  const dec = rd('docs/DECISIONS.md');
  const d38 = dec.slice(dec.indexOf('### D38.'), dec.indexOf('### D37.'));
  for (const n of ['css-unchecked', 'native CSS nesting', '`@font-face`, `@keyframes`, `@page`', 'text-transform: none', 'CSS escapes', 'not a string literal', 'early `return`', 'non-ASCII names', 'expression-bodied arrow', 'object methods', 'first one wins', 'nested inside another route switch', 'unclosed block at the end of a file', '1000000 bytes', 'over 2000 characters']) assert.ok(d38.includes(n), n);
});
