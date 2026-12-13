// Saves of one area that overlap (a download records its tiles as they come, and once more at the end) take turns:
// the browser refuses to open a file for writing that is already open for it. src/library.js runs in Node over an
// in-memory stand-in for the browser's file storage (OPFS) that refuses the same way.
// Usage: node test/save-turns.mjs (exits 1 on a failure)

const pause = () => new Promise(r => setTimeout(r, 2));
class FileH {
  kind = 'file';
  bytes = new Uint8Array(0);
  open = false;
  async createSyncAccessHandle() {
    if (this.open) throw Object.assign(new Error('another open Access Handle'), { name: 'NoModificationAllowedError' });
    this.open = true;
    await pause();
    return { truncate: () => { this.bytes = new Uint8Array(0); }, write: (b) => { if (full) throw new Error('disk full'); this.bytes = new Uint8Array(b); },
             flush() {}, close: () => { this.open = false; } };
  }
  async getFile() { const b = this.bytes; return { arrayBuffer: async () => b.slice().buffer }; }
}
class DirH {
  kind = 'directory';
  kids = new Map();
  child(name, create, Kind) {
    if (!this.kids.has(name)) { if (!create) throw new Error(`${name}: not found`); this.kids.set(name, new Kind()); }
    return this.kids.get(name);
  }
  async getDirectoryHandle(name, { create = false } = {}) { return this.child(name, create, DirH); }
  async getFileHandle(name, { create = false } = {}) { return this.child(name, create, FileH); }
}
let full = false;
const opfs = new DirH();
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { storage: { getDirectory: async () => opfs } } });

const lib = await import('../src/library.js');
let failures = 0;
const check = (ok, what, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail ? ': ' + detail : ''}`); };
const outcome = async (saves) => (await Promise.allSettled(saves)).map(r => r.status === 'fulfilled' ? 'saved' : r.reason.message).join(', ');

const meta = { id: 'a1', name: 'Area', tiles: {} };
const saves = [];
for (let tip = 1; tip <= 3; tip++) { meta.tiles[tip] = 100; saves.push(lib.writeMeta(meta)); }
const three = await outcome(saves);
check(three === 'saved, saved, saved', 'three saves at once all succeed', three);
check(Object.keys((await lib.readMeta('a1')).tiles).length === 3, 'the last one has every tile');

full = true;
const failing = lib.writeMeta(meta);
const refused = await outcome([failing]);
full = false;
const after = await outcome([lib.writeMeta(meta)]);
check(refused === 'disk full' && after === 'saved', 'a save that fails says so, and the next one still runs', `${refused}, then ${after}`);
console.log(failures ? `${failures} failed` : 'all passed');
process.exit(failures ? 1 : 0);
