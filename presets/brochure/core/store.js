// Content snapshot in KV. Pages are served from it; the API is only asked whether it changed.
//
//   v1:index             { v, at, list_etag, docs: [entry...] }   see summarise() in pages.js
//   v1:doc:<key>:<etag>  one document as the API returned it; never rewritten
//
// Documents are written first and the index last, so an index never names a document that was not stored. A run that
// fails at any point leaves the old index in place. Changing the format needs a new prefix (v2:), never a new meaning.
import { KEY, summarise, validDoc } from './pages.js';

const INDEX = 'v1:index';
const CHECK_EVERY = 60_000;   // per Worker instance
const WAIT = 1_500;           // how long a visitor waits for the check
const FETCH_TIMEOUT = 5_000;  // the check itself goes on in the background
const MAX_FETCH = 40;         // documents per run; the rest follow in the next run
const MAX_DOCS = 1_000;
const KEPT_DOCS = 20;

const bare = (etag) => etag.replaceAll('"', '');
const docKey = (key, etag) => `v1:doc:${key}:${etag}`;
const validIndex = (x) => (x?.v === 1 && Number.isFinite(x.at) && Array.isArray(x.docs) && x.docs.every((d) => KEY.test(d?.key)) ? x : null);

async function hash(text) {
  const sum = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(sum, 0, 8)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** The rows of GET /site/content, or null when any part has the wrong shape: a damaged list must not unpublish a page. */
function validList(data) {
  const rows = data?.documents;
  if (!Array.isArray(rows) || rows.length > MAX_DOCS) return null;
  return rows.every((d) => typeof d?.key === 'string' && KEY.test(d.key) && typeof d.type_key === 'string' && /^(?:|"?[A-Za-z0-9_-]{1,64}"?)$/.test(d.etag)) ? rows : null;
}

export function createStore({ api, seed, now = Date.now, log = console.warn }) {
  const warn = (event, reason) => log(JSON.stringify({ event, reason: String(reason) }));
  const seedDocs = (Array.isArray(seed?.documents) ? seed.documents : []).filter(validDoc);
  const seedIndex = { v: 1, at: 0, list_etag: '', docs: seedDocs.map((d) => summarise(d, 'seed')) };
  // Memory of this Worker instance: published content only.
  const mem = { index: null, checked: -Infinity, apiOk: true, docs: new Map() };

  function remember(id, doc) {
    mem.docs.delete(id);
    mem.docs.set(id, doc);
    if (mem.docs.size > KEPT_DOCS) mem.docs.delete(mem.docs.keys().next().value);
  }

  async function fetchDoc(row, timeout) {
    const r = await api.doc(row.key, timeout);
    const doc = r.ok && validDoc(r.data);
    if (!doc || doc.key !== row.key) { warn('content_document_failed', `${row.key} ${r.reason ?? r.status}`); return null; }
    // The etag of what was really received. When it is not the one in the list (published in between, or an old copy from a
    // cache), the entry keeps differing from the list and is fetched again in the next run.
    return { doc, etag: r.etag || bare(row.etag) || await hash(r.text), text: r.text };
  }

  /** Compares the platform with `base`, the index in KV. Returns null when the run failed, else { index?, writes?, stored? }:
      `stored` means `index` is what KV already holds, and no index means the run is not complete yet. */
  async function refresh(kv, base) {
    const at = now();
    const r = await api.list(base?.list_etag, FETCH_TIMEOUT);
    mem.apiOk = r.ok || r.status === 304;
    if (r.status === 304) return { index: base, stored: true };
    const rows = r.ok && validList(r.data);
    if (!rows) { warn('content_check_failed', r.reason ?? r.status); return null; }

    const old = new Map((base?.docs ?? []).map((e) => [e.key, e]));
    const writes = [];
    let budget = MAX_FETCH;
    const entries = await Promise.all(rows.map(async (row) => {
      const etag = bare(row.etag);
      const known = old.get(row.key);
      if (etag && known?.etag === etag) return known;
      const id = docKey(row.key, etag);
      const stored = etag && validDoc(await kv.get(id, 'json')); // left by an earlier run that did not finish
      if (stored) return summarise(stored, etag);
      if (budget-- <= 0) return null;
      const got = await fetchDoc(row, FETCH_TIMEOUT);
      if (!got) return null;
      if (got.etag !== known?.etag) writes.push([docKey(row.key, got.etag), got.text]);
      remember(docKey(row.key, got.etag), got.doc);
      return summarise(got.doc, got.etag);
    }));
    if (entries.includes(null)) return { writes }; // incomplete: keep what was fetched, do not switch the index
    const exact = rows.every((row, i) => bare(row.etag) === entries[i].etag);
    const index = { v: 1, at, list_etag: exact ? r.etag : '', docs: entries };
    if (base && base.list_etag === index.list_etag && JSON.stringify(base.docs) === JSON.stringify(entries)) return { index: base, stored: true };
    return { index, writes };
  }

  async function save(kv, { index, writes, stored }) {
    if (stored) return;
    await Promise.all(writes.map(([k, v]) => kv.put(k, v)));
    if (!index) return;
    const current = validIndex(await kv.get(INDEX, 'json'));
    if (current && current.at > index.at) return; // a run that started later has already finished
    await kv.put(INDEX, JSON.stringify(index));
  }

  return {
    /** The published index. Never throws and never waits longer than WAIT for the platform. */
    async index(kv, ctx) {
      if (now() - mem.checked < CHECK_EVERY && mem.index) return mem.index;
      let base;
      try { base = validIndex(await kv.get(INDEX, 'json')); } catch (e) {
        warn('kv_read_failed', e?.message);
        return mem.index ?? seedIndex;
      }
      if (base && !(mem.index?.at > base.at)) mem.index = base;
      if (now() - mem.checked < CHECK_EVERY) return mem.index ?? seedIndex;
      mem.checked = now();

      let ready;
      const done = new Promise((resolve) => { ready = resolve; });
      const timer = setTimeout(ready, WAIT);
      ctx.waitUntil((async () => {
        try {
          const result = await refresh(kv, base);
          if (result?.index) mem.index = result.index;
          ready();
          if (result) await save(kv, result);
        } catch (e) { warn('snapshot_update_failed', e?.message); } finally { clearTimeout(timer); ready(); }
      })());
      await done;
      return mem.index ?? seedIndex;
    },

    /** The document behind an index entry, or null when it is nowhere to be found right now. */
    async doc(kv, entry, ctx) {
      if (entry.etag === 'seed') return seedDocs.find((d) => d.key === entry.key) ?? null;
      const id = docKey(entry.key, entry.etag);
      if (mem.docs.has(id)) return mem.docs.get(id);
      let doc = null;
      try { doc = validDoc(await kv.get(id, 'json')); } catch (e) { warn('kv_read_failed', e?.message); }
      if (!doc && mem.apiOk) {
        const got = await fetchDoc(entry, WAIT);
        doc = got?.doc ?? null;
        if (got?.etag === entry.etag) ctx.waitUntil(kv.put(id, got.text).catch((e) => warn('kv_write_failed', e?.message)));
        else {
          mem.apiOk = Boolean(got); // do not let every visitor wait for a platform that does not answer
          return doc;
        }
      }
      if (doc) remember(id, doc);
      return doc;
    },
  };
}
