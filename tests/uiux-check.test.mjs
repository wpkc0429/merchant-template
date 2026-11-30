// D34: the first automatic UIUX checks (scripts/check-uiux.mjs + scripts/uiux.config.json). Template-only.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { TEMPLATE, tmp, cleanup, node } from './helpers.mjs';
import { parseColor, ratio, readTokens, scanCss, run } from '../scripts/check-uiux.mjs';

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
