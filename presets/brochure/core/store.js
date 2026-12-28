// Content snapshot in KV. Pages are served from it; the API is only asked whether it changed.
//
//   v1:index                 { v, at, list_etag, docs: [entry...], pending: [...] }   see buildIndex() in pages.js
//   v1:doc:<key>:<version>   one document as the API returned it; never rewritten
//
// One run loads a few documents (CPU time per request is limited), writes each to KV as soon as it has it, and switches the
// index last. So an index never names a document that was not stored, and an aborted run loses nothing it had stored.
// Every run follows the platform's list: what is no longer listed goes at once, whatever else fails. A listed document that
// could not be loaded keeps its old version, or waits in `pending`; list_etag stays empty until all are there.
// Changing the format needs a new prefix (v2:), never a new meaning.
import { KEY, buildIndex, summarise, validDoc } from './pages.js';

const INDEX = 'v1:index';
const CHECK_EVERY = 60_000;    // per Worker instance, plus up to a quarter so that instances do not ask together
const CONTINUE_AFTER = 10_000; // the next run while documents are still to be loaded
const WAIT = 1_500;            // how long a visitor waits for a run; it goes on in the background
const FETCH_TIMEOUT = 5_000;
const MAX_LOAD = 8;            // documents per run
const MAX_CHARS = 100_000;     // and characters: no further document is started once this many were read
const MAX_LOOKUPS = 10;        // documents fetched for a visitor per CHECK_EVERY
const RETRY_DOC = 600_000;     // a document that failed
const WRITE_PAUSE = 300_000;   // after KV refused a write; doubled each time, up to 8 times as long
const MAX_DOCS = 1_000;
const KEPT_DOCS = 20;

const docKey = (key, version) => `v1:doc:${key}:${version}`;
const parse = (text) => { try { return JSON.parse(text); } catch { return null; } };
const validIndex = (x) => (x?.v === 1 && Number.isFinite(x.at) && Array.isArray(x.docs) && x.docs.every((d) => KEY.test(d?.key) && typeof d.path === 'string') && Array.isArray(x.pending) ? x : null);
const sameContent = (a, b) => a && b && a.list_etag === b.list_etag && JSON.stringify([a.docs, a.pending]) === JSON.stringify([b.docs, b.pending]);

const TAG = /^"?([A-Za-z0-9_-]{1,64})"?$/;
// The ETag of a document's own response. A paywalled document has none: the list has a version_tag for it, which also changes with its
// noindex. A platform without that field: the time of the last publish has to do.
const versionOf = (d) => (d.etag ?? '').replaceAll('"', '') || `~${TAG.exec(d.version_tag ?? '')?.[1] ?? (Date.parse(d.published_at) || 0)}`;
const isPaywalled = (version) => version[0] === '~';

/** The rows of GET /site/content, or null when any part has the wrong shape: a damaged list must not unpublish a page. */
function validList(data) {
  const rows = data?.documents;
  if (!Array.isArray(rows) || rows.length > MAX_DOCS) return null;
  return rows.every((d) => typeof d?.key === 'string' && KEY.test(d.key) && typeof d.type_key === 'string' && typeof d.etag === 'string' && /^(?:|"?[A-Za-z0-9_-]{1,64}"?)$/.test(d.etag)) ? rows : null;
}

