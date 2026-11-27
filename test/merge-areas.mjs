// Saved areas a download joins are merged: load area A, then B (not touching A), then a view between them; A goes
// into B (the open one) with its tiles copied, not fetched, and only one saved area is left, with the tiles,
// features and query answers of one area loaded with all three views. An area of an older bundle release comes
// again from the bundle. The worker (src/worker.js) runs in Node over an in-memory stand-in for the browser's
// file storage (OPFS) and a fetch that serves the bundle file's byte ranges.
// Usage: node test/merge-areas.mjs <bundle.gob> <lat,lon> (a point the bundle holds data around: 0.25° to the west and
// 0.4° to the east; exits 1 on a failure)
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';

const [gob, at] = process.argv.slice(2);
const USAGE = 'usage: node test/merge-areas.mjs <bundle.gob> <lat,lon>';
const centre = (at || '').split(',').map(Number);
if (!gob || centre.length !== 2 || centre.some(x => !isFinite(x))) { console.error(USAGE); process.exit(2); }
const [LAT, LON] = centre, r5 = (x) => Math.round(x * 1e5) / 1e5;
/** A view [s, w, n, e] at the point's latitude, from `west` to `east` degrees of longitude beside it. */
const view = (west, east) => [r5(LAT - 0.05), r5(LON + west), r5(LAT + 0.01), r5(LON + east)];

// ---- OPFS in memory: what src/library.js uses
const notFound = (name) => Object.assign(new Error(`${name}: not found`), { name: 'NotFoundError' });
class FileH {
  kind = 'file';
  bytes = new Uint8Array(0);
  async createWritable() { const parts = []; return { write: async (b) => { parts.push(new Uint8Array(b)); }, close: async () => { this.bytes = new Uint8Array(Buffer.concat(parts)); } }; }
  async getFile() { const b = this.bytes; return { arrayBuffer: async () => b.slice().buffer, size: b.length }; }
}
class DirH {
  kind = 'directory';
  kids = new Map();
  async getDirectoryHandle(name, { create = false } = {}) {
    if (!this.kids.has(name)) { if (!create) throw notFound(name); this.kids.set(name, new DirH()); }
    const d = this.kids.get(name); if (d.kind !== 'directory') throw notFound(name); return d;
  }
  async getFileHandle(name, { create = false } = {}) {
    if (!this.kids.has(name)) { if (!create) throw notFound(name); this.kids.set(name, new FileH()); }
    const f = this.kids.get(name); if (f.kind !== 'file') throw notFound(name); return f;
  }
  async removeEntry(name) { if (!this.kids.delete(name)) throw notFound(name); }
  async *entries() { yield* [...this.kids.entries()]; }
}
const opfs = new DirH();
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { storage: {
  getDirectory: async () => opfs, estimate: async () => ({ quota: 10e9, usage: 0 }), } } });

// ---- the bundle over "HTTP": byte ranges of the local file, counted
const URL_ = 'https://bundles.test/edi.gob';
const fd = openSync(gob, 'r'), size = fstatSync(fd).size;
let requests = 0;
globalThis.fetch = async (url, { headers = {} } = {}) => {
  const [, a, b] = /bytes=(\d+)-(\d+)/.exec(headers.Range);
  const start = Number(a), len = Math.min(Number(b), size - 1) - start + 1;
  const buf = Buffer.alloc(len); readSync(fd, buf, 0, len, start);
  requests++;
  return new Response(buf, { status: 206, headers: { 'Last-Modified': 'Tue, 24 Nov 2026 01:00:00 GMT' } });
};

// ---- the worker, driven as the page drives it
const pending = new Map();
let seq = 0;
globalThis.self = { postMessage: (m) => { const p = pending.get(m.id); if (!p || m.progress) return; pending.delete(m.id); m.ok ? p.resolve(m.result) : p.reject(new Error(m.error)); } };
await import('../src/worker.js');
const lib = await import('../src/library.js');          // the same module instance as the worker's
const { areasToMerge } = await import('../app/near.js');
const call = (cmd, args = {}) => new Promise((resolve, reject) => {
  const id = ++seq; pending.set(id, { resolve, reject }); self.onmessage({ data: { id, cmd, args } });
});

