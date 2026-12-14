import { API_ROUTES } from "./lib/api-version.js";
import {
  autoUpdateNovelProgress,
  deleteNovel,
  findNovelByChapterUrl,
  getNovels,
  getReadingPosition,
  hasLocalLibraryData,
  isLibraryStorageKey,
  linkNovel,
  restoreNovel,
  saveChapterFromPage,
  saveReadingPosition,
  updateNovel,
  upsertNovel
} from "./lib/storage.js";
import { importNovelsJson } from "./lib/backup.js";
import { getExtensionApi } from "./lib/extension-api.js";
import { readTabMetadata } from "./lib/site-parser-files.js";
import {
  cancelPendingAccount,
  confirmPendingAccount,
  getAccountStatus,
  signIn,
  signOut
} from "./lib/auth.js";
import { createApiClient, createQueuedTask, createSerialQueue, deleteAccount, getSyncStatus, libraryWrites, syncNow } from "./lib/sync-service.js";
import { reportLastTracked } from "./lib/last-tracked.js";
import { addReadingTime, READING_TIME_KEY } from "./lib/reading-time.js";
import { refreshEntitlements } from "./lib/entitlements.js";
import { PAYMENT_CHANNEL } from "./lib/payments-config.js";
import { chaptersToAnnounce, checkNewChapters, NEW_CHAPTER_SETTINGS_KEY, NEW_CHAPTERS_KEY, newChapters } from "./lib/new-chapters.js";

const extensionApi = getExtensionApi();

/**
 * Every library mutation runs here, one at a time.
 *
 * The popup and options pages are thin clients that message in rather than
 * writing storage themselves: each mutation is a read-modify-write of the
 * sync state, so two contexts writing concurrently (a background
 * auto-progress landing while the user clicks Save) would let the later write
 * clobber the earlier one's pendingMutations and silently drop sync
 * operations. storage.js also skips novels unchanged since its own last read,
 * which is only sound with one writer. The queue extends that guarantee to the
 * background's own concurrent handlers.
 */

// A Map, not an object literal: an object would answer to inherited keys like
// "constructor" for message types that were never registered.
const LIBRARY_WRITES = new Map([
  ["novel-tracker:auto-progress", (payload) => autoUpdateNovelProgress(payload)],
  ["novel-tracker:library-upsert", (payload) => upsertNovel(payload)],
  ["novel-tracker:library-update", (payload) => updateNovel(payload?.id, payload?.patch)],
  ["novel-tracker:library-delete", (payload) => deleteNovel(payload?.id)],
  ["novel-tracker:library-restore", (payload) => restoreNovel(payload?.id)],
  ["novel-tracker:library-import", (payload) => importNovelsJson(payload?.text)],
  ["novel-tracker:reading-position-save", (payload) => saveReadingPosition(payload)],
  ["novel-tracker:library-link", (payload) => linkNovel(payload?.id, payload?.aliasOf)]
]);

// Content scripts run inside the sites' own pages, so they may report reading
// but never manage the library or the account.
const PAGE_MESSAGES = new Set([
  "novel-tracker:auto-progress",
  "novel-tracker:reading-time",
  "novel-tracker:reading-position",
  "novel-tracker:reading-position-save"
]);

function fromExtensionPage(sender) {
  return sender?.url ? sender.url.startsWith(extensionApi.runtime.getURL("")) : !sender?.tab;
}

// One sync for a burst of writes: leaving a chapter saves its position, and
// the next one records progress a moment later.
const SYNC_DELAY_MS = 3000;
let syncTimer = null;

function scheduleSync() {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => {
    syncTimer = null;
    syncNow().catch((error) => console.warn("Novel Tracker automatic sync deferred", error));
  }, SYNC_DELAY_MS);
}

// Background reads that only look things up (badge, reading time) share one
// copy of the library until it changes.
let novelsCache = null;

let storageFull = false;
let warnedStorageFull = false;

async function runLibraryWrite(write, payload) {
  let result;
  try {
    result = await libraryWrites(() => write(payload));
  } catch (error) {
    if (/quota/i.test(String(error?.message || error))) {
      storageFull = true;
      refreshNewChapterBadge().catch(() => {});
    }
    throw error;
  }
  const recovered = storageFull;
  storageFull = false;
  // storage.onChanged arrives later than the badge refresh below.
  novelsCache = null;
  // storage.js announces pending work with a runtime message, which a service
  // worker never receives from itself — schedule the sync here instead.
  // `updated: false` is autoUpdateNovelProgress reporting a no-op.
  if (result?.updated !== false) {
    scheduleSync();
    // Reading a new chapter lowers the count.
    refreshNewChapterBadge().catch(() => {});
  } else if (recovered) {
    refreshNewChapterBadge().catch(() => {});
  }
  return result ?? { ok: true };
}


