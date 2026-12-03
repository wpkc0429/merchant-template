// Guard test (v0.11.1): an inline <script> or an on*= handler in the storefront public/index.html is an ERROR in a merchant repo too
// (before it was only a warning there, so an edit that added one passed CI and only the runtime CSP blocked it).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { TEMPLATE, tmp, cleanup, node, read, write, copyHeaderFiles } from './helpers.mjs';

after(cleanup);
const layers = (d) => node(['scripts/check-layers.mjs', '--check'], d);
const fresh = (asTemplate) => {
  const dir = tmp('mt-inline-');
  cpSync(path.join(TEMPLATE, 'public'), path.join(dir, 'public'), { recursive: true });
  mkdirSync(path.join(dir, 'scripts'));
  cpSync(path.join(TEMPLATE, 'scripts'), path.join(dir, 'scripts'), { recursive: true });
  copyHeaderFiles(dir);
  const tj = JSON.parse(readFileSync(path.join(TEMPLATE, 'template.json'), 'utf8')); tj.isTemplate = asTemplate;
  writeFileSync(path.join(dir, 'template.json'), JSON.stringify(tj));
  if (!asTemplate) write(dir, 'public/config.js', read(dir, 'public/config.js').replace('REPLACE_WITH_PLATFORM_API_BASE', 'https://api.example.com').replace('REPLACE_WITH_PUBLISHABLE_KEY', 'pk_test_1234567890'));
  const u = node(['scripts/check-layers.mjs', '--update'], dir);
  assert.equal(u.status, 0, u.out);
  return dir;
};
const BAD = ['<script>alert(1)</script>', '<script type="text/javascript">var a = 1;</script>', '<img src=x onerror=alert(1)>', '<body onload="a()">', '<a href="#" onclick="x()">y</a>'];

for (const asTemplate of [false, true]) {
  test(`inline script / on*= in index.html fails the guard (${asTemplate ? 'template' : 'merchant'} repo)`, () => {
    const d = fresh(asTemplate);
    const idx = read(d, 'public/index.html');
    assert.equal(layers(d).status, 0, 'the shipped index.html is clean');
    for (const extra of BAD) {
      write(d, 'public/index.html', idx.replace('</body>', extra + '\n</body>'));
      const r = layers(d);
      assert.equal(r.status, 1, extra + '\n' + r.out);
      assert.match(r.out, /inline <script> or an on\*= handler/, extra);
      assert.doesNotMatch(r.out, /^warning: public\/index\.html has an inline/m, 'it is an error, not a warning');
    }
    write(d, 'public/index.html', idx);
    assert.equal(layers(d).status, 0);
    // an external script and a commented-out script are fine
    write(d, 'public/index.html', idx.replace('</body>', '<script src="extra.js"></script><!-- <script>x()</script> -->\n</body>'));
    assert.equal(layers(d).status, 0, layers(d).out);
  });
}

test('a merchant repo still only gets a WARNING for leftover REPLACE_WITH_* placeholders in config.js', () => {
  const d = fresh(false);
  const cfg = read(d, 'public/config.js');
  write(d, 'public/config.js', readFileSync(path.join(TEMPLATE, 'public/config.js'), 'utf8'));
  const u = node(['scripts/check-layers.mjs', '--update'], d);
  const r = layers(d);
  assert.equal(r.status, 0, u.out + r.out);
  assert.match(r.out, /REPLACE_WITH_/);
  write(d, 'public/config.js', cfg);
});
