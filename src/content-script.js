(function () {
  const extensionApi = globalThis.browser || globalThis.chrome;
  let restoreUrl = window.location.href;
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
    return { root: scoped ? root : document, start, range, fraction,
      visible: !scoped || (rect.bottom > 0 && rect.top < window.innerHeight) };
  }

  function releaseIfMostlyRead() {
    if (!held || held.url !== window.location.href) return;
    const { range, fraction } = readingArea();
    const read = range < SHORT_PAGE_PX ? held.visibleMs >= SHORT_PAGE_VISIBLE_MS : fraction >= MOSTLY_READ_FRACTION;
    if (!read) return;
    const { payload } = held;
    held = null;
    sendAutoProgress(payload);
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

  function flushReadingTime() {
    if (!unsentSeconds || !canUseExtensionRuntime()) return;
    const payload = { url: unsentUrl, seconds: unsentSeconds };
    unsentSeconds = 0;
    try {
      Promise.resolve(extensionApi.runtime.sendMessage({ type: "novel-tracker:reading-time", payload })).catch(() => {});
    } catch {
      // An invalidated context drops the time; nothing else depends on it.
    }
  }

  const timers = [];
  let scrolledSinceCapture = false;
  let rememberedPosition = null;
  window.addEventListener("scroll", () => {
    scrolledSinceCapture = true;
  }, { passive: true });

  timers.push(window.setInterval(() => {
    // The page's own history calls never reach this isolated world, so a
    // single-page chapter change shows up here (or in the observer) instead.
    if (window.location.href !== lastProcessedUrl && !debounceId) scheduleProgressUpdate();
    if (scrolledSinceCapture && window.location.href === lastProcessedUrl && lastProcessedUrl !== excludedUrl) {
      scrolledSinceCapture = false;
      rememberedPosition = capturePosition();
    }
    if (document.visibilityState !== "visible" || Date.now() - lastActivityAt > ACTIVE_WINDOW_MS) return;
    if (unsentUrl !== window.location.href) {
      flushReadingTime();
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
    if (rememberedPosition && rememberedPosition.url !== currentUrl) {
      if (rememberedPosition.url !== excludedUrl) sendPosition(rememberedPosition);
      rememberedPosition = null;
    }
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

    if (restoreUrl === currentUrl) restorePosition();
    restoreUrl = "";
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
        if (String(error?.message || error).includes("Extension context invalidated")) invalidate();
      });
    } catch (error) {
      if (String(error?.message || error).includes("Extension context invalidated")) {
        invalidate();
        return;
      }

      throw error;
    }
  }

  /* Reading position: where in the chapter the reader stopped. */

  const MIN_PARAGRAPH_CHARS = 40;
  let lastSentPosition = null;

  function paragraphs(root) {
    return [...root.querySelectorAll("p")].filter((node) =>
      node.textContent.trim().length >= MIN_PARAGRAPH_CHARS &&
      !node.closest("nav, aside, footer, [hidden], [aria-hidden=true], .comments, #comments, .advertisement"));
  }

  // FNV-1a over the opening text: tells the paragraph apart after ads or
  // comments shift how many paragraphs come before it.
  function paragraphHash(node) {
    const text = node.textContent.trim().slice(0, 200);
    let hash = 0x811c9dc5;
    for (let index = 0; index < text.length; index += 1) hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193) >>> 0;
    return hash.toString(16);
  }

  function capturePosition() {
    const { root, fraction } = readingArea();
    const list = paragraphs(root);
    const paragraph = list.findIndex((node) => node.getBoundingClientRect().bottom > 0);
    return {
      url: window.location.href,
      paragraph,
      hash: paragraph >= 0 ? paragraphHash(list[paragraph]) : "",
      fraction
    };
  }

  function sendMessage(type, payload) {
    if (!canUseExtensionRuntime()) return Promise.resolve(null);
    try {
      return Promise.resolve(extensionApi.runtime.sendMessage({ type, payload })).catch((error) => {
        if (String(error?.message || error).includes("Extension context invalidated")) invalidate();
        return null;
      });
    } catch (error) {
      if (String(error?.message || error).includes("Extension context invalidated")) invalidate();
      return Promise.resolve(null);
    }
  }

  // Sent when the page is left or hidden, not while scrolling: one synced
  // change per sitting rather than a stream of them.
  function sendPosition(position) {
    if (lastSentPosition?.url === position.url && Math.abs(lastSentPosition.fraction - position.fraction) < 0.01) return;
    lastSentPosition = position;
    sendMessage("novel-tracker:reading-position-save", position);
  }

  function savePosition() {
    if (!window.location.href.startsWith("http") || window.location.href === excludedUrl) return;
    rememberedPosition = null;
    sendPosition(capturePosition());
  }

  function showResumedNote() {
    const host = document.createElement("div");
    host.style.cssText = "position:fixed;left:50%;bottom:20px;transform:translateX(-50%);z-index:2147483647;";
    const shadow = host.attachShadow({ mode: "closed" });
    shadow.innerHTML = `<style>
      div{display:flex;gap:12px;align-items:center;padding:10px 14px;border-radius:12px;background:#11343c;color:#f7f2ea;
        font:500 14px/1.3 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;box-shadow:0 12px 32px -12px rgba(0,0,0,.45);transition:opacity .3s}
      button{border:0;padding:0;background:none;color:#f0b48f;font:inherit;cursor:pointer;text-decoration:underline}
    </style><div role="status">Back where you left off <button type="button">Start of chapter</button></div>`;
    shadow.querySelector("button").addEventListener("click", () => {
      window.scrollTo({ top: adapter?.chapterAnchor ? readingArea().start : 0 });
      host.remove();
    });
    document.documentElement.append(host);
    window.setTimeout(() => {
      shadow.querySelector("div").style.opacity = "0";
      window.setTimeout(() => host.remove(), 400);
    }, 5000);
  }

  // A browser fragment jump can place a forum post far below the page top.
  function atChapterStart() {
    if (!window.location.hash) return window.scrollY <= 50;
    if (!adapter?.chapterAnchor) return false;
    const anchor = document.getElementById(window.location.hash.slice(1));
    return window.scrollY <= 50 || (anchor && Math.abs(anchor.getBoundingClientRect().top) <= 50);
  }

  async function restorePosition() {
    if (!atChapterStart()) return;
    const position = await sendMessage("novel-tracker:reading-position", { url: window.location.href });
    if (!position?.url || position.fraction < 0.02 || position.fraction > 0.98) return;
    for (let attempt = 0; attempt < 10; attempt += 1) {
      if (!atChapterStart() || window.location.href !== position.url) return;
      const { root, start, range } = readingArea();
      const list = paragraphs(root);
      // Old bookmarks may count introductory paragraphs outside the reader.
      const match = position.hash && list.find((node) => paragraphHash(node) === position.hash);
      if (match || list.length > position.paragraph || attempt === 9) {
        const target = match || list[position.paragraph];
        if (target) target.scrollIntoView({ block: "start" });
        else window.scrollTo({ top: start + position.fraction * range });
        lastSentPosition = capturePosition();
        showResumedNote();
        return;
      }
      await new Promise((resolve) => window.setTimeout(resolve, 300));
    }
  }

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") savePosition();
  });
  window.addEventListener("pagehide", savePosition);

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