function cachedNovels() {
  novelsCache ||= getNovels().catch((error) => {
    novelsCache = null;
    throw error;
  });
  return novelsCache;
}

// The Safari app shows the most recent chapter as "Last tracked"; tell it
// about saves and followed chapters, not edits, deletes or imports.
const TRACKING_WRITES = new Map([
  ["novel-tracker:auto-progress", (result) => (result?.updated ? [result.novel, "auto"] : null)],
  ["novel-tracker:library-upsert", (result) => [result, "manual"]]
]);

function reportTracking(type, result) {
  const tracked = TRACKING_WRITES.get(type)?.(result);
  if (tracked) reportLastTracked(...tracked);
}

// Its own queue: reading-time reports arrive from every open chapter tab.
const readingTimeWrites = createSerialQueue();

function recordReadingTime(payload) {
  return readingTimeWrites(async () => {
    const novel = findNovelByChapterUrl(payload?.url, await cachedNovels());
    if (!novel) return { recorded: false };
    const storage = extensionApi.storage.local;
    const current = (await storage.get(READING_TIME_KEY))[READING_TIME_KEY];
    await storage.set({ [READING_TIME_KEY]: addReadingTime(current, { novelId: novel.id, url: String(payload.url), seconds: payload.seconds }) });
    return { recorded: true };
  });
}

async function accountSnapshot() {
  return { account: await getAccountStatus(), sync: await getSyncStatus() };
}

async function handleMessage(message) {
  const libraryWrite = LIBRARY_WRITES.get(message?.type);
  if (libraryWrite) {
    const result = await runLibraryWrite(libraryWrite, message.payload);
    reportTracking(message.type, result);
    return result;
  }

  switch (message?.type) {
    case "novel-tracker:account-status":
      return accountSnapshot();
    case "novel-tracker:account-sign-in": {
      const account = await signIn({
        provider: message.payload?.provider,
        hasLocalData: await hasLocalLibraryData()
      });
      if (!account.needsAccountConfirmation) await syncNow().catch(() => {});
      return accountSnapshot();
    }
    case "novel-tracker:account-confirm":
      await confirmPendingAccount();
      await syncNow().catch(() => {});
      return accountSnapshot();
    case "novel-tracker:account-cancel":
      await cancelPendingAccount();
      return accountSnapshot();
    case "novel-tracker:account-sign-out":
      await signOut();
      await syncNow();
      return accountSnapshot();
    case "novel-tracker:account-delete":
      await deleteAccount();
      return accountSnapshot();
    case "novel-tracker:sync-now":
      await syncNow();
      return accountSnapshot();
    case "novel-tracker:reading-time":
      return recordReadingTime(message.payload);
    case "novel-tracker:check-new-chapters":
      checkForNewChapters().catch((error) => console.warn("Novel Tracker could not check for new chapters", error));
      return { accepted: true };
    case "novel-tracker:reading-position":
      return (await getReadingPosition(message.payload)) || { position: null };
    case "novel-tracker:sync-pending":
      scheduleSync();
      return { accepted: true };
    case "novel-tracker:plus-status":
      return { entitlements: await refreshEntitlements({ client: createApiClient(), storage: extensionApi.storage.local, force: Boolean(message.payload?.force) }) };
    case "novel-tracker:plus-checkout":
    case "novel-tracker:plus-portal": {
      // Safari builds sell Plus only in the app.
      if (PAYMENT_CHANNEL !== "web") throw new Error("Plus is sold in the Novel Tracker app on this device");
      const checkout = message.type === "novel-tracker:plus-checkout";
      return createApiClient().request(checkout ? API_ROUTES.checkout : API_ROUTES.billingPortal, {
        method: "POST",
        body: JSON.stringify(checkout ? { plan: message.payload?.plan } : {})
      });
    }
    default:
      return undefined;
  }
}

extensionApi.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message?.type?.startsWith("novel-tracker:")) return false;
  if (!PAGE_MESSAGES.has(message.type) && !fromExtensionPage(sender)) {
    sendResponse({ error: "Not allowed from a web page" });
    return false;
  }
  handleMessage(message)
    .then((result) => sendResponse(result))
    .catch((error) => {
      console.error("Novel Tracker request failed", error);
      sendResponse({ error: error?.message || "Request failed" });
    });
  return true;
});

/* =========================================================
   NEW CHAPTERS
========================================================= */

const NEW_CHAPTERS_ALARM = "novel-tracker:new-chapters";

const NOTIFICATION_PREFIX = "novel-tracker:new-chapters:";
const MAX_NOTIFICATIONS = 3;

