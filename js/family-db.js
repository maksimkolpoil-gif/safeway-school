const DB_NAME = "safeway-family";
const STORE = "family";
const KEY = "parentPhone";

function openDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function readParentPhone() {
  try {
    const db = await openDb();
    const phone = await new Promise((resolve, reject) => {
      const query = db.transaction(STORE, "readonly").objectStore(STORE).get(KEY);
      query.onsuccess = () => resolve(typeof query.result === "string" ? query.result : "");
      query.onerror = () => reject(query.error);
    });
    db.close();
    return phone;
  } catch {
    return "";
  }
}

export async function writeParentPhone(phone) {
  const db = await openDb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(String(phone || ""), KEY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}
