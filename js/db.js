// Datenhaltung am Handy (IndexedDB). Alles bleibt lokal auf dem Gerät.
const DB_NAME = 'herdenmanager';
const DB_VERSION = 4;
export const STORES = ['animals', 'notes', 'photos', 'journal', 'meta', 'events', 'files', 'futter'];

let dbPromise = null;

export function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('animals')) {
        const s = db.createObjectStore('animals', { keyPath: 'id' });
        s.createIndex('om', 'om', { unique: false });
      }
      if (!db.objectStoreNames.contains('notes')) {
        const s = db.createObjectStore('notes', { keyPath: 'id' });
        s.createIndex('animalId', 'animalId', { unique: false });
      }
      if (!db.objectStoreNames.contains('photos')) {
        const s = db.createObjectStore('photos', { keyPath: 'id' });
        s.createIndex('animalId', 'animalId', { unique: false });
      }
      if (!db.objectStoreNames.contains('journal')) {
        const s = db.createObjectStore('journal', { keyPath: 'id' });
        s.createIndex('ts', 'ts', { unique: false });
      }
      if (!db.objectStoreNames.contains('meta')) {
        db.createObjectStore('meta', { keyPath: 'key' });
      }
      // Etappe 2: Ereignisse (Brunst, Belegung, TU, Kalbung, Behandlung, Kastration, eigene Termine)
      if (!db.objectStoreNames.contains('events')) {
        const s = db.createObjectStore('events', { keyPath: 'id' });
        s.createIndex('animalId', 'animalId', { unique: false });
      }
      // Etappe 3: Belege je Tier (Schlachtabrechnung als PDF, Verkaufsbeleg als Foto oder PDF)
      if (!db.objectStoreNames.contains('files')) {
        const s = db.createObjectStore('files', { keyPath: 'id' });
        s.createIndex('animalId', 'animalId', { unique: false });
      }
      // Etappe 4: Futter (Ernte, Zukauf, Verkauf, Sonstiges mit dem Lohnunternehmer)
      if (!db.objectStoreNames.contains('futter')) {
        db.createObjectStore('futter', { keyPath: 'id' });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function wrap(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx(stores, mode, fn) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction(stores, mode);
    let result;
    Promise.resolve(fn(t)).then(r => { result = r; }, reject);
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

export async function getAll(store) {
  return tx([store], 'readonly', t => wrap(t.objectStore(store).getAll()));
}

export async function get(store, id) {
  return tx([store], 'readonly', t => wrap(t.objectStore(store).get(id)));
}

export async function put(store, obj) {
  return tx([store], 'readwrite', t => wrap(t.objectStore(store).put(obj)));
}

export async function del(store, id) {
  return tx([store], 'readwrite', t => wrap(t.objectStore(store).delete(id)));
}

export async function byIndex(store, index, value) {
  return tx([store], 'readonly', t => wrap(t.objectStore(store).index(index).getAll(value)));
}

export async function putMany(store, list) {
  return tx([store], 'readwrite', t => {
    const s = t.objectStore(store);
    list.forEach(o => s.put(o));
  });
}

export async function clearAll() {
  return tx(STORES, 'readwrite', t => {
    STORES.forEach(n => t.objectStore(n).clear());
  });
}

// Einstellungen und kleine Werte
export async function getMeta(key, fallback) {
  const r = await get('meta', key);
  return r === undefined ? fallback : r.value;
}

export async function setMeta(key, value) {
  return put('meta', { key, value });
}

export function newId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

// "Zuletzt erfasst": jede Eingabe hinterlässt einen Eintrag im Journal.
export async function journal(kind, refStore, refId, animalId, label) {
  return put('journal', { id: newId(), ts: Date.now(), kind, refStore, refId, animalId, label });
}
