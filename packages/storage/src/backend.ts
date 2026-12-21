import {
  CHUVADI_DB_NAME,
  CHUVADI_DB_VERSION,
  STORE_NAMES,
  type StorageBackend,
  type StoreName,
} from './types';

const KEY_PATHS: Record<StoreName, string> = {
  autosaves: 'docId',
  recents: 'docId',
  workflows: 'id',
  signatures: 'id',
  settings: 'key',
  ocrCache: 'langCode',
};

export class MemoryStorageBackend implements StorageBackend {
  private readonly stores = new Map<StoreName, Map<string, unknown>>();

  constructor() {
    for (const name of STORE_NAMES) {
      this.stores.set(name, new Map());
    }
  }

  private getStore(name: StoreName): Map<string, unknown> {
    let map = this.stores.get(name);
    if (!map) {
      map = new Map();
      this.stores.set(name, map);
    }
    return map;
  }

  async get<T>(store: StoreName, key: string): Promise<T | undefined> {
    return this.getStore(store).get(key) as T | undefined;
  }

  async getAll<T>(store: StoreName): Promise<T[]> {
    return Array.from(this.getStore(store).values()) as T[];
  }

  async put<T>(store: StoreName, value: T): Promise<void> {
    const keyPath = KEY_PATHS[store];
    const key = String((value as Record<string, unknown>)[keyPath]);
    this.getStore(store).set(key, value);
  }

  async delete(store: StoreName, key: string): Promise<void> {
    this.getStore(store).delete(key);
  }

  async clear(store: StoreName): Promise<void> {
    this.getStore(store).clear();
  }
}

export class IndexedDbStorageBackend implements StorageBackend {
  private dbPromise: Promise<IDBDatabase> | null = null;
  private readonly factory: IDBFactory;

  constructor(factory: IDBFactory) {
    this.factory = factory;
  }

  private openDb(): Promise<IDBDatabase> {
    if (this.dbPromise) return this.dbPromise;
    this.dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const req = this.factory.open(CHUVADI_DB_NAME, CHUVADI_DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        for (const name of STORE_NAMES) {
          if (!db.objectStoreNames.contains(name)) {
            db.createObjectStore(name, { keyPath: KEY_PATHS[name] });
          }
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('Failed to open IndexedDB'));
    });
    return this.dbPromise;
  }

  async get<T>(store: StoreName, key: string): Promise<T | undefined> {
    const db = await this.openDb();
    return new Promise<T | undefined>((resolve, reject) => {
      const tx = db.transaction(store, 'readonly');
      const req = tx.objectStore(store).get(key);
      req.onsuccess = () => resolve(req.result as T | undefined);
      req.onerror = () => reject(req.error ?? new Error(`IDB get failed on ${store}`));
    });
  }

  async getAll<T>(store: StoreName): Promise<T[]> {
    const db = await this.openDb();
    return new Promise<T[]>((resolve, reject) => {
      const tx = db.transaction(store, 'readonly');
      const req = tx.objectStore(store).getAll();
      req.onsuccess = () => resolve((req.result as T[]) ?? []);
      req.onerror = () => reject(req.error ?? new Error(`IDB getAll failed on ${store}`));
    });
  }

  async put<T>(store: StoreName, value: T): Promise<void> {
    const db = await this.openDb();
    return new Promise<void>((resolve, reject) => {
      const tx = db.transaction(store, 'readwrite');
      tx.objectStore(store).put(value);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error(`IDB put failed on ${store}`));
    });
  }

  async delete(store: StoreName, key: string): Promise<void> {
    const db = await this.openDb();
    return new Promise<void>((resolve, reject) => {
      const tx = db.transaction(store, 'readwrite');
      tx.objectStore(store).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error(`IDB delete failed on ${store}`));
    });
  }

  async clear(store: StoreName): Promise<void> {
    const db = await this.openDb();
    return new Promise<void>((resolve, reject) => {
      const tx = db.transaction(store, 'readwrite');
      tx.objectStore(store).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error(`IDB clear failed on ${store}`));
    });
  }
}

export function createDefaultStorageBackend(): StorageBackend {
  if (typeof globalThis !== 'undefined' && 'indexedDB' in globalThis && globalThis.indexedDB) {
    return new IndexedDbStorageBackend(globalThis.indexedDB);
  }
  return new MemoryStorageBackend();
}
