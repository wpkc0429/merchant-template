// D28: storefront network scan (scripts/check-layers.mjs, step 5f): escape decoding as JavaScript does it, parenthesised literal
// concatenations joined, `this` a global receiver. Template-only.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { cleanup, node, read, write, makeMerchant } from './helpers.mjs';

after(cleanup);
const layers = (d) => node(['scripts/check-layers.mjs', '--check'], d);
const scanMerchant = () => makeMerchant({ apiBase: 'https://api.shop.example.test', imageOrigin: 'https://img.shop.example.test' }).dir;
const withApp = (d, snippet) => { const orig = read(d, 'public/app.js'); write(d, 'public/app.js', orig + '\n' + snippet + '\n'); const r = layers(d); write(d, 'public/app.js', orig); return r; };

const R = String.raw;
const BS = '\\';

test('storefront scan (D28): escapes decoded as JavaScript does, parenthesised literal concatenations joined, `this` a global receiver: bypass fixtures are refused, valid programs still pass', () => {
  const d = scanMerchant();
  const bad = [
    // any other escaped letter stands for itself; a line continuation is nothing
    R`self['sendB\eacon'](u);`,
    R`self["\s\e` + 'n' + R`\d\B\e\a\c\o` + 'n' + R`"](u);`,
    'self[`send' + BS + 'Beacon`](u);',
    "self['send" + BS + "\nBeacon'](u);",
    "self['send" + BS + "\r\nBeacon'](u);",
    "self['send" + BS + " Beacon'](u);",
    "self['send" + BS + "\rBeacon'](u);",
    R`self['\W\e\b\S\o\c\k\e\t'] && new self['W\ebSocket'](u);`,
    R`Reflect.get(self, 'sendBe\acon')(u);`,
    R`self['sen\d\B\e\a\c\o` + 'n' + R`'](u);`,
    R`self['\8\9'] = 1; self['send\Beacon'](u);`,
    // \u{...} with more than six digits (leading zeros)
    R`self['\u{0000073}endBeacon'](u);`,
    R`self['\u{00000000000000000000073}endBeacon'](u);`,
    R`self['\u{0000000000000000000000000000000000000000000000000000073}endBeacon'](u);`,
    R`navigator.\u{0000073}endBeacon(u);`,
    R`navigator.\u{000000000000000073}endBeacon(u);`,
    R`new \u{0000000057}ebSocket(u);`,
    // parenthesised literals are joined
    R`self[('send')+('Beacon')](u);`,
    R`self[('send'+'Beacon')](u);`,
    R`self[(('send'))+'Beacon'](u);`,
    R`self[ ( 'send' ) + ( "Beacon" ) ](u);`,
    R`self[('se'+'nd')+('Be'+'acon')](u);`,
    R`self['send'+('Beacon')](u);`,
    'self[(`send`)+(\'Beacon\')](u);',
    R`self[0 ? 1 : ('send')+('Beacon')](u);`,
    R`Reflect.get(self, ('send') + ('Beacon'))(u);`,
    R`self[('send') + 'Beacon'](u);`,
    R`self[('sen\d')+('Beacon')](u);`,
    R`self[('sendBeacon')](u);`,
    R`(async () => { self[await ('send')+('Beacon')](u); })();`,
    R`(async () => { self[await('send')+'Beacon'](u); })();`,
    // `this` at the top level of a script is the global object (a bare sloppy call too; refused in a class as well)
    R`this.sendBeacon(u);`,
    R`this?.sendBeacon(u);`,
    R`(this).sendBeacon(u);`,
    R`new this.WebSocket(u);`,
    'this\n  .sendBeacon(u);',
    R`const { sendBeacon: s } = this; s(u);`,
    R`const { 'sendBeacon': s } = this; s(u);`,
    R`this['sendBeacon'](u);`,
    R`const f = () => this.sendBeacon(u); f();`,
    R`class K { m() { this.sendBeacon(u); } } new K().m();`
  ];
  for (const code of bad) { const r = withApp(d, code); assert.equal(r.status, 1, code + '\n' + r.out); }
  const good = [
    R`const a = 'f\etch is a word'; const b = 'sendB\eacon is a word, not a value to look up';`,
    "const c = 'one" + BS + "\ntwo'; const e = ('x') + ('y'); const f = Math.max(('1') + ('2'), 3);",
    R`const m = '\u{0000000000041}' + '\u{41}' + '\t' + '\f' + '\b' + '\v' + '\0';`,
    R`const g = (a) => a; const h = g('a') + 'b'; const i = [('a')]; const j = i[0] + ('z');`,
    R`class K { constructor() { this.items = []; this.sendBeaconCount = 0; } count() { return this.sendBeaconCount + this.items.length; } }`,
    R`const o = { sendBeacon: 1 }; const n = o.sendBeacon + (o['x'] || 0);`,
    R`const t = 'sendBeacons'.length + ('Beacon').length;`,
    R`var o = { this: { sendBeacon: 1 } }; const n = o.this.sendBeacon + o?.this.sendBeacon;`,
    R`function F() { this.a = 1; this.b = this.a + 1; } new F();`
  ];
  for (const code of good) { const r = withApp(d, code); assert.equal(r.status, 0, code + '\n' + r.out); }
  { // a line continuation inside a literal keeps the reported line numbers true
    const orig = read(d, 'public/app.js'), before = orig.split('\n').length;
    try {
      write(d, 'public/app.js', orig + '\nvar s = "a' + BS + '\nb";\nx.click();\n');
      const r = layers(d);
      assert.equal(r.status, 1);
      assert.match(r.out, new RegExp(`app\\.js:${before + 3}: forbidden in design layer: programmatic click`), r.out);
    } finally { write(d, 'public/app.js', orig); }
  }
});

