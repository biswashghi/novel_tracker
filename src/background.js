import { API_ROUTES } from "./lib/api-version.js";
import {
  autoUpdateNovelProgress,
  deleteNovel,
  findNovelByChapterUrl,
  getNovels,
  getLibraryView,
  getSyncState,
  hasLocalLibraryData,
  isLibraryStorageKey,
  linkNovel,
  restoreNovel,
  saveChapterFromPage,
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
import { createApiClient, createQueuedTask, readingTimeWrites, deleteAccount, getSyncStatus, libraryWrites, syncNow } from "./lib/sync-service.js";
import { reportLastTracked } from "./lib/last-tracked.js";
import { addReadingTime, pruneReadingTime, READING_TIME_KEY } from "./lib/reading-time.js";
import { matchesChapterSource, chaptersToAnnounce, checkNewChapters, countCardsWithNewChapters, NEW_CHAPTER_SETTINGS_KEY, NEW_CHAPTERS_KEY, newChapters } from "./lib/new-chapters.js";

const extensionApi = getExtensionApi();

/**
 * Every library mutation runs here, one at a time.
 *
 * The popup and options pages are thin clients that message in rather than
 * writing storage themselves: each mutation is a read-modify-write of the
 * sync state, so two contexts writing concurrently (a background
 * auto-progress landing while the user clicks Save) would let the later write
 * clobber the earlier one's pendingMutations and silently drop sync
 * operations. The queue extends that guarantee to the
 * background's own concurrent handlers.
 */

// A Map, not an object literal: an object would answer to inherited keys like
// "constructor" for message types that were never registered.
const LIBRARY_WRITES = new Map([
  ["novel-tracker:auto-progress", (payload) => autoUpdateNovelProgress(payload)],
  ["novel-tracker:library-upsert", (payload) => upsertNovel(payload)],
  // A chapter shared to the iPhone app, handed over by app-bridge.js.
  ["novel-tracker:library-save-shared", (payload) => saveChapterFromPage(payload)],
  ["novel-tracker:library-update", (payload) => updateNovel(payload?.id, payload?.patch, payload?.expectedHead, payload?.expectedGeneration)],
  ["novel-tracker:library-delete", (payload) => deleteNovel(payload?.id)],
  ["novel-tracker:library-restore", (payload) => restoreNovel(payload?.id)],
  ["novel-tracker:library-import", (payload) => importNovelsJson(payload?.text, payload?.recoverEdits === true)],
  ["novel-tracker:library-link", (payload) => linkNovel(payload?.id, payload?.aliasOf)]
]);

// Content scripts run inside the sites' own pages, so they may report reading
// but never manage the library or the account.
const PAGE_MESSAGES = new Set([
  "novel-tracker:auto-progress",
  "novel-tracker:reading-time"
]);

function fromExtensionPage(sender) {
  return sender?.url ? sender.url.startsWith(extensionApi.runtime.getURL("")) : !sender?.tab;
}

// Coalesce a burst of library writes into one sync.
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
  if (result?.updated === false) return result;
  storageFull = false;
  // Invalidate immediately, before storage.onChanged arrives.
  novelsCache = null;
  // storage.js announces pending work with a runtime message, which a service
  // worker never receives from itself — schedule the sync here instead.
  scheduleSync();
  scheduleBadgeRefresh();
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

function pruneReadingHistory() {
  return readingTimeWrites(async () => {
    const storage = extensionApi.storage.local;
    const current = (await storage.get(READING_TIME_KEY))[READING_TIME_KEY];
    if (!current?.novels) return;
    const { novels, deleted } = await getLibraryView();
    const next = pruneReadingTime(current, [...novels, ...deleted]);
    if (next !== current) await storage.set({ [READING_TIME_KEY]: next });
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
    case "novel-tracker:library-bootstrap":
      await libraryWrites(getSyncState);
      return { ready: true };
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
      await confirmPendingAccount(message.payload?.pendingId);
      await syncNow().catch(() => {});
      return accountSnapshot();
    case "novel-tracker:account-cancel":
      await cancelPendingAccount(message.payload?.pendingId);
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
    case "novel-tracker:sync-pending":
      scheduleSync();
      return { accepted: true };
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

const CATALOG_TIMEOUT_MS = 8_000;
const BADGE_DEBOUNCE_MS = 500;
const BADGE_COLORS = Object.freeze({ saved: "#597565", error: "#aa4e46", chapters: "#1b6065" });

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
      method: "POST", body: JSON.stringify({ works }), signal: AbortSignal.timeout(CATALOG_TIMEOUT_MS)
    })
    : undefined;
  const next = await checkNewChapters({ novels, lookup, cache: stored[NEW_CHAPTERS_KEY], fetchImpl: globalThis.fetch.bind(globalThis) });
  const current = await getNovels();
  const active = new Map(current.map((novel) => [novel.id, novel]));
  for (const [id, entry] of Object.entries(next.novels)) {
    if (!active.has(id) || !matchesChapterSource(active.get(id), entry)) delete next.novels[id];
  }
  // Check the current settings after the last asynchronous library read.
  const settings = (await storage.get(NEW_CHAPTER_SETTINGS_KEY))[NEW_CHAPTER_SETTINGS_KEY];
  if (settings?.enabled === false) return;
  const alerts = settings?.notify ? chaptersToAnnounce(current, stored[NEW_CHAPTERS_KEY], next) : [];
  // Keep the announced destination across worker restarts and silent refreshes.
  if (settings?.notify) {
    const previous = stored[NEW_CHAPTERS_KEY];
    const targets = new Map(Object.entries(previous?.notificationUrls || {}));
    for (const id of targets.keys()) {
      if (!active.has(id) || !matchesChapterSource(active.get(id), previous.novels?.[id])) targets.delete(id);
    }
    if (alerts.length <= MAX_NOTIFICATIONS) {
      for (const alert of alerts) targets.set(alert.novel.id, (alert.next || alert.latest).url);
    }
    if (targets.size) next.notificationUrls = Object.fromEntries(targets);
  }
  await storage.set({ [NEW_CHAPTERS_KEY]: next });
  if (alerts.length) await announce(alerts).catch(() => {});
});

