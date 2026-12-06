// SPDX-License-Identifier: AGPL-3.0-or-later
// The page's back end, in a module worker: saved areas (OPFS), downloads from the bundle, the decoded
// tiles and the query engine. The page sends {id, cmd, args}; the worker answers {id, ok, result | error}
// and may send {id, progress} in between. {cmd: 'cancel'} stops a running download.

import { Bundle, BundleReplaced, urlSource, blobSource, bytesSource, unsealChunk } from './bundle.js';
import { coverage, isPlanet } from './coverage.js';
import { TileStore } from './store.js';
import { Geocoder } from './geocode.js';
import { Places } from './places.js';
import { Engine, Unsupported } from './engine.js';
import { NO_WAYNODE_IDS_FILE } from './errors.js';
import { expand } from './turbo.js';
import { render } from './render.js';
import * as lib from './library.js';
import { tileIndex } from './spatial.js';
import { summarize } from './set-summary.js';
import { findHints } from './hints.js';

const PARALLEL = 6;
const PROGRESS_MS = 200;      // how often a download reports the bytes arriving
let cur = null;                 // { meta, bundle, store, engine }

/** An engine over a library's tiles, with the bundle's release time as Overpass's timestamp_osm_base; an
 *  imported file's way-node-ID messages say how to make the file again, since it can't be loaded again. */
function openEngine(store, meta) {
  const engine = new Engine(store);
  if (meta?.timestamp) engine.dataTime = new Date(meta.timestamp).toISOString().replace(/\.\d{3}Z$/, 'Z');
  if (meta?.source?.kind === 'file') engine.noWayNodeIds = NO_WAYNODE_IDS_FILE;
  return engine;
}
const remotes = new Map();      // url -> Promise<Bundle> (opened once per session)
const checkedAt = new Map();    // url -> when its header was last read (each read from byte 0 counts as a download)
const RECHECK_MS = 60_000;      // estimate, then create a moment later: one header read, not two
let cancelled = false;

const post = (m) => self.postMessage(m);
let inFlight = 0;               // commands started and not finished: more than one while a download awaits its tiles

self.onmessage = async (ev) => {
  const { id, cmd, args = {} } = ev.data;
  if (cmd === 'cancel') { cancelled = true; return; }
  const progress = (p) => post({ id, progress: p });
  inFlight++;
  try {
    const result = await COMMANDS[cmd](args, progress);
    post({ id, ok: true, result });
    if (cur) prewarm(cur.store);
  } catch (e) {
    console.error(e);
    if (e instanceof RangeError && /call stack/i.test(e.message)) e.message = 'The query is nested too deeply.';
    post({ id, ok: false, error: e.message || String(e), kind: e.kind ?? (e instanceof Unsupported ? 'unsupported' : e instanceof SyntaxError ? 'syntax' : 'error'), extra: e.extra });
  } finally { inFlight--; }
};

/** Builds the ID index and each tile's grid between messages, so the first query doesn't wait for them
 *  (about 2 ms per tile). A query that comes first builds what it needs itself. */
let warmGen = 0;
function prewarm(store) {
  const gen = ++warmGen;
  let k = -1;
  const step = () => {
    if (gen !== warmGen || cur?.store !== store) return;
    if (k < 0) store.index();
    else if (k < store.slots.length) tileIndex(store.slots[k]);
    else return;
    k++;
    setTimeout(step, 0);
  };
  setTimeout(step, 0);
}

/**
 * The bundle at `url`, its head read once per session. `check` first reads its 64-byte header again: if the file
 * was replaced since (BundleReplaced), the new one is opened. A replacement while the head is being read is
 * retried once.
 */
async function remote(url, { check = false } = {}) {
  if (check && remotes.has(url) && !(Date.now() - (checkedAt.get(url) ?? 0) < RECHECK_MS)) {
    try { await (await remotes.get(url)).source.read(0, 64); checkedAt.set(url, Date.now()); }
    catch (e) { if (!(e instanceof BundleReplaced)) throw e; remotes.delete(url); }
  }
  if (!remotes.has(url)) {
    const p = Bundle.open(urlSource(url)).catch(e => e instanceof BundleReplaced ? Bundle.open(urlSource(url)) : Promise.reject(e));
    p.then(() => checkedAt.set(url, Date.now()), () => { remotes.delete(url); checkedAt.delete(url); });
    remotes.set(url, p);
  }
  return remotes.get(url);
}
const REPLACED = 'New data came out during the download. Click Load this area again.';

