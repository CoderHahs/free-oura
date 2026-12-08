// Keep imported days in this browser's IndexedDB. Nothing is sent anywhere.

const DB_NAME = "free-oura";
const STORE = "kv";

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx(mode, fn) {
  const db = await open();
  try {
    return await new Promise((resolve, reject) => {
      const t = db.transaction(STORE, mode);
      const req = fn(t.objectStore(STORE));
      t.oncomplete = () => resolve(req?.result);
      t.onerror = () => reject(t.error);
    });
  } finally {
    db.close();
  }
}

/** { days: [...], imports: [{ file, kind, rows, imported_at }] } or null. */
export const loadSaved = () => tx("readonly", (s) => s.get("data")).then((v) => v || null);
export const save = (data) => tx("readwrite", (s) => s.put(data, "data"));
export const forget = () => tx("readwrite", (s) => s.delete("data"));
