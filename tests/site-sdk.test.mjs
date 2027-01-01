// The SDK (sdk/) is built out of public/commerce/: after a change there it has to be built again. Its own tests run here too. Template-only.
import test from 'node:test'; import assert from 'node:assert/strict'; import { spawnSync } from 'node:child_process'; import path from 'node:path'; import { TEMPLATE } from './helpers.mjs';
const run = (...a) => { const r = spawnSync(process.execPath, a, { cwd: TEMPLATE, encoding: 'utf8', env: { ...process.env, NODE_TEST_CONTEXT: undefined } }); return { code: r.status, out: r.stdout + r.stderr }; };
test('sdk/dist is what the sources give (node sdk/build.mjs)', () => { const r = run('sdk/build.mjs', '--check'); assert.equal(r.code, 0, r.out); });
test('the tests of the SDK', () => { const r = run('--test', path.join('sdk', 'test', 'sdk.test.mjs')); assert.equal(r.code, 0, r.out.slice(-3000)); });