function info() {
  if (!cur) return null;
  const m = cur.meta, b = cur.bundle;
  return {
    id: m.id, name: m.name, source: m.source, revision: m.revision, timestamp: m.timestamp, wayNodeIds: m.wayNodeIds,
    tiles: Object.keys(m.tiles).length, bytes: lib.librarySize(m), features: cur.store.featureCount,
    boxes: m.boxes, coverage: coverage(b, m.tiles, m.boxes, isPlanet(m.source)), canLoad: m.source.kind === 'url',
  };
}

async function openMeta(meta, progress) {
  const bundle = await Bundle.open(bytesSource(await lib.readHead(meta), meta.id));
  bundle.rawReader = (tip) => lib.readTileBlob(meta, tip);
  const store = new TileStore(bundle);
  const tips = Object.keys(meta.tiles).map(Number);
  let done = 0;
  for (const tip of tips) {
    const t = bundle.byTip.get(tip);
    store.addTile(t, await bundle.readTile(tip));
    progress?.({ phase: 'open', done: ++done, total: tips.length });
  }
  cur = { meta, bundle, store, engine: openEngine(store, meta) };
  return info();
}

/** Downloads tiles into a library folder and decodes them into `store`, PARALLEL at a time. A tile with `from`
 *  (a saved area of the same bundle release) is copied from that area's folder instead. `progress` hears the counts
 *  at once, then at most every PROGRESS_MS while bytes arrive, and after each tile: a tile's bytes count when it's
 *  downloaded, `done` once it's saved. */
async function download(src, tiles, meta, guid, store, record, progress) {
  let next = 0, done = 0, bytes = 0, failed = false;    // one failed tile stops the others
  let arriving = 0, lastReport = 0;                      // bytes of tiles still downloading
  const total = tiles.length, totalBytes = tiles.reduce((a, t) => a + t.size, 0);
  const t0 = performance.now();
  const report = (now = performance.now()) => {
    lastReport = now;
    progress({ phase: 'download', done, total, bytes: bytes + arriving, totalBytes, elapsed: (now - t0) / 1000 });
  };
  const arrived = (n) => {                               // a few times a second while bytes arrive
    arriving += n;
    const now = performance.now();
    if (now - lastReport >= PROGRESS_MS) report(now);
  };
  cancelled = false;
  report();                                              // the counts at once, before any bytes arrive
  const worker = async () => {
    while (next < tiles.length && !cancelled && !failed) {
      const t = tiles[next++];
      let got = 0;
      try {
        const raw = t.from ? await lib.readTileBlob(t.from, t.tip) : await src.readRaw(t.tip, (n) => { got += n; arrived(n); });
        arriving -= got; bytes += raw.length;            // downloaded; `done` counts it once it's saved
        if (cancelled || failed) return;
        await lib.saveTileBlob(meta, t.tip, raw, guid);
        store.addTile(store.bundle.byTip.get(t.tip), await unsealChunk(raw));
        record(t.tip, raw.length);
        done++;
      } catch (e) {
        failed = true;
        throw e instanceof BundleReplaced ? Object.assign(new Error(REPLACED), { kind: 'replaced' }) : e;
      }
      report();
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL, tiles.length) }, worker));
  return !cancelled;
}

function addBox(boxes, box) {
  const inside = (a, b) => a[0] >= b[0] && a[1] >= b[1] && a[2] <= b[2] && a[3] <= b[3];
  if (boxes.some(b => inside(box, b))) return boxes;
  return [...boxes.filter(b => !inside(b, box)), box];
}

const wsen = ([s, w, n, e]) => [w, s, e, n];

/**
 * What loading a box ([w, s, e, n]) into a saved area (`meta`; null for a new one) takes, with the saved areas
 * `others` merged into it. An area of another release than the bundle's (stale) comes again in full: tiles of two
 * releases can't be mixed. A tile an area of this release holds is copied from it, not fetched. Returns { stale,
 * boxes, want: [{ tip, size, from? }], tiles, bytes (to fetch), copies, copyBytes, total (the area after) }.
 */