let failures = 0;
const check = (ok, what, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail ? ': ' + detail : ''}`); };
const pubs = async (bbox) => {
  const r = await call('run', { query: `[out:json];node[amenity=pub](${bbox.join(',')});out ids;`, bbox, center: [bbox[0], bbox[1]] });
  return r.elements.map(e => e.id).sort((x, y) => x - y);
};

// [s, w, n, e]: A and B 0.2° apart, each out of the other's reach (half a view's size); M between them reaches both
const A = view(-0.21, -0.11), B = view(0.09, 0.19), M = view(-0.07, 0.05);

const a = await call('create', { name: 'A', url: URL_ });
await call('load', { bbox: A });
const pubsA = await pubs(A);
const b = await call('create', { name: 'B', url: URL_ });
await call('load', { bbox: B });
let libs = (await call('libraries')).libraries;
check(areasToMerge(libs, b.id, URL_, B).length === 0 && areasToMerge(libs, a.id, URL_, A).length === 0, "A and B don't reach each other");
const merge = areasToMerge(libs, b.id, URL_, M);
check(merge.length === 1 && merge[0].id === a.id, 'the view between them joins A to the open B', JSON.stringify(merge));
check(areasToMerge(libs, b.id, 'https://other.test/x.gob', M).length === 0, 'an area of another bundle is not merged');

const est = await call('estimate', { bbox: M, url: URL_, merge: merge.map(m => m.id) });
const aMeta = await lib.readMeta(a.id);
check(est.merge.length === 1 && !est.merge[0].stale && !est.mergeSkipped, 'the estimate names A', JSON.stringify(est.merge));
check(est.copies > 0 && est.copies <= Object.keys(aMeta.tiles).length, "A's tiles are copied, not fetched", `${est.copies} copies, ${est.tiles} to fetch`);
const alone = await call('estimate', { bbox: M, url: URL_ });
check(alone.merge.length === 0 && alone.copies === 0 && alone.total <= est.total, 'without the merge nothing is copied');

requests = 0;
const r = await call('load', { bbox: M, merge: merge.map(m => m.id) });
check(requests === est.tiles, 'only the tiles the estimate said were fetched', `${requests} requests, ${est.tiles} estimated`);
check(r.merged.length === 1 && r.merged[0].name === 'A', 'the load says A was merged');
libs = (await call('libraries')).libraries;
check(libs.length === 1 && libs[0].id === b.id, 'one saved area is left', libs.map(l => l.name).join(', '));
check(r.info.boxes.length === 3, 'it holds all three views', JSON.stringify(r.info.boxes));
check(r.info.bytes - libs[0].headSize === est.total, "its size is the estimate's", `${r.info.bytes - libs[0].headSize} vs ${est.total}`);
const merged = { tiles: r.info.tiles, features: r.info.features, pubsA: await pubs(A), pubsM: await pubs(M), pubsB: await pubs(B) };
check(JSON.stringify(merged.pubsA) === JSON.stringify(pubsA), "A's pubs are all there, each once", `${merged.pubsA.length} vs ${pubsA.length}`);

// the same three views loaded into one area directly: the same tiles, features and answers (no feature twice)
await call('create', { name: 'C', url: URL_ });
for (const box of [A, B, M]) await call('load', { bbox: box });
const c = await call('info');
const direct = { tiles: c.tiles, features: c.features, pubsA: await pubs(A), pubsM: await pubs(M), pubsB: await pubs(B) };
check(JSON.stringify(direct) === JSON.stringify(merged), 'as if loaded into one area', `merged ${merged.tiles} tiles, ${merged.features} features; direct ${direct.tiles}, ${direct.features}`);
const reopened = await call('open', { id: b.id });
check(reopened.tiles === merged.tiles && reopened.features === merged.features && JSON.stringify(await pubs(M)) === JSON.stringify(merged.pubsM),
      'the merged area opens again the same');
await call('delete', { id: c.id });

// an area of an older release comes again from the bundle, and isn't copied
const d = await call('create', { name: 'D', url: URL_ });
const D = view(0.29, 0.39);
await call('load', { bbox: D });
const dMeta = await lib.readMeta(d.id);
dMeta.guid = 'an-older-release'; await lib.writeMeta(dMeta);
await call('open', { id: b.id });
const E = view(0.21, 0.33);                  // between B and D
libs = (await call('libraries')).libraries;
const m2 = areasToMerge(libs, b.id, URL_, E);
check(m2.length === 1 && m2[0].id === d.id, 'the view between B and D joins D');
const est2 = await call('estimate', { bbox: E, url: URL_, merge: m2.map(m => m.id) });
check(est2.merge[0]?.stale === true && est2.copies === 0, 'D is of an older release: nothing is copied', JSON.stringify(est2.merge));
requests = 0;
const r2 = await call('load', { bbox: E, merge: m2.map(m => m.id) });
check(requests === est2.tiles && r2.merged.length === 1, "D's tiles are fetched again", `${requests} requests, ${est2.tiles} estimated`);
check(r2.info.boxes.length === 5 && (await call('libraries')).libraries.length === 1, 'one area with all five views');

closeSync(fd);
console.log(failures ? `${failures} failed` : 'all passed');
process.exit(failures ? 1 : 0);
