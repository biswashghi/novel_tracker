(function () {
  const extensionApi = globalThis.browser || globalThis.chrome;
  let lastProcessedUrl = "";
  let debounceId = null;
  let extensionAvailable = true;
  let readinessUrl = "";
  let readinessAttempts = 0;
  const MAX_READINESS_ATTEMPTS = 12;

  // "Count a chapter once I've read most of it": the bookmark moves when the
  // reader gets near the end, not when the page opens. A page too short to
  // scroll counts after a while in view instead.
  const READING_SETTINGS_KEY = "novel-tracker:reading-settings";
  const MOSTLY_READ_FRACTION = 0.85;
  const SHORT_PAGE_PX = 200;
  const SHORT_PAGE_VISIBLE_MS = 15_000;
  let countWhenMostlyRead = false;
  let held = null;

  // Progress waits for the setting, or the first page could move the bookmark early.
  const settingsReady = Promise.resolve()
    .then(() => extensionApi.storage?.local?.get(READING_SETTINGS_KEY))
    .then((stored) => {
      countWhenMostlyRead = Boolean(stored?.[READING_SETTINGS_KEY]?.countWhenMostlyRead);
    })
    .catch(() => {});
  try {
    extensionApi.storage?.onChanged?.addListener((changes, areaName) => {
      if (areaName === "local" && READING_SETTINGS_KEY in changes) {
        countWhenMostlyRead = Boolean(changes[READING_SETTINGS_KEY].newValue?.countWhenMostlyRead);
      }
    });
  } catch {
    // An invalidated context: auto-progress stops anyway.
  }

  function scrolledFraction() {
    const range = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    return range ? window.scrollY / range : 1;
  }

  function releaseIfMostlyRead() {
    if (!held || held.url !== window.location.href) return;
    const short = document.documentElement.scrollHeight - window.innerHeight < SHORT_PAGE_PX;
    const read = short ? held.visibleMs >= SHORT_PAGE_VISIBLE_MS : scrolledFraction() >= MOSTLY_READ_FRACTION;
    if (!read) return;
    const { payload } = held;
    held = null;
    sendAutoProgress(payload);
  }

  window.addEventListener("scroll", releaseIfMostlyRead, { passive: true });
  window.setInterval(() => {
    if (!held || document.visibilityState !== "visible") return;
    held.visibleMs += 1000;
    releaseIfMostlyRead();
  }, 1000);

  function canUseExtensionRuntime() {
    if (!extensionAvailable) {
      return false;
    }

    try {
      return Boolean(extensionApi?.runtime?.id);
    } catch (error) {
      if (String(error?.message || error).includes("Extension context invalidated")) {
        extensionAvailable = false;
        return false;
      }

      throw error;
    }
  }

  function sendProgressUpdate() {
    const currentUrl = window.location.href;
    if (!currentUrl.startsWith("http") || currentUrl === lastProcessedUrl) {
      return;
    }

    if (!canUseExtensionRuntime()) {
      return;
    }

    const payload = globalThis.NovelTrackerPageMetadata.extractPageMetadata();

    // A parser can recognise a site page that is not a chapter (AO3's
    // chapter index, kudos, bookmarks): never move a bookmark to it.
    if (payload?.isChapterPage === false) {
      lastProcessedUrl = currentUrl;
      return;
    }

    if (payload?.autoProgressReady === false) {
      if (readinessUrl !== currentUrl) {
        readinessUrl = currentUrl;
        readinessAttempts = 0;
      }

      if (readinessAttempts < MAX_READINESS_ATTEMPTS) {
        readinessAttempts += 1;
        scheduleProgressUpdate();
      } else {
        // Do not send guessed metadata for a page that never became ready,
        // and stop retrying until its URL changes.
        lastProcessedUrl = currentUrl;
      }
      return;
    }

    lastProcessedUrl = currentUrl;
    readinessUrl = "";
    readinessAttempts = 0;

    if (countWhenMostlyRead) {
      held = { url: currentUrl, payload, visibleMs: 0 };
      releaseIfMostlyRead();
      return;
    }
    sendAutoProgress(payload);
  }

  function sendAutoProgress(payload) {
    if (!canUseExtensionRuntime()) return;
    try {
      Promise.resolve(extensionApi.runtime.sendMessage({
        type: "novel-tracker:auto-progress",
        payload
      })).catch((error) => {
        if (String(error?.message || error).includes("Extension context invalidated")) {
          extensionAvailable = false;
        }
      });
    } catch (error) {
      if (String(error?.message || error).includes("Extension context invalidated")) {
        extensionAvailable = false;
        return;
      }

      throw error;
    }
  }

  function scheduleProgressUpdate() {
    window.clearTimeout(debounceId);
    debounceId = window.setTimeout(() => settingsReady.then(sendProgressUpdate), 350);
  }

  const originalPushState = history.pushState;
  history.pushState = function pushState(...args) {
    const result = originalPushState.apply(this, args);
    scheduleProgressUpdate();
    return result;
  };

  const originalReplaceState = history.replaceState;
  history.replaceState = function replaceState(...args) {
    const result = originalReplaceState.apply(this, args);
    scheduleProgressUpdate();
    return result;
  };

  window.addEventListener("popstate", scheduleProgressUpdate);
  window.addEventListener("hashchange", scheduleProgressUpdate);

  const observer = new MutationObserver(() => {
    if (window.location.href !== lastProcessedUrl) {
      scheduleProgressUpdate();
    }
  });

  observer.observe(document.documentElement, {
    childList: true,
    subtree: true
  });

  scheduleProgressUpdate();
})();