async function refreshNewChapterBadge() {
  const action = extensionApi.action;
  if (!action?.setBadgeText) return;
  const stored = await extensionApi.storage.local.get([NEW_CHAPTER_SETTINGS_KEY, NEW_CHAPTERS_KEY]);
  if (storageFull) {
    await action.setBadgeBackgroundColor?.({ color: BADGE_COLORS.error });
    await action.setBadgeText({ text: "!" });
    await action.setTitle?.({ title: "Novel Tracker can't save: this browser's extension storage is full" });
    warnedStorageFull = true;
    return;
  }
  const checked = stored[NEW_CHAPTER_SETTINGS_KEY]?.enabled === false ? {} : stored[NEW_CHAPTERS_KEY]?.novels || {};
  const count = countCardsWithNewChapters(await cachedNovels(), (novel) => newChapters(novel, checked[novel.id]));
  await action.setBadgeBackgroundColor?.({ color: BADGE_COLORS.chapters });
  await action.setBadgeText({ text: count ? String(count) : "" });
  if (warnedStorageFull) {
    warnedStorageFull = false;
    await action.setTitle?.({ title: "" });
  }
}

// One recount per burst: a chapter change writes the library several times.
let badgeTimer = null;
function scheduleBadgeRefresh() {
  clearTimeout(badgeTimer);
  badgeTimer = setTimeout(() => refreshNewChapterBadge().catch(() => {}), BADGE_DEBOUNCE_MS);
}

extensionApi.storage.onChanged?.addListener((changes, areaName) => {
  if (areaName !== "local") return;
  const libraryChanged = Object.keys(changes).some(isLibraryStorageKey);
  if (libraryChanged) novelsCache = null;
  // Reading the newest chapter clears its count, so the badge follows the
  // library too, not only the next check.
  if (libraryChanged || NEW_CHAPTERS_KEY in changes || NEW_CHAPTER_SETTINGS_KEY in changes) scheduleBadgeRefresh();
});

extensionApi.notifications?.onClicked?.addListener(async (notificationId) => {
  if (!notificationId.startsWith(NOTIFICATION_PREFIX)) return;
  extensionApi.notifications.clear(notificationId);
  const novelId = notificationId.slice(NOTIFICATION_PREFIX.length);
  const cache = (await extensionApi.storage.local.get(NEW_CHAPTERS_KEY))[NEW_CHAPTERS_KEY];
  const targets = cache?.notificationUrls;
  const url = targets && Object.hasOwn(targets, novelId) && targets[novelId];
  await extensionApi.tabs.create({ url: url || extensionApi.runtime.getURL("options.html") });
});

// Checked on every worker start, not only on install: browsers may drop
// alarms when they restart or update the extension.
const scheduledTasks = new Map([
  ["novel-tracker:sync", { periodInMinutes: 15, run: runPeriodicSync }],
  ["novel-tracker:new-chapters", { periodInMinutes: 30, run: checkForNewChapters }]
]);

function runPeriodicSync() {
  syncNow().catch(() => {});
  pruneReadingHistory().catch(() => {});
}

async function ensureAlarms() {
  const alarms = extensionApi.alarms;
  if (!alarms) return;
  for (const [name, { periodInMinutes }] of scheduledTasks) {
    if (!(await alarms.get(name))) await alarms.create(name, { periodInMinutes });
  }
}

ensureAlarms().catch((error) => console.warn("Novel Tracker could not schedule background checks", error));

extensionApi.runtime.onStartup?.addListener(() => {
  runPeriodicSync();
  refreshNewChapterBadge().catch(() => {});
});
extensionApi.runtime.onInstalled?.addListener(() => {
  syncNow().catch(() => {});
});
extensionApi.alarms?.onAlarm.addListener((alarm) => {
  const task = scheduledTasks.get(alarm.name);
  if (task) Promise.resolve(task.run()).catch(() => {});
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
    await action.setBadgeBackgroundColor?.({ tabId, color: ok ? BADGE_COLORS.saved : BADGE_COLORS.error });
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
