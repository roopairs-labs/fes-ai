/* What a browser saves, for tests that run without one. */

class StorageInTest implements Storage {
  private readonly rows = new Map<string, string>();
  get length() {
    return this.rows.size;
  }
  key = (index: number) => this.keys()[index] ?? null;
  getItem = (key: string) => this.rows.get(key) ?? null;
  setItem = (key: string, value: string) => void this.rows.set(key, value);
  removeItem = (key: string) => void this.rows.delete(key);
  clear = () => this.rows.clear();
  keys = () => [...this.rows.keys()].sort();
}

const NAMES = ["localStorage", "sessionStorage"] as const;

/** Gives this test empty browser storage of its own, until `restore`. */
export function storageInTest() {
  const before = NAMES.map((name) => [name, globalThis[name]] as const);
  const put = (name: string, value: unknown) =>
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  const local = new StorageInTest();
  const session = new StorageInTest();
  put("localStorage", local);
  put("sessionStorage", session);
  return { local, session, restore: () => before.forEach(([name, value]) => put(name, value)) };
}
