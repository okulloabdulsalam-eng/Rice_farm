// Saving on the phone (IndexedDB).
//
// RULE FOR UPDATES: all records live in one store called "records".
// New kinds of record are just new "type" values. Never delete or rename a store.
// Photo pictures are big, so they are kept in their own store, "photos".

const DB_NAME = 'rice-farm';
const DB_VERSION = 2;
let opening;

function open() {
  opening ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('records')) db.createObjectStore('records', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta');
      if (!db.objectStoreNames.contains('photos')) {
        db.createObjectStore('photos');
        // Move any picture already inside "records" into "photos".
        const cursor = req.transaction.objectStore('records').openCursor();
        cursor.onsuccess = () => {
          const at = cursor.result;
          if (!at) return;
          if (at.value.type === 'photo' && at.value.data) {
            const { data, ...rest } = at.value;
            req.transaction.objectStore('photos').put(data, rest.id);
            at.update(rest);
          }
          at.continue();
        };
      }
    };
    req.onsuccess = () => {
      req.result.onversionchange = () => { req.result.close(); opening = undefined; };
      resolve(req.result);
    };
    req.onerror = () => { opening = undefined; reject(req.error); };
  });
  return opening;
}

async function run(stores, mode, work) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, mode);
    const req = work(tx);
    tx.oncomplete = () => resolve(req?.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

// Save one record, putting a picture in its own store.
function write(tx, record) {
  const { data, ...rest } = record;
  tx.objectStore('records').put(rest);
  if (rest.type !== 'photo') return;
  if (rest.deleted) tx.objectStore('photos').delete(rest.id);
  else if (data) tx.objectStore('photos').put(data, rest.id);
}

const BOTH = ['records', 'photos'];

export const allRecords = () => run('records', 'readonly', tx => tx.objectStore('records').getAll());
export const putMany = records => run(BOTH, 'readwrite', tx => { records.forEach(r => write(tx, r)); });
export const photoData = id => run('photos', 'readonly', tx => tx.objectStore('photos').get(id));

// Add the pictures back, for cloud backup and the download file.
export const withData = records => Promise.all(records.map(async r => {
  if (r.type !== 'photo' || r.deleted) return r;
  const data = await photoData(r.id);
  return data ? { ...r, data } : r;
}));

// Read all records and save changes in one step.
export async function change(decide) {
  let writes = [];
  await run(BOTH, 'readwrite', tx => {
    const req = tx.objectStore('records').getAll();
    req.onsuccess = () => { writes = decide(req.result); writes.forEach(r => write(tx, r)); };
  });
  return writes.length;
}

export const getMeta = key => run('meta', 'readonly', tx => tx.objectStore('meta').get(key));
export const setMeta = (key, value) => run('meta', 'readwrite', tx => { tx.objectStore('meta').put(value, key); });

export const newId = () =>
  (crypto.randomUUID ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`);