test('storefront scan (D28): mutation tests - each rule is needed: without it the bypass fixtures pass', () => {
  const d = scanMerchant();
  const file = 'scripts/check-layers.mjs', orig = read(d, file);
  const mutations = [
    ['other escaped letters', "if (!e && d !== 'u' && d !== 'x') {", 'if (false) {', [R`self['sendB\eacon'](u);`, R`self['\W\e\b\S\o\c\k\e\t'] && new self['W\ebSocket'](u);`]],
    ['line continuation', 'if (LT(d)) { // D28', 'if (false) { // D28', ["self['send" + BS + "\nBeacon'](u);", "self['send" + BS + "\r\nBeacon'](u);"]],
    ['leading zeros in the u-brace escape', '\\{([0-9a-fA-F]+)\\})/y', '\\{([0-9a-fA-F]{1,6})\\})/y', [R`self['\u{0000073}endBeacon'](u);`, R`navigator.\u{0000073}endBeacon(u);`, R`new \u{0000000057}ebSocket(u);`]],
    ['parenthesised concatenation', 'let next = text.replace(groupRe,', 'let next = text.replace(/(?!)/g,', [R`self[('send')+('Beacon')](u);`, R`self['send'+('Beacon')](u);`, R`self[(('send'))+'Beacon'](u);`]],
    ['this as a receiver', "'navigator', 'this']);", "'navigator']);", [R`this.sendBeacon(u);`, R`(this).sendBeacon(u);`, R`const { sendBeacon: s } = this; s(u);`]]
  ];
  try {
    for (const [name, from, to, codes] of mutations) {
      assert.ok(orig.includes(from), name + ': mutation anchor present');
      write(d, file, orig.replace(from, to));
      for (const code of codes) { const r = withApp(d, code); assert.equal(r.status, 0, `${name}: the mutated guard lets this through, so the test needs the rule: ${code}\n${r.out}`); }
    }
  } finally { write(d, file, orig); }
  for (const [name, , , codes] of mutations) for (const code of codes) assert.equal(withApp(d, code).status, 1, `${name}: restored guard refuses ${code}`);
});

test('storefront scan (D28): the admin scan (admin/scripts/lib/design-scan.mjs) needs no change: the same four gaps are refused there', async () => {
  const { scanCode } = await import('../admin/scripts/lib/design-scan.mjs');
  const B = String.fromCharCode(92);
  for (const code of ["self['f" + B + "etch'](u);", "self['fe" + B + "\ntch'](u);", "self['" + B + "u{0000000000066}etch'](u);", "self[('fe')+('tch')](u);", "this.fetch(u);"]) {
    assert.ok(scanCode(code, 'design/views/x.js').length > 0, code);
  }
});
