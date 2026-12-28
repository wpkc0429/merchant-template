// The document editor of the admin (both design layers) and a document whose published copy has an older structure: publishing is
// offered, and what the platform refuses is said. The view runs on a stub of ctx; the core action is tested in admin/scripts/test-content.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { TEMPLATE } from './helpers.mjs';

async function open(layer, publish, key = 'home') {
  const view = (await import(pathToFileURL(path.join(TEMPLATE, 'admin', layer, 'views/content-document.js')))).default;
  const buttons = {}, toasts = [], marked = [], texts = [];
  const node = (...a) => { texts.push(...a.flat().filter((x) => typeof x === 'string')); return { append() {} }; };
  const doc = { key, title: '全站', rev: 4, isPublished: true, needsAttention: true, declared: true, schemaNode: {}, draft: { title: '新' } };
  const ctx = {
    route: { params: { key } }, t: (k) => k, can: () => true, alive: () => true, errorMessage: (e) => e.message, navigate() {},
    data: { getContentDocument: async () => ({ ...doc }) }, actions: { publishContentDocument: async (k, o) => { assert.deepEqual([k, o], [key, { rev: 4 }]); const r = await publish(); doc.needsAttention = false; return r; } },
    ui: {
      h: (tag, attrs, ...kids) => node(...kids), clear: (x) => x, pageHeader: node, card: node, badge: node, loading: node, errorState: node, showDialog() {}, busy: (b, fn) => fn(), toast: (...a) => toasts.push(a),
      button: (label, o) => { buttons[o['data-testid']] = o; return node(label); },
      contentForm: () => ({ el: node(), read: () => ({ title: '新' }), setErrors: (f) => { marked.push(f); return ['剩下的']; } }),
    },
  };
  await view({ append() {} }, ctx);
  return { toasts, marked, texts, buttons, button: () => buttons['content-publish'] };
}

for (const layer of ['design', 'design-defaults']) {
  test(`${layer}: the document all pages share can not be taken down or deleted (the platform refuses it); any other one can`, async () => {
    const seen = async (key) => Object.keys((await open(layer, async () => ({}), key)).buttons).filter((b) => /unpublish|delete/.test(b)).sort().join();
    assert.equal(await seen('home'), 'content-delete,content-unpublish');
    assert.equal(await seen('global'), '');
  });
  test(`${layer}: a document that needs attention can be published, and then needs none`, async () => {
    const s = await open(layer, async () => ({ ok: true }));
    assert.ok(!s.button().disabled);
    assert.ok(s.texts.includes('content.banner.attention'));
    s.texts.length = 0;
    await s.button().onClick({});
    assert.deepEqual(s.toasts, [['content.published']]);
    assert.ok(!s.texts.includes('content.banner.attention'));
  });
  test(`${layer}: a draft the platform refuses: the message, and the fields`, async () => {
    const s = await open(layer, async () => { throw Object.assign(new Error('還沒有發佈'), { kind: 'invalid', fields: { '/title': 'x' } }); });
    await s.button().onClick({});
    assert.deepEqual([s.toasts, s.marked], [[['還沒有發佈 剩下的', 'error']], [{ '/title': 'x' }]]);
  });
}