async function announce(found) {
  const notifications = extensionApi.notifications;
  if (!notifications?.create || !found.length) return;
  const iconUrl = extensionApi.runtime.getURL("icons/icon-128.png");
  // A burst of separate alerts is noise; past a few, one summary.
  if (found.length > MAX_NOTIFICATIONS) {
    await notifications.create(`${NOTIFICATION_PREFIX}library`, {
      type: "basic",
      iconUrl,
      title: "New chapters",
      message: `${found.length} novels in your library have new chapters.`
    });
    return;
  }
  for (const { novel, count, latest } of found) {
    await notifications.create(`${NOTIFICATION_PREFIX}${novel.id}`, {
      type: "basic",
      iconUrl,
      title: novel.title,
      message: count == null ? `New: ${latest.label}` : `${count} new chapter${count === 1 ? "" : "s"}: ${latest.label}`
    });
  }
}

// One pass at a time; the library page also asks for one when it opens,
// which is the only reliable trigger on Safari for iOS.
const checkForNewChapters = createQueuedTask(async () => {
  const storage = extensionApi.storage.local;
  const stored = await storage.get([NEW_CHAPTER_SETTINGS_KEY, NEW_CHAPTERS_KEY]);
  if (stored[NEW_CHAPTER_SETTINGS_KEY]?.enabled === false) return;
  const novels = await getNovels();
  const lookup = stored[NEW_CHAPTER_SETTINGS_KEY]?.catalog === true
    ? (works) => createApiClient().request(API_ROUTES.chapterCatalog + "?adaptive=1", {
      method: "POST", body: JSON.stringify({ works }), signal: AbortSignal.timeout(8000)
    })
    : undefined;
  const next = await checkNewChapters({ novels, lookup, cache: stored[NEW_CHAPTERS_KEY], fetchImpl: globalThis.fetch.bind(globalThis) });
  // Turned off while the pass was running: drop what it fetched.
  const settings = (await storage.get(NEW_CHAPTER_SETTINGS_KEY))[NEW_CHAPTER_SETTINGS_KEY];
  if (settings?.enabled === false) return;
  const alerts = settings?.notify ? chaptersToAnnounce(novels, stored[NEW_CHAPTERS_KEY], next) : [];
  // Keep the announced destination across worker restarts and silent refreshes.
  const targets = stored[NEW_CHAPTERS_KEY]?.notificationUrls || {};
  for (const novel of novels) {
    if (settings?.notify && targets[novel.id]) (next.notificationUrls ||= {})[novel.id] = targets[novel.id];
  }
  if (alerts.length <= MAX_NOTIFICATIONS) {
    for (const { novel, latest } of alerts) (next.notificationUrls ||= {})[novel.id] = latest.url;
  }
  await storage.set({ [NEW_CHAPTERS_KEY]: next });
  if (alerts.length) await announce(alerts).catch(() => {});
});

async function refreshNewChapterBadge() {
  const action = extensionApi.action;
  if (!action?.setBadgeText) return;
  const stored = await extensionApi.storage.local.get([NEW_CHAPTER_SETTINGS_KEY, NEW_CHAPTERS_KEY]);
  if (storageFull) {
    await action.setBadgeBackgroundColor?.({ color: "#aa4e46" });
    await action.setBadgeText({ text: "!" });
    await action.setTitle?.({ title: "Novel Tracker can't save: this browser's extension storage is full" });
    warnedStorageFull = true;
    return;
  }
  const checked = stored[NEW_CHAPTER_SETTINGS_KEY]?.enabled === false ? {} : stored[NEW_CHAPTERS_KEY]?.novels || {};
  const count = (await cachedNovels()).filter((novel) => newChapters(novel, checked[novel.id])).length;
  await action.setBadgeBackgroundColor?.({ color: "#1b6065" });
  await action.setBadgeText({ text: count ? String(count) : "" });
  if (warnedStorageFull) {
    warnedStorageFull = false;
    await action.setTitle?.({ title: "" });
  }
}

extensionApi.storage.onChanged?.addListener((changes, areaName) => {
  if (areaName !== "local") return;
  if (Object.keys(changes).some(isLibraryStorageKey)) novelsCache = null;
  if (NEW_CHAPTERS_KEY in changes || NEW_CHAPTER_SETTINGS_KEY in changes) refreshNewChapterBadge().catch(() => {});
});

extensionApi.notifications?.onClicked?.addListener(async (notificationId) => {
  if (!notificationId.startsWith(NOTIFICATION_PREFIX)) return;
  extensionApi.notifications.clear(notificationId);
  const novelId = notificationId.slice(NOTIFICATION_PREFIX.length);
  const cache = (await extensionApi.storage.local.get(NEW_CHAPTERS_KEY))[NEW_CHAPTERS_KEY];
  const url = cache?.notificationUrls?.[novelId];
  await extensionApi.tabs.create({ url: url || extensionApi.runtime.getURL("options.html") });
});

