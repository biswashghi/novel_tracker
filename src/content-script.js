(function () {
  const extensionApi = globalThis.browser || globalThis.chrome;
  let lastProcessedUrl = "";
  let excludedUrl = "";
  let debounceId = null;
  let extensionAvailable = true;
  let readinessUrl = "";
  let readinessAttempts = 0;
  let observer = null;
  const metadata = globalThis.NovelTrackerPageMetadata;
  const adapter = metadata.parserFor(new URL(window.location.href)).parser;
  const MAX_READINESS_ATTEMPTS = adapter?.readinessAttempts ?? 12;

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

  function readingArea() {
    const root = metadata.readerRoot(document, new URL(window.location.href));
    const rect = root !== document && root.getBoundingClientRect();
    // A hidden or still empty container cannot define a useful range.
    const scoped = rect && rect.height > 0;
    const start = scoped ? rect.top + window.scrollY : 0;
    const height = scoped ? rect.height : document.documentElement.scrollHeight;
    const range = Math.max(0, height - window.innerHeight);
    const fraction = range ? Math.max(0, Math.min(1, (window.scrollY - start) / range)) : 0;
    return { range, fraction, visible: !scoped || (rect.bottom > 0 && rect.top < window.innerHeight) };
  }

  function releaseIfMostlyRead() {
    if (!held || held.url !== window.location.href) return;
    const { range, fraction } = readingArea();
    const read = range < SHORT_PAGE_PX ? held.visibleMs >= SHORT_PAGE_VISIBLE_MS : fraction >= MOSTLY_READ_FRACTION;
    if (!read) return;
    const { payload, url } = held;
    const elapsed = unsentUrl === url ? unsentSeconds : 0;
    if (elapsed) unsentSeconds = 0;
    held = null;
    sendAutoProgress(payload, elapsed);
  }

  // Reading time for the local stats: seconds in view while the reader has
  // scrolled, typed or moved within the last minute.
  const ACTIVE_WINDOW_MS = 60_000;
  let lastActivityAt = Date.now();
  let unsentSeconds = 0;
  let unsentUrl = window.location.href;

  for (const type of ["scroll", "keydown", "pointermove", "touchstart", "wheel"]) {
    window.addEventListener(type, () => {
      lastActivityAt = Date.now();
    }, { passive: true });
  }

  function reportTime(url, seconds) {
    while (seconds > 0) {
      const payload = { url, seconds: Math.min(seconds, 600) };
      seconds -= payload.seconds;
      Promise.resolve(extensionApi.runtime.sendMessage({ type: "novel-tracker:reading-time", payload })).catch(() => {});
    }
  }

  function flushReadingTime() {
    if (held?.url === unsentUrl) return;
    if (!unsentSeconds || !canUseExtensionRuntime()) return;
    const seconds = unsentSeconds;
    unsentSeconds = 0;
    try {
      reportTime(unsentUrl, seconds);
    } catch {
      // An invalidated context drops the time; nothing else depends on it.
    }
  }

  const timers = [];

  timers.push(window.setInterval(() => {
    // The page's own history calls never reach this isolated world, so a
    // single-page chapter change shows up here (or in the observer) instead.
    if (window.location.href !== lastProcessedUrl && !debounceId) scheduleProgressUpdate();
    if (document.visibilityState !== "visible" || Date.now() - lastActivityAt > ACTIVE_WINDOW_MS) return;
    if (unsentUrl !== window.location.href) {
      flushReadingTime();
      unsentSeconds = 0;
      unsentUrl = window.location.href;
    }
    if (unsentUrl === excludedUrl || !readingArea().visible) return;
    unsentSeconds += 1;
    if (unsentSeconds >= 60) flushReadingTime();
  }, 1000));

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushReadingTime();
  });
  window.addEventListener("pagehide", flushReadingTime);

  window.addEventListener("scroll", releaseIfMostlyRead, { passive: true });
  timers.push(window.setInterval(() => {
    if (!held || document.visibilityState !== "visible") return;
    if (readingArea().visible) held.visibleMs += 1000;
    releaseIfMostlyRead();
  }, 1000));

  // After an extension update or reload this copy can never reach it again.
  function invalidate() {
    extensionAvailable = false;
    for (const timer of timers) window.clearInterval(timer);
    observer?.disconnect();
  }

  function canUseExtensionRuntime() {
    if (!extensionAvailable) {
      return false;
    }

    try {
      if (extensionApi?.runtime?.id) return true;
      invalidate();
      return false;
    } catch (error) {
      if (String(error?.message || error).includes("Extension context invalidated")) {
        invalidate();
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

    const payload = metadata.extractPageMetadata();

    // A parser can recognise a site page that is not a chapter (AO3's
    // chapter index, kudos, bookmarks): never move a bookmark to it.
    excludedUrl = payload?.isChapterPage === false || payload?.autoProgressReady === false ? currentUrl : "";
    if (payload?.isChapterPage === false) {
      held = null;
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

  function sendAutoProgress(payload, elapsed = 0) {
    if (!canUseExtensionRuntime()) return;
    try {
      Promise.resolve(extensionApi.runtime.sendMessage({
        type: "novel-tracker:auto-progress",
        payload
      })).then((result) => {
        if (result?.error) throw new Error(result.error);
        if (elapsed && result?.novel) reportTime(payload.lastReadChapterUrl, elapsed);
      }).catch((error) => {
        if (String(error?.message || error).includes("Extension context invalidated")) invalidate();
        else console.warn("Novel Tracker could not save reading progress", error);
      });
    } catch (error) {
      if (String(error?.message || error).includes("Extension context invalidated")) {
        invalidate();
        return;
      }

      throw error;
    }
  }

  function scheduleProgressUpdate() {
    window.clearTimeout(debounceId);
    debounceId = window.setTimeout(() => {
      debounceId = null;
      settingsReady.then(sendProgressUpdate);
    }, 350);
  }

  window.addEventListener("popstate", scheduleProgressUpdate);
  window.addEventListener("hashchange", scheduleProgressUpdate);

  observer = new MutationObserver(() => {
    if (window.location.href !== lastProcessedUrl && !debounceId) {
      scheduleProgressUpdate();
    }
  });

  observer.observe(document.documentElement, {
    childList: true,
    subtree: true
  });

  scheduleProgressUpdate();
})();