function planLoad(src, meta, box, others = []) {
  const guid = src.header.guid, stale = !!meta && meta.guid !== guid;
  let boxes = meta?.boxes ?? [];
  for (const o of others) for (const b of o.boxes) boxes = addBox(boxes, b);
  boxes = addBox(boxes, box);
  const have = meta && !stale ? meta.tiles : {}, want = new Map();
  const add = (tip, size, from) => { if (size && !(tip in have) && !want.has(tip)) want.set(tip, { tip, size, from }); };
  for (const o of others) if (o.guid === guid) for (const [tip, size] of Object.entries(o.tiles)) add(Number(tip), size, o);
  for (const b of stale ? boxes : [box, ...others.flatMap(o => o.boxes)]) for (const t of src.tilesForBox(...b)) add(t.tip, t.size);
  const list = [...want.values()], sum = (l) => l.reduce((a, t) => a + t.size, 0);
  const fetched = list.filter(t => !t.from), copied = list.filter(t => t.from);
  return { stale, boxes, want: list, tiles: fetched.length, bytes: sum(fetched), copies: copied.length, copyBytes: sum(copied),
           total: (meta && !stale ? savedBytes(meta) : 0) + sum(list) };
}

/** The saved areas (IDs, from the page) to merge into `meta`: those that are still there and from the same bundle. */
async function mergeable(ids, meta, url) {
  const out = [];
  for (const id of ids ?? []) {
    if (id === meta?.id || out.some(o => o.id === id)) continue;
    try {
      const o = await lib.readMeta(id);
      if (o.source?.kind === 'url' && o.source.url === url) out.push(o);
    } catch { /* deleted meanwhile, or unreadable: left alone */ }
  }
  return out;
}

/** After a merge is complete: the merged areas go. Returns their IDs and names. */
async function dropMerged(others) {
  for (const o of others) await lib.deleteLibrary(o.id);
  return others.map(o => ({ id: o.id, name: o.name }));
}
// What one saved area may hold (compressed tiles): decoded, it takes about 5 times that in this tab's memory,
// and a zoomed-out view would otherwise ask for the whole planet (57 GB).
const MAX_AREA_BYTES = 300e6;
// The largest result the page takes: its text, the elements and the map's copy come to about 9 times this.
const MAX_RESULT_BYTES = 100e6;
const SET_SHOWN_MAX = 10_000;   // elements of a statement's set sent to the page: enough to see, quick to draw
const AREA_OUTLINES_MAX = 200;  // areas of a set drawn by their outlines (a boundary's outline can be large)
const LIVE_TIMEOUT_S = 2;       // the editor's counts while typing: a run stops after this, keeping the counts so far
const HINT_SECONDS = 1.5;       // for counting near variants of the query's statements (hints.js), after a run that
                                // took less than half of it; fewer hints when it runs out
/** The hints for a query that ran in `ms`, or none when it took too long to look. */
const hintsAfter = (engine, query, ms) => (ms < HINT_SECONDS * 500 ? findHints(engine, query, HINT_SECONDS) : []);
let runs = 0;                   // queries run: a set asked for by an older run's number is gone
const SUGGEST_LIMIT = 10;
/** The names in the open saved area, or null without one; listed once, until its data changes. */
const places = () => cur && (cur.places ??= new Places(cur.engine, cur.meta));
/** Features per key (key = null) or per value of one key, over all tiles of a store: tag tables are shared, so
 *  each table is counted once with the number of features that use it. */
