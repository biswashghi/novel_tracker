import { after, beforeEach } from "node:test";

// The storage fallback serializes each value, like a fresh browser profile.
// Keep the module under test responsible for parsing and writing it.
export function useLocalLibrary() {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  after(() => {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else delete globalThis.localStorage;
  });
  beforeEach(() => {
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: localLibraryStorage() });
  });
}

export function localLibraryStorage() {
  const store = new Map();
  return {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, value),
    removeItem: (key) => store.delete(key),
    clear: () => store.clear()
  };
}