export function createStore({ api, seed, now = Date.now, random = Math.random, log = console.warn }) {
  const warn = (event, reason) => log(JSON.stringify({ event, reason: String(reason) }));
  const seedDocs = (Array.isArray(seed?.documents) ? seed.documents : []).filter(validDoc);
  // `seed: true` says that this is not a snapshot: nobody knows what is published.
  const seedIndex = buildIndex(seedDocs, new Map(seedDocs.map((d) => [d.key, summarise(d, 'seed')])), { v: 1, at: 0, list_etag: '', seed: true });
  const offIndex = { ...seedIndex, off: true }; // the platform says 404: content is switched off, so nothing is published
  // Memory of this Worker instance: published content only.
  const mem = { index: null, next: -Infinity, apiOk: true, off: false, docs: new Map(), failed: new Map(), lookups: 0, lookupsFrom: -Infinity, writeAfter: -Infinity, writePause: WRITE_PAUSE };

  function remember(id, doc) {
    mem.docs.delete(id);
    mem.docs.set(id, doc);
    if (mem.docs.size > KEPT_DOCS) mem.docs.delete(mem.docs.keys().next().value);
  }

  async function write(kv, key, value) {
    try { await kv.put(key, value); mem.writePause = WRITE_PAUSE; return true; } catch (e) {
      warn('kv_write_failed', e?.message);
      mem.writeAfter = now() + mem.writePause;
      mem.writePause = Math.min(mem.writePause * 2, WRITE_PAUSE * 8);
      return false;
    }
  }

  /** One document from the API: { doc, text, version } or null. */
  async function fetchDoc(key, version, timeout) {
    const r = await api.doc(key, timeout);
    const doc = r.ok && validDoc(r.data);
    if (doc && doc.key === key) {
      // The version really received. When it is not the listed one (published in between, or an old copy from a cache), the
      // entry keeps differing from the list and is loaded again in the next run.
      return { doc, text: r.text, version: isPaywalled(version) ? version : r.etag || versionOf({ published_at: doc.published_at }) };
    }
    warn('content_document_failed', `${key} ${r.reason ?? r.status}`);
    if (r.status === 0 || r.status === 429) mem.apiOk = false; // the API itself, not this document
    else {
      if (mem.failed.size > 200) mem.failed.clear();
      mem.failed.set(docKey(key, version), now() + RETRY_DOC);
    }
    return null;
  }
  const failedLately = (id) => mem.failed.get(id) > now();

  /** A document a visitor is waiting for. Limited per instance, so that visitors cannot become a flood of API requests. */
  async function fetchForVisitor(key, version) {
    if (now() - mem.lookupsFrom >= CHECK_EVERY) { mem.lookupsFrom = now(); mem.lookups = 0; }
    if (!mem.apiOk || failedLately(docKey(key, version)) || mem.lookups >= MAX_LOOKUPS) return null;
    mem.lookups++;
    return fetchDoc(key, version, WAIT);
  }

  /** One run. `kv` is null while KV cannot be used; then memory is all there is. `base` is the index in KV.
      Sets mem.index and mem.next. */
  async function refresh(kv, base) {
    const at = now(), from = kv ? base : mem.index;
    const r = await api.list(from?.list_etag, FETCH_TIMEOUT);
    mem.apiOk = r.ok || r.status === 304;
    if (r.status) mem.off = r.status === 404;
    if (r.status === 304) { mem.index = from; return; }
    const rows = r.ok && validList(r.data);
    if (!rows) { warn('content_check_failed', r.reason ?? r.status); return; }

    const inKv = new Map((kv && base ? base.docs : []).map((e) => [e.key, e]));
    const inMemory = new Map((mem.index?.docs ?? []).map((e) => [e.key, e]));
    const stored = new Map(), shown = new Map(), todo = [];
    for (const row of rows) {
      const version = versionOf(row), a = inKv.get(row.key), b = inMemory.get(row.key);
      // An old version may stay until the new one is loaded, but not the full text of what is now behind a paywall.
      const usable = (e) => e && (e.version === version || !isPaywalled(version) || isPaywalled(e.version));
      if (usable(a)) stored.set(row.key, a);
      const best = [b, a].find((e) => e?.version === version) ?? [b, a].find(usable);
      if (best) shown.set(row.key, best);
      if ((kv ? a : best)?.version !== version) todo.push({ key: row.key, version, id: docKey(row.key, version), known: Boolean(best), time: Date.parse(row.published_at) || 0 });
    }
    // Changes to what visitors already see first, then the newest.
    todo.sort((x, y) => y.known - x.known || y.time - x.time);

    const make = (found) => buildIndex(rows, found, { v: 1, at, list_etag: rows.every((row) => found.get(row.key)?.version === versionOf(row)) ? r.etag : '' });
    const show = () => { const index = make(shown); if (!sameContent(index, mem.index)) mem.index = index; };
    show(); // what is no longer listed is gone from here on

    let loaded = 0, chars = 0, writable = Boolean(kv), more = false;
    for (const { key, version, id } of todo) {
      if (failedLately(id)) continue;
      if (loaded >= MAX_LOAD || chars >= MAX_CHARS || !mem.apiOk || (kv && !writable)) { more = true; break; }
      loaded++;
      const text = kv && await kv.get(id).catch(() => null); // left by a run that was cut off
      const left = text && validDoc(parse(text));
      const got = left ? { doc: left, text, version } : await fetchDoc(key, version, FETCH_TIMEOUT);
      if (!got) continue;
      chars += got.text.length;
      const entry = summarise(got.doc, got.version);
      shown.set(key, entry);
      remember(docKey(key, got.version), got.doc);
      if (left || (kv && (writable = await write(kv, docKey(key, got.version), got.text)))) stored.set(key, entry);
    }

    show();
    if (more && mem.apiOk && loaded) mem.next = now() + CONTINUE_AFTER * (1 + random() / 4);
    if (!writable) return;

    const forKv = make(stored);
    if (sameContent(forKv, base)) return;
    const current = validIndex(parse(await kv.get(INDEX)));
    // Another instance was faster with the same content, or a run that started later has already finished.
    if (current && (current.at > at || sameContent(forKv, current))) return;
    await write(kv, INDEX, JSON.stringify(forKv));
  }

  const nothing = () => (mem.off ? offIndex : seedIndex);

  return {
    /** The index to answer from. `seed: true` when no snapshot could be read or made: what is published is not known, unless
        `off: true` says that the platform publishes nothing. Never throws and never waits longer
        than WAIT for the platform. */
    async index(kv, ctx) {
      if (now() < mem.next && mem.index) return mem.index;
      let base = null, readable = true;
      try { base = validIndex(parse(await kv.get(INDEX))); } catch (e) { readable = false; warn('kv_read_failed', e?.message); }
      if (base && !(mem.index?.at > base.at)) mem.index = base;
      if (now() < mem.next) return mem.index ?? nothing();
      mem.next = now() + CHECK_EVERY * (1 + random() / 4);

      let ready;
      const done = new Promise((resolve) => { ready = resolve; });
      const timer = setTimeout(ready, WAIT);
      ctx.waitUntil((async () => {
        try { await refresh(readable && now() >= mem.writeAfter ? kv : null, base); } catch (e) { warn('snapshot_update_failed', e?.message); } finally { clearTimeout(timer); ready(); }
      })());
      await done;
      return mem.index ?? nothing();
    },

    /** The document behind an index entry, or null when it is nowhere to be found right now. */
    async doc(kv, entry, ctx) {
      if (entry.version === 'seed') return seedDocs.find((d) => d.key === entry.key) ?? null;
      const id = docKey(entry.key, entry.version);
      if (mem.docs.has(id)) return mem.docs.get(id);
      let doc = null;
      try { doc = validDoc(parse(await kv.get(id))); } catch (e) { warn('kv_read_failed', e?.message); }
      if (!doc) {
        const got = await fetchForVisitor(entry.key, entry.version);
        if (got?.version !== entry.version) return got?.doc ?? null;
        doc = got.doc;
        if (now() >= mem.writeAfter) ctx.waitUntil(write(kv, id, got.text));
      }
      remember(id, doc);
      return doc;
    },

    /** A published document that no run has loaded yet (an entry of `pending`), or null. */
    async lookup({ key }) {
      const id = `pending:${key}`;
      if (!mem.docs.has(id)) {
        const got = await fetchForVisitor(key, '');
        if (!got) return null;
        remember(id, got.doc);
      }
      return mem.docs.get(id);
    },
  };
}
