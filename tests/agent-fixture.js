// In-memory File System Access handles shared by the inbox and offscreen tests.
class FakeFile {
  constructor() { this.text = ''; this.lastModified = 0; }
}
export class FakeDir {
  constructor(name = 'root') { this.name = name; this.kind = 'directory'; this.items = new Map(); }
  async getDirectoryHandle(n, { create } = {}) {
    if (!this.items.has(n)) { if (!create) throw Object.assign(new Error('nf'), { name: 'NotFoundError' }); this.items.set(n, new FakeDir(n)); }
    return this.items.get(n);
  }
  async getFileHandle(n, { create } = {}) {
    if (!this.items.has(n)) { if (!create) throw Object.assign(new Error('nf'), { name: 'NotFoundError' }); this.items.set(n, new FakeFile()); }
    const f = this.items.get(n);
    return {
      kind: 'file',
      getFile: async () => ({ text: async () => f.text, lastModified: f.lastModified }),
      createWritable: async () => { let buf = ''; return { write: async (t) => { buf += t; }, close: async () => { f.text = buf; f.lastModified = Date.now(); } }; },
    };
  }
  async removeEntry(n) { this.items.delete(n); }
  async *entries() { for (const [n, v] of this.items) yield [n, v instanceof FakeDir ? v : await this.getFileHandle(n)]; }
  put(name, text, ageMs = 5000) { const f = new FakeFile(); f.text = text; f.lastModified = Date.now() - ageMs; this.items.set(name, f); }
  read(name) { return this.items.get(name)?.text; }
}

// Keep the handle across calls and deliver IndexedDB events asynchronously, as in Chrome.
export function directoryStore(t) {
  const values = new Map();
  const stores = new Set();
  const db = {
    createObjectStore(name) { stores.add(name); },
    transaction(name, mode) {
      if (!stores.has(name)) throw new Error('Unknown store');
      const tx = {
        objectStore: () => ({
          get: (key) => ({ result: values.get(key) }),
          put: (value, key) => !db.writeError && values.set(key, value),
          delete: (key) => !db.writeError && values.delete(key),
        }),
      };
      queueMicrotask(() => {
        if (mode === 'readwrite' && db.writeError) {
          tx.error = db.writeError;
          tx.onerror();
        } else tx.oncomplete();
      });
      return tx;
    },
  };
  globalThis.indexedDB = {
    open() {
      const request = { result: db, error: db.openError };
      queueMicrotask(() => {
        if (request.error) return request.onerror();
        if (!stores.size) request.onupgradeneeded();
        request.onsuccess();
      });
      return request;
    },
  };
  const dir = new FakeDir('Snark-data');
  dir.queryPermission = async () => 'granted';
  globalThis.window = { showDirectoryPicker: async () => dir };
  t.after(() => { delete globalThis.indexedDB; delete globalThis.window; });
  return { db, dir };
}
