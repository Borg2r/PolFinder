// Utboksens lager på enheten: IndexedDB, som er det eneste stedet i en nettleser som
// tåler noen megabyte med bilder og overlever at appen lukkes.
//
// To skuffer: «items» (ett minne per rad, med hvilke bildeutgaver som er sendt) og
// «blobs» (bildene som rå bytes, nøkkel «<bilde-ID>/<utgave>»). Finnes ikke IndexedDB
// (privat modus i noen nettlesere), avviser hvert kall – og utboksen faller tilbake
// til minnet av seg selv (se resilient() i outbox.js).

const DB_NAME = 'minnebok-outbox';
const DB_VERSION = 1;

function wrap(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB-feil'));
  });
}

/**
 * @param {{ name?: string, factory?: IDBFactory }} [options]
 * @returns {{ all: Function, put: Function, remove: Function, putBlob: Function, getBlob: Function, removeBlobs: Function }}
 */
export function createIdbStorage({ name = DB_NAME, factory } = {}) {
  let opening = null;

  function open() {
    if (opening) return opening;
    const current = new Promise((resolve, reject) => {
      // Selve oppslaget kan kaste (sperret lagring), ikke bare open().
      const idb = factory ?? globalThis.indexedDB;
      if (!idb) throw new Error('IndexedDB finnes ikke');
      const request = idb.open(name, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains('items')) db.createObjectStore('items', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('blobs')) db.createObjectStore('blobs');
      };
      request.onsuccess = () => {
        const db = request.result;
        // En nyere utgave av appen i en annen fane vil oppgradere: slipp taket, og åpne på nytt ved neste kall.
        db.onversionchange = () => {
          db.close();
          if (opening === current) opening = null;
        };
        // Nettleseren kan stenge forbindelsen selv (kjent i Safari etter at appen har ligget
        // i bakgrunnen). Da må neste kall åpne en ny, ikke bruke den døde for alltid.
        db.onclose = () => {
          if (opening === current) opening = null;
        };
        resolve(db);
      };
      request.onerror = () => reject(request.error ?? new Error('Fikk ikke åpnet IndexedDB'));
      request.onblocked = () => reject(new Error('IndexedDB er opptatt'));
    }).catch((error) => {
      // Ikke husk feilen for alltid: lagringen kan være tilbake neste gang.
      if (opening === current) opening = null;
      throw error;
    });
    opening = current;
    return current;
  }

  /**
   * Kjører `work` i én transaksjon og venter til den er trygt skrevet. Er forbindelsen
   * stengt under oss (InvalidStateError), åpnes en ny og det prøves én gang til.
   */
  async function transact(stores, mode, work) {
    try {
      return await attempt(stores, mode, work);
    } catch (error) {
      if (error?.name !== 'InvalidStateError') throw error;
      opening = null;
      return attempt(stores, mode, work);
    }
  }

  async function attempt(stores, mode, work) {
    const db = await open();
    return new Promise((resolve, reject) => {
      // Kaster (InvalidStateError) når forbindelsen er stengt – det blir en avvisning her.
      const tx = db.transaction(stores, mode);
      let result;
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(tx.error ?? new Error('Lagringen ble avbrutt'));
      tx.onerror = () => reject(tx.error ?? new Error('Lagringen feilet'));
      Promise.resolve(work(tx)).then(
        (value) => {
          result = value;
        },
        (error) => {
          reject(error);
          try {
            tx.abort();
          } catch {
            // Allerede avsluttet.
          }
        },
      );
    });
  }

  return {
    all: () => transact(['items'], 'readonly', (tx) => wrap(tx.objectStore('items').getAll())),
    put: (item) => transact(['items'], 'readwrite', (tx) => wrap(tx.objectStore('items').put(item))).then(() => {}),
    remove: (id) => transact(['items'], 'readwrite', (tx) => wrap(tx.objectStore('items').delete(id))).then(() => {}),
    putBlob: (key, buffer) => transact(['blobs'], 'readwrite', (tx) => wrap(tx.objectStore('blobs').put(buffer, key))).then(() => {}),
    getBlob: (key) => transact(['blobs'], 'readonly', (tx) => wrap(tx.objectStore('blobs').get(key))).then((value) => value ?? null),
    removeBlobs: (keys) =>
      transact(['blobs'], 'readwrite', (tx) => {
        const store = tx.objectStore('blobs');
        for (const key of keys) store.delete(key);
      }).then(() => {}),
  };
}
