interface CacheEntry<T = unknown> {
  key: string;
  value: T;
  touched: number;
  bytes: number;
  expires: number;
}

export class SpatialCache {
  readonly name = "roadtrip-geo-cache-v1";
  hits = 0;
  private db?: IDBDatabase;
  private memory = new Map<string, CacheEntry>();
  private opening?: Promise<void>;
  private writes = 0;
  private pruning = false;

  constructor(private budgetBytes = 160 * 1024 * 1024) {}

  async open(): Promise<void> {
    if (this.opening) return this.opening;
    this.opening = new Promise((resolve) => {
      if (typeof indexedDB === "undefined") {
        resolve();
        return;
      }
      const request = indexedDB.open(this.name, 1);
      request.onupgradeneeded = () => {
        const store = request.result.createObjectStore("spatial", {
          keyPath: "key",
        });
        store.createIndex("touched", "touched");
      };
      request.onsuccess = () => {
        this.db = request.result;
        resolve();
      };
      request.onerror = () => resolve();
      request.onblocked = () => resolve();
    });
    return this.opening;
  }

  async get<T>(key: string): Promise<T | undefined> {
    await this.open();
    const hot = this.memory.get(key);
    if (hot && hot.expires > Date.now()) {
      hot.touched = Date.now();
      this.hits++;
      return structuredClone(hot.value) as T;
    }
    if (!this.db) return undefined;
    return new Promise((resolve) => {
      const tx = this.db!.transaction("spatial", "readwrite");
      const store = tx.objectStore("spatial");
      const request = store.get(key);
      request.onsuccess = () => {
        const entry = request.result as CacheEntry<T> | undefined;
        if (!entry || entry.expires < Date.now()) {
          if (entry) store.delete(key);
          resolve(undefined);
          return;
        }
        entry.touched = Date.now();
        store.put(entry);
        this.remember(entry);
        this.hits++;
        resolve(structuredClone(entry.value));
      };
      request.onerror = () => resolve(undefined);
    });
  }

  async put<T>(
    key: string,
    value: T,
    bytes = 12000,
    ttlMs = 7 * 86400000,
  ): Promise<void> {
    await this.open();
    const entry: CacheEntry<T> = {
      key,
      value: structuredClone(value),
      touched: Date.now(),
      bytes,
      expires: Date.now() + ttlMs,
    };
    this.remember(entry);
    if (!this.db) return;
    await new Promise<void>((resolve) => {
      const tx = this.db!.transaction("spatial", "readwrite");
      tx.objectStore("spatial").put(entry);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
    if (++this.writes % 12 === 0) void this.prune();
  }

  private remember(entry: CacheEntry): void {
    this.memory.delete(entry.key);
    this.memory.set(entry.key, entry);
    let bytes = 0;
    for (const e of this.memory.values()) bytes += e.bytes;
    while (bytes > 24 * 1024 * 1024 && this.memory.size > 1) {
      const first = this.memory.keys().next().value!;
      bytes -= this.memory.get(first)!.bytes;
      this.memory.delete(first);
    }
  }

  async prune(): Promise<void> {
    if (!this.db || this.pruning) return;
    this.pruning = true;
    await new Promise<void>((resolve) => {
      const tx = this.db!.transaction("spatial", "readwrite");
      const store = tx.objectStore("spatial");
      const entries: {
        key: string;
        bytes: number;
        touched: number;
        expires: number;
      }[] = [];
      const cursor = store.index("touched").openCursor();
      cursor.onsuccess = () => {
        const item = cursor.result;
        if (item) {
          const e = item.value as CacheEntry;
          entries.push({
            key: e.key,
            bytes: e.bytes,
            touched: e.touched,
            expires: e.expires,
          });
          item.continue();
          return;
        }
        let bytes = entries.reduce((sum, e) => sum + e.bytes, 0);
        for (const e of entries) {
          if (e.expires < Date.now() || bytes > this.budgetBytes) {
            store.delete(e.key);
            this.memory.delete(e.key);
            bytes -= e.bytes;
          }
        }
      };
      tx.oncomplete =
        tx.onerror =
        tx.onabort =
          () => {
            this.pruning = false;
            resolve();
          };
    });
  }

  async clear(): Promise<void> {
    this.memory.clear();
    this.hits = 0;
    if (!this.db) return;
    await new Promise<void>((resolve) => {
      const tx = this.db!.transaction("spatial", "readwrite");
      tx.objectStore("spatial").clear();
      tx.oncomplete = tx.onerror = () => resolve();
    });
  }

  close(): void {
    this.db?.close();
    this.db = undefined;
    this.memory.clear();
  }
}