// Checked on every worker start, not only on install: browsers may drop
// alarms when they restart or update the extension.
const ALARM_MINUTES = { "novel-tracker:sync": 15, [NEW_CHAPTERS_ALARM]: 30 };

async function ensureAlarms() {
  const alarms = extensionApi.alarms;
  if (!alarms) return;
  for (const [name, periodInMinutes] of Object.entries(ALARM_MINUTES)) {
    if (!(await alarms.get(name))) await alarms.create(name, { periodInMinutes });
  }
}

ensureAlarms().catch((error) => console.warn("Novel Tracker could not schedule background checks", error));

extensionApi.runtime.onStartup?.addListener(() => {
  syncNow().catch(() => {});
  refreshNewChapterBadge().catch(() => {});
});
extensionApi.runtime.onInstalled?.addListener(() => {
  syncNow().catch(() => {});
});
extensionApi.alarms?.onAlarm.addListener((alarm) => {
  if (alarm.name === "novel-tracker:sync") {
    syncNow().catch(() => {});
    refreshEntitlements({ client: createApiClient(), storage: extensionApi.storage.local }).catch(() => {});
  }
  if (alarm.name === NEW_CHAPTERS_ALARM) checkForNewChapters().catch(() => {});
});

/* =========================================================
   SAVE WITHOUT THE POPUP (keyboard shortcut, context menu)
========================================================= */

// Both entry points grant activeTab for the tab they were used in, which is
// all executeScript needs. Neither API exists on Safari for iOS, so each is
// feature-detected; there the popup remains the way to save.
const SAVE_COMMAND = "save-chapter";
const SAVE_MENU_ID = "novel-tracker:save-chapter";
const BADGE_MS = 4000;

async function showSaveResult(tabId, ok, title) {
  const action = extensionApi.action;
  if (!action?.setBadgeText) return;
  try {
    await action.setBadgeBackgroundColor?.({ tabId, color: ok ? "#597565" : "#aa4e46" });
    await action.setBadgeText({ tabId, text: ok ? "✓" : "!" });
    await action.setTitle?.({ tabId, title });
    setTimeout(() => {
      // null, not "": back to the global badge (new chapters), not a blank one.
      action.setBadgeText({ tabId, text: null })?.catch?.(() => {});
      action.setTitle?.({ tabId, title: "" })?.catch?.(() => {});
    }, BADGE_MS);
  } catch {
    // The tab may have closed; the save itself already happened.
  }
}

async function saveChapterFromTab(tab) {
  if (!tab?.id) return null;
  if (!/^https?:/.test(tab.url || "")) {
    await showSaveResult(tab.id, false, "Novel Tracker can only save chapters on web pages.");
    return null;
  }
  try {
    const metadata = await readTabMetadata(extensionApi.scripting, tab);
    if (!metadata?.lastReadChapterUrl) throw new Error("No chapter information on this page");
    const saved = await runLibraryWrite(saveChapterFromPage, metadata);
    reportLastTracked(saved, "manual");
    const label = [saved?.title, saved?.lastReadChapterLabel].filter(Boolean).join(" · ");
    await showSaveResult(tab.id, true, `Saved to Novel Tracker: ${label}`);
    return saved;
  } catch (error) {
    console.warn("Novel Tracker could not save this tab", error);
    await showSaveResult(tab.id, false, "Novel Tracker could not read this page. Try the popup instead.");
    return null;
  }
}

function createSaveMenu() {
  const menus = extensionApi.contextMenus;
  if (!menus?.create) return;
  // removeAll first: onInstalled and onStartup can both run in one session,
  // and creating an existing id throws.
  menus.removeAll(() => {
    menus.create({ id: SAVE_MENU_ID, title: "Save chapter to Novel Tracker", contexts: ["page"] }, () => {
      void extensionApi.runtime.lastError;
    });
  });
}

extensionApi.commands?.onCommand?.addListener((command, tab) => {
  // Every supported browser passes the tab (Firefox since 126; the minimum is 140).
  if (command === SAVE_COMMAND) saveChapterFromTab(tab);
});

extensionApi.contextMenus?.onClicked?.addListener((info, tab) => {
  if (info.menuItemId === SAVE_MENU_ID) saveChapterFromTab(tab);
});

// Playwright can press neither extension shortcuts nor browser context-menu
// items, so the e2e suite drives the shared handler through this instead.
globalThis.novelTrackerSaveChapterFromTab = saveChapterFromTab;

extensionApi.runtime.onInstalled?.addListener(createSaveMenu);
extensionApi.runtime.onStartup?.addListener(createSaveMenu);
