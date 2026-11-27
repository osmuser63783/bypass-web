// A download reports its progress while the tiles' bytes arrive, not only when a tile is complete: with six tiles
// at a time, a small area's tiles all finish together at the end. The worker (src/worker.js) runs in Node over an in-memory OPFS and a fetch that
// serves the bundle file's byte ranges slowly, in chunks.
// Usage: node test/download-progress.mjs <bundle.gob> <lat,lon> (a point in a town the bundle holds; exits 1 on a failure)
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';

const [gob, at] = process.argv.slice(2);
const USAGE = 'usage: node test/download-progress.mjs <bundle.gob> <lat,lon>';
const centre = (at || '').split(',').map(Number);
if (!gob || centre.length !== 2 || centre.some(x => !isFinite(x))) { console.error(USAGE); process.exit(2); }
const [LAT, LON] = centre, r5 = (x) => Math.round(x * 1e5) / 1e5;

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

// ---- the bundle over "HTTP": a tile's bytes in 8 chunks, 40 ms apart (the header and index at once)
const URL_ = 'https://bundles.test/edi.gob';
const fd = openSync(gob, 'r'), size = fstatSync(fd).size;
const CHUNKS = 8, GAP_MS = 40;
let slow = false;
globalThis.fetch = async (url, { headers = {} } = {}) => {
  const [, a, b] = /bytes=(\d+)-(\d+)/.exec(headers.Range);
  const start = Number(a), len = Math.min(Number(b), size - 1) - start + 1;
  const buf = Buffer.alloc(len); readSync(fd, buf, 0, len, start);
  const init = { status: 206, headers: { 'Last-Modified': 'Tue, 24 Nov 2026 01:00:00 GMT' } };
  if (!slow) return new Response(buf, init);
  const step = Math.ceil(len / CHUNKS);
  let i = 0;
  return new Response(new ReadableStream({
    async pull(c) {
      if (i >= len) { c.close(); return; }
      await new Promise(r => setTimeout(r, GAP_MS));
      c.enqueue(new Uint8Array(buf.subarray(i, i + step))); i += step;
    },
  }), init);
};

// ---- the worker, driven as the page drives it, its progress messages kept
const pending = new Map(), seen = [];
let seq = 0;
globalThis.self = { postMessage: (m) => {
  if (m.progress) { seen.push(m.progress); return; }
  const p = pending.get(m.id); if (!p) return; pending.delete(m.id); m.ok ? p.resolve(m.result) : p.reject(new Error(m.error));
} };
await import('../src/worker.js');
const call = (cmd, args = {}) => new Promise((resolve, reject) => {
  const id = ++seq; pending.set(id, { resolve, reject }); self.onmessage({ data: { id, cmd, args } });
});
let failures = 0;
const check = (ok, what, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail ? ': ' + detail : ''}`); };

await call('create', { name: 'P', url: URL_ });
slow = true;
const r = await call('load', { bbox: [r5(LAT - 0.005), r5(LON - 0.01), r5(LAT + 0.005), r5(LON + 0.01)] });
const dl = seen.filter(p => p.phase === 'download');
check(r.added > 1 && !r.cancelled, 'the area loads', `${r.added} tiles`);
check(dl.length && dl[0].done === 0 && dl[0].bytes === 0 && dl[0].totalBytes > 0, 'the first report comes at once, before any bytes', JSON.stringify(dl[0]));
const within = dl.filter(p => p.done === 0 && p.bytes > 0);
check(within.length > 0, 'bytes are reported before the first tile is complete', `${within.length} such reports of ${dl.length}`);
check(dl.every((p, i) => i === 0 || p.bytes >= dl[i - 1].bytes), 'the bytes never go back');
const last = dl[dl.length - 1];
check(last.done === last.total && last.bytes === last.totalBytes, 'the last report is complete', JSON.stringify(last));
closeSync(fd);
console.log(failures ? `${failures} failed` : 'all passed');
process.exit(failures ? 1 : 0);
