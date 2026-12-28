// The WebExtension API as the library page and background.js use it, for the
// copy of that page the Apple app shows (LibraryHost.swift). Both run in one
// page there, so messages are delivered in place and storage is the app's.
(() => {
  const app = globalThis.novelTrackerApp;
  const native = (op, values = {}) => globalThis.webkit.messageHandlers.novelTracker.postMessage({ op, ...values });
  const AUTH_KEY = "novel-tracker:auth";

  function eventTarget() {
    const listeners = new Set();
    return { addListener: (listener) => listeners.add(listener), removeListener: (listener) => listeners.delete(listener), listeners };
  }
  const onMessage = eventTarget();
  const onChanged = eventTarget();

  // Tokens are never written to the library's storage: the page takes them
  // from the shared keychain each time it loads.
  let auth;

  function changed(items) {
    const changes = Object.fromEntries(Object.entries(items).map(([key, newValue]) => [key, { newValue }]));
    for (const listener of onChanged.listeners) listener(changes, "local");
  }

  const local = {
    async get(keys) {
      const wanted = [].concat(keys);
      const stored = await native("storage.get", { keys: wanted.filter((key) => key !== AUTH_KEY) });
      const result = Object.fromEntries(Object.entries(stored).map(([key, value]) => [key, JSON.parse(value)]));
      if (auth !== undefined && wanted.includes(AUTH_KEY)) result[AUTH_KEY] = structuredClone(auth);
      return result;
    },
    async set(items) {
      const { [AUTH_KEY]: nextAuth, ...rest } = items;
      const text = Object.entries(rest).filter(([, value]) => value !== undefined).map(([key, value]) => [key, JSON.stringify(value)]);
      if (text.length) await native("storage.set", { items: Object.fromEntries(text) });
      if (nextAuth !== undefined) auth = structuredClone(nextAuth);
      changed(items);
    },
    async remove(keys) {
      const list = [].concat(keys);
      await native("storage.remove", { keys: list });
      changed(Object.fromEntries(list.map((key) => [key, undefined])));
    }
  };

  const SYNC_NOW = "novel-tracker:sync-now";
  const deliver = (message) => new Promise((resolve) => {
    const reply = (value) => resolve(value === undefined ? undefined : structuredClone(value));
    for (const listener of onMessage.listeners) {
      if (listener(structuredClone(message), { url: location.href }, reply) === true) return;
    }
    resolve(undefined);
  });

  globalThis.browser = {
    runtime: {
      containingApp: app.clientPlatform,
      getURL: (path) => new URL(path, location.origin === "null" ? "novel-tracker-app://library/" : `${location.origin}/`).href,
      getManifest: () => ({ version: app.version }),
      getPlatformInfo: async () => ({ os: app.os }),
      onMessage,
      // The page's Sync button adds waiting chapters too.
      sendMessage: (message) => (message.type === SYNC_NOW ? queueSync() : deliver(message)),
      sendNativeMessage: (_application, message) => native("message", { message })
    },
    storage: { local, onChanged }
  };

  // The extension may read supported sites directly; an app page may not, so
  // the app makes those requests. It follows no redirects and sends no cookies.
  const pageFetch = globalThis.fetch.bind(globalThis);
  globalThis.fetch = async (resource, options = {}) => {
    const url = String(resource?.url || resource);
    if (!/^https?:/.test(url)) return pageFetch(resource, options);
    options.signal?.throwIfAborted();
    const id = crypto.randomUUID();
    let abort;
    const aborted = new Promise((_, reject) => {
      abort = () => {
        reject(options.signal.reason);
        native("cancelFetch", { id }).catch(() => {});
      };
      options.signal?.addEventListener("abort", abort, { once: true });
    });
    const headers = { ...Object.fromEntries(new Headers(options.headers)), "user-agent": navigator.userAgent };
    const response = await Promise.race([native("fetch", { id, url, headers }), aborted])
      .finally(() => options.signal?.removeEventListener("abort", abort));
    if (response.error) throw new TypeError(response.error);
    const empty = [204, 304].includes(response.status);
    return new Response(empty ? null : response.body, { status: response.status, headers: response.headers });
  };

  let snapshotTimer;
  function scheduleSnapshot() {
    clearTimeout(snapshotTimer);
    snapshotTimer = setTimeout(async () => {
      try {
        const { continueReadingSnapshot } = await import(browser.runtime.getURL("lib/continue-reading.js"));
        await native("snapshot", { snapshot: JSON.stringify(await continueReadingSnapshot()) });
      } catch (error) {
        console.warn("Novel Tracker could not update its widgets", error);
      }
    }, 500);
  }
  onChanged.addListener((changes) => {
    if (Object.keys(changes).some((key) => key !== AUTH_KEY)) scheduleSnapshot();
  });

  // Safari's alarms and startup events have no equivalent here; the app asks
  // for a sync when it opens, returns to the front or goes to the background.
  let turn = Promise.resolve();
  function queueSync() {
    const result = turn.then(syncAndImport);
    turn = result.catch((error) => {
      console.warn("Novel Tracker could not add shared chapters yet", error);
    });
    return result;
  }
  globalThis.novelTrackerSync = () => queueSync().catch(() => {});

  // Resolve shared URLs against the latest library, including deletions
  // that landed after the share extension queued a chapter.
  async function syncAndImport() {
    let reply = await deliver({ type: SYNC_NOW });
    if (reply?.sync?.state !== "synced") return reply;
    const shared = await native("shared.list");
    if (!shared.length) return reply;
    try {
      await importShared(shared);
    } finally {
      reply = await deliver({ type: SYNC_NOW });
    }
    return reply;
  }

  // Chapters saved from the share menu wait in the keychain until the library
  // has them. Adding one twice, after an interruption, changes nothing.
  async function importShared(shared) {
    for (const { id, chapter } of shared) {
      const saved = await browser.runtime.sendMessage({ type: "novel-tracker:library-save-shared", payload: JSON.parse(chapter) });
      if (saved?.error) throw new Error(saved.error);
      await native("shared.remove", { id });
    }
  }

  addEventListener("load", () => {
    scheduleSnapshot();
    globalThis.novelTrackerSync();
  });
})();
