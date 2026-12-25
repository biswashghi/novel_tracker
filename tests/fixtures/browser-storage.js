export function browserStorage(store = new Map()) {
  return {
    local: {
      async get(key) {
        const keys = key == null ? [...store.keys()] : [].concat(key);
        return Object.fromEntries(keys.filter((name) => store.has(name)).map((name) => [name, structuredClone(store.get(name))]));
      },
      async remove(keys) {
        for (const key of [].concat(keys)) store.delete(key);
      },
      async set(values) {
        for (const [key, value] of Object.entries(values)) store.set(key, structuredClone(value));
      }
    }
  };
}