function countTags(store, key) {
  const counts = new Map();
  for (const t of store.slots) {
    const perTable = new Int32Array(t.tagOff.length - 1);
    for (let i = 0; i < t.n; i++) perTable[t.tagTab[i]]++;
    for (let tab = 0; tab < perTable.length; tab++) {
      if (!perTable[tab]) continue;
      for (let k = 2 * t.tagOff[tab], end = 2 * t.tagOff[tab + 1]; k < end; k += 2) {
        const name = t.strs[t.tagKV[k]];
        if (key === null) counts.set(name, (counts.get(name) ?? 0) + perTable[tab]);
        else if (name === key) { const v = t.strs[t.tagKV[k + 1]]; counts.set(v, (counts.get(v) ?? 0) + perTable[tab]); }
      }
    }
  }
  return counts;
}
const savedBytes = (meta) => Object.values(meta.tiles).reduce((a, n) => a + n, 0);
function tooLarge(total) {
  return new Error(`The saved area would be ${fmtMB(total)}, over the ${fmtMB(MAX_AREA_BYTES)} limit. Zoom in, or use a new saved area.`);
}
const fmtMB = (n) => `${Math.round(n / 1e6).toLocaleString('en')} MB`;

/**
 * A name for a newly loaded area, from the place nodes in the data: "Neighbourhood, City" for a small
 * area, the city or town for a large one, else the coordinates. box = [w, s, e, n].
 */
function placeName(box) {
  const [w, s, e, n] = box, cx = (w + e) / 2, cy = (s + n) / 2, k = Math.cos(cy * Math.PI / 180);
  const km = (lat, lon) => Math.hypot((lon - cx) * 111.32 * k, (lat - cy) * 111.32);
  const widthKm = Math.max((e - w) * 111.32 * k, (n - s) * 111.32);
  const m = 0.15;                                    // also look a little beyond the box for the town
  let els = [];
  try { els = cur.engine.run(`[out:json];node[place][name](${s - m},${w - m},${n + m},${e + m});out;`).elements; } catch { /* none */ }
  const inBox = (el) => el.lat >= s && el.lat <= n && el.lon >= w && el.lon <= e;
  // nearest first, but places inside the box before those just outside it
  const nearest = (list) => list.sort((a, b) => (inBox(b) - inBox(a)) || km(a.lat, a.lon) - km(b.lat, b.lon))[0];
  // the city if one is within 12 km (a suburb belongs to its city, not to the nearer town), else a town
  const big = nearest(els.filter(el => el.tags.place === 'city' && km(el.lat, el.lon) < 12)) ||
    nearest(els.filter(el => ['city', 'town'].includes(el.tags.place) && km(el.lat, el.lon) < 25));
  // a suburb or village in or near the box first; a neighbourhood or hamlet only when there's none
  const near = (el) => inBox(el) || km(el.lat, el.lon) < Math.max(1.5, widthKm / 2);
  const local = nearest(els.filter(el => near(el) && ['suburb', 'quarter', 'borough', 'village', 'town', 'city'].includes(el.tags.place))) ||
    nearest(els.filter(el => inBox(el) && ['neighbourhood', 'hamlet', 'locality'].includes(el.tags.place)));
  if (big && widthKm > 8 && inBox(big)) return big.tags.name;
  if (local && big && local.tags.name !== big.tags.name) return `${local.tags.name}, ${big.tags.name}`;
  if (local || big) return (local || big).tags.name;
  return `Area at ${cy.toFixed(3)}, ${cx.toFixed(3)}`;
}

async function uniqueName(name, selfId) {
  const taken = new Set((await lib.listLibraries()).filter(m => m.id !== selfId).map(m => m.name));
  let out = name;
  for (let i = 2; taken.has(out); i++) out = `${name} (${i})`;
  return out;
}

const COMMANDS = {
  async libraries() {
    const list = await lib.listLibraries();
    for (const m of list) m.bytes = lib.librarySize(m);
    let storage = null;
    try { storage = await navigator.storage.estimate(); } catch { /* not available */ }
    return { libraries: list, current: cur?.meta.id ?? null, storage };
  },

  info: () => info(),

  async open({ id }, progress) {
    return openMeta(await lib.readMeta(id), progress);
  },

  /** A new, empty area. Without a name it's named after its place once the first area is loaded. */
  async create({ name, url }) {
    const bundle = await remote(url, { check: true });
    const meta = name
      ? await lib.createLibrary(await uniqueName(lib.checkName(name)), { kind: 'url', url }, bundle)
      : await lib.createLibrary('New area', { kind: 'url', url }, bundle, { autoName: true });
    return openMeta(meta);
  },

  /** The name an area of the open saved area would get (bbox = [s, w, n, e]). */
  suggestName({ bbox }) { return cur ? placeName(wsen(bbox)) : null; },

  async rename({ id, name }) {
    const meta = cur?.meta.id === id ? cur.meta : await lib.readMeta(id);
    meta.name = await uniqueName(lib.checkName(name), id);
    delete meta.autoName;
    await lib.writeMeta(meta);
    return { name: meta.name, info: info() };
  },

  async close() { cur = null; return null; },

  async delete({ id }) {
    if (cur?.meta.id === id) cur = null;
    await lib.deleteLibrary(id);
    return null;
  },

  async export({ id }) {
    const meta = cur?.meta.id === id ? cur.meta : await lib.readMeta(id);
    const file = meta.name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'area';
    return { blob: await lib.exportLibrary(meta), filename: `${file}.gob` };
  },

  /** Copies every tile of a .gob file (a bundle, or a saved area exported from this page) into a new library. */
  async import({ file, name }, progress) {
    const bundle = await Bundle.open(blobSource(file));
    const meta = await lib.createLibrary(await uniqueName(lib.checkName(name)), { kind: 'file', name: file.name }, bundle);
    const tiles = [...bundle.entries].filter(([, e]) => e.size > 0).map(([tip, e]) => ({ tip, size: e.size }));
    const store = new TileStore(bundle);
    const ok = await download(bundle, tiles, meta, meta.guid, store, (tip, n) => { meta.tiles[tip] = n; }, progress);
    await lib.writeMeta(meta);
    if (!ok) { await lib.deleteLibrary(meta.id); return { cancelled: true }; }
    cur = { meta, bundle, store, engine: openEngine(store, meta) };
    return { info: info(), tiles: tiles.length };
  },

  /**
   * What loading a box (bbox = [s, w, n, e]) would fetch. `target`: a saved area's ID, "new" for a new one, or none
   * for the open one. `merge`: the IDs of other saved areas the box joins (app/near.js): they're merged into the
   * target, unless together they'd pass MAX_AREA_BYTES where the target alone wouldn't (`mergeSkipped`).
   */
  async estimate({ bbox, url, target, merge = [] }) {
    const meta = target === 'new' ? null : target ? await lib.readMeta(target) : cur?.meta ?? null;
    url = url ?? meta?.source.url;
    const src = await remote(url, { check: true });     // a tab left open across the daily replacement
    const h = src.header;
    const box = wsen(bbox);
    const res = { source: url, revision: h.revision, timestamp: h.revisionTimestamp, wayNodeIds: h.wayNodeIds };
    let others = meta ? await mergeable(merge, meta, url) : [];
    let p = planLoad(src, meta, box, others), mergeSkipped = null;
    if (others.length && p.total > MAX_AREA_BYTES) {
      const alone = planLoad(src, meta, box);
      if (alone.total <= MAX_AREA_BYTES) { mergeSkipped = { ids: others.map(o => o.id), total: p.total }; p = alone; others = []; }
    }
    return { ...res, stale: p.stale, ...(p.stale ? { libRevision: meta.revision, libTimestamp: meta.timestamp, areas: meta.boxes.length } : {}),
             tiles: p.tiles, bytes: p.bytes, copies: p.copies, copyBytes: p.copyBytes, total: p.total, limit: MAX_AREA_BYTES,
             merge: others.map(o => ({ id: o.id, name: o.name, stale: o.guid !== h.guid })), mergeSkipped };
  },

  /**
   * Loads the tiles of a box from the library's bundle (creating the library first if `create` is given), and merges
   * the saved areas `merge` (IDs) into it: their boxes and tiles join it, copied where they're of the bundle's
   * release, and they're deleted once it's complete.
   */
  async load({ bbox, create, merge = [] }, progress) {
    if (!cur && create) await COMMANDS.create(create);
    if (!cur) throw new Error('No saved area is open.');
    if (cur.meta.source.kind !== 'url') throw new Error('This area was imported from a file and can\'t be extended.');
    const src = await remote(cur.meta.source.url);
    const box = wsen(bbox);
    const meta = cur.meta;
    const t0 = performance.now();
    const others = await mergeable(merge, meta, meta.source.url);
    const p = planLoad(src, meta, box, others);
    if (p.total > MAX_AREA_BYTES) throw tooLarge(p.total);
    const seconds = () => Math.round((performance.now() - t0) / 100) / 10;
    if (!p.stale) {
      // new tiles get later slots in the store, so the copies already loaded stay canonical (F_DUPLICATE, store.js)
      let n = 0;
      const ok = await download(src, p.want, meta, meta.guid, cur.store, (tip, size) => {
        meta.tiles[tip] = size;
        if (++n % 10 === 0) lib.writeMeta(meta);
      }, progress);
      if (ok) meta.boxes = p.boxes;
      cur.tagCounts = null;                          // new tiles: the Wizard's counts are counted again
      cur.places = null;                             // and the names to suggest listed again
      if (ok && meta.autoName) { meta.name = await uniqueName(placeName(box), meta.id); delete meta.autoName; }
      await lib.writeMeta(meta);
      const merged = ok ? await dropMerged(others) : [];
      return { cancelled: !ok, added: n, merged, seconds: seconds(), info: info() };
    }
    // Update: every saved area again from the new bundle, into a new folder (tiles a merged area of this release
    // holds are copied from it).
    const guid = src.header.guid;
    await lib.saveHead(meta, guid, src.headBytes);
    const store = new TileStore(src);
    const tiles = {};
    let ok;
    try { ok = await download(src, p.want, meta, guid, store, (tip, size) => { tiles[tip] = size; }, progress); }
    catch (e) { await lib.removeFolder(meta.id, guid); throw e; }
    if (!ok) { await lib.removeFolder(meta.id, guid); return { cancelled: true, info: info() }; }
    const old = meta.guid;
    Object.assign(meta, lib.bundleInfo(src), { tiles, boxes: p.boxes });
    await lib.writeMeta(meta);
    await lib.removeFolder(meta.id, old);
    const bundle = await Bundle.open(bytesSource(src.headBytes, meta.id));
    bundle.rawReader = (tip) => lib.readTileBlob(meta, tip);
    store.bundle = bundle;
    cur = { meta, bundle, store, engine: openEngine(store, meta) };
    const merged = await dropMerged(others);
    return { updated: true, added: p.want.length, merged, seconds: seconds(), info: info() };
  },

  /**
   * For the Wizard's suggestions: keys (key = null), or one key's values, in the open saved area that start with
   * `prefix`, most common first, with roughly how many features have them (a feature spread over several tiles
   * counts once per tile). Counted once per key and kept until the area changes.
   */
  // names of places, streets and everything else (places.js): for the geocode shortcuts and the map's place search
  placeSuggest(args) { return places()?.suggest(args) ?? []; },
  nameSuggest(args) { return places()?.suggestAny(args) ?? []; },
  placeFind({ text }) {
    if (!cur) throw new Error('No saved area open.');
    return places().find(text);
  },

  tagSuggest({ key = null, prefix = '', limit = SUGGEST_LIMIT }) {
    if (!cur) return [];
    cur.tagCounts ??= new Map();
    const slot = key ?? '';
    if (!cur.tagCounts.has(slot)) cur.tagCounts.set(slot, countTags(cur.store, key));
    const p = prefix.toLowerCase(), out = [];
    for (const [s, n] of cur.tagCounts.get(slot)) if (s && s.toLowerCase().startsWith(p)) out.push([s, n]);
    return out.sort((a, b) => b[1] - a[1]).slice(0, limit);
  },

  /** Runs a query on the open library. bbox = [s, w, n, e] and center = [lat, lon] are the map view. */
  async run({ query, bbox, center }) {
    if (!cur) throw new Error('No saved area open. Pan to your area and click Load this area.');
    const t0 = performance.now();
    const geoNotes = [];
    cur.engine.sync();
    const geo = new Geocoder(cur.engine, { areaName: cur.meta.name });
    const geocoder = (kind, text) => geo.shortcut(kind, text, geoNotes);
    const expanded = expand(query, { bbox, center, geocoder });
    runs++;
    cur.engine.keepSets = true;                          // for the editor's sets (setElements), not the worker's own runs
    let res;
    const runsBefore = cur.engine.runs;                  // unchanged if the query didn't parse
    try { res = cur.engine.run(expanded, geoNotes); }
    catch (e) {                                          // the counts up to the statement that failed
      if (cur.engine.runs !== runsBefore) {
        const failure = cur.engine.keptFailure();
        const hints = failure?.timedOut ? [] : hintsAfter(cur.engine, expanded, performance.now() - t0);
        e.extra = { ...e.extra, sets: cur.engine.keptSets(), failure, hints, run: runs };
      }
      throw e;
    }
    finally { cur.engine.keepSets = false; }
    const ms = Math.round(performance.now() - t0);
    const hints = hintsAfter(cur.engine, expanded, ms);
    const notes = res.bypass?.notes ?? [];
    // the format the query asks for; without [out:…] Overpass answers in XML, and so do we
    const { format, contentType, body } = render(res, res.settings, 'xml');
    const asked = Number(res.settings.maxsize), limit = Math.min(MAX_RESULT_BYTES, asked > 0 ? asked : Infinity);
    if (body.length > limit) {
      throw new Error(`Result too large (${fmtMB(body.length)}, limit ${limit === MAX_RESULT_BYTES ? fmtMB(limit)
        : `[maxsize:${res.settings.maxsize}]`}). Use a smaller area or more tags, or out count, out center or out tags.`);
    }
    return { elements: res.elements, notes, ms, body, format, contentType, csv: res.settings.csv ?? null,
             expanded: expanded !== query ? expanded : null, sets: cur.engine.keptSets(), hints, run: runs };
  },

  /**
   * The editor's counts while the query is written: the query run without printing, for at most LIVE_TIMEOUT_S.
   * Returns { sets, failure, run } (the sets up to a statement that failed or ran out of time), { error } when the
   * query doesn't parse, or null when there's nothing to run on or a download is under way.
   */
  liveSets({ query, bbox, center }) {
    if (!cur || inFlight > 1) return null;
    const engine = cur.engine, maxTimeout = engine.maxTimeout;
    runs++;
    engine.keepSets = engine.skipOut = true;
    engine.maxTimeout = Math.min(maxTimeout, LIVE_TIMEOUT_S);
    const runsBefore = engine.runs;                      // unchanged if the query didn't parse
    let expanded, t0;
    try {
      engine.sync();
      const geo = new Geocoder(engine);
      expanded = expand(query, { bbox, center, geocoder: (kind, text) => geo.shortcut(kind, text, []) });
      t0 = performance.now();
      engine.run(expanded);
    } catch (e) {
      if (engine.runs === runsBefore || !engine.keptFailure()) return { error: e.message };
    } finally {
      engine.keepSets = engine.skipOut = false;
      engine.maxTimeout = maxTimeout;
    }
    const failure = engine.keptFailure() && { ...engine.keptFailure() };
    if (failure?.timedOut) failure.message = `Stopped after ${LIVE_TIMEOUT_S} s. Run lets it finish.`;
    // the statements before one that failed still get hints (the probe stops where the run stopped)
    const hints = failure?.timedOut ? [] : hintsAfter(engine, expanded, performance.now() - t0);
    return { sets: engine.keptSets(), failure, hints, run: runs };
  },

  /** What the k-th statement's set of run number `run` holds (set-summary.js), for the editor's popover. */
  async setSummary({ run, k }) {
    const set = cur && run === runs ? cur.engine.keptSet(k) : null;
    if (!set) throw new Error('Run the query again to see this set.');
    return summarize(cur.engine, set);
  },

  /** The k-th statement's set of run number `run` (run's `sets`), as JSON with geometry, its first SET_SHOWN_MAX
   *  elements, and `outlines`: the ways and relations its areas were made from, to draw the areas. */
  setElements({ run, k }) {
    const elements = cur && run === runs ? cur.engine.keptElements(k, SET_SHOWN_MAX) : null;
    if (!elements) throw new Error('Run the query again to see this set.');
    const outlines = cur.engine.keptAreaOutlines(k, AREA_OUTLINES_MAX);
    const body = JSON.stringify({ version: 0.6, generator: 'osm-bypass browser', elements });
    return { elements, outlines, body, format: 'json', contentType: 'application/json', csv: null };
  },
};

// Every module loaded: the page counts errors from here on as a call's, not as a failed start.
post({ ready: true });
