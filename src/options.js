// Reads only. Every mutation goes through the background service worker so
// there is exactly one writer for the sync blob (see background.js).
import { initAppearance } from "./appearance.js";
import { createCoverLoader } from "./lib/home-cover.js";
import { actionButton, element, icon, relativeTime, sendMessage } from "./lib/ui.js";
import { createEditForm, editorChanges, STATUS_LABELS } from "./lib/library-editor.js";
import { getLibraryView, isLibraryStorageKey } from "./lib/storage.js";
import { exportNovelsJson, MAX_IMPORT_BYTES } from "./lib/backup.js";
import { AUTH_STORAGE_KEY } from "./lib/auth.js";
import { SYNC_META_KEY } from "./lib/sync-service.js";

import { computeReadingHeatmap, computeReadingStats } from "./lib/reading-stats.js";
import { novelsToCsv } from "./lib/csv.js";
import { chaptersRead as countChaptersRead, SORT_MODES, sortNovels } from "./lib/library-sort.js";
import { readingWorks } from "./lib/linked-novels.js";
import { FEATURE_REQUEST_URL, siteRequestUrl } from "./lib/requests.js";
import { fillTrackingTag, trackingMode } from "./lib/tracking.js";
import { siteForUrl } from "./sites/index.js";
import { resumePoint } from "./sites/identity.js";

import { getExtensionApi, getStorageLocal } from "./lib/extension-api.js";
import { groupNewChapters, NEW_CHAPTER_SETTINGS_KEY, NEW_CHAPTER_SITE_NAMES, NEW_CHAPTERS_KEY, newChapters } from "./lib/new-chapters.js";
import { estimateMinutes, formatMinutes, READING_TIME_KEY, readingSecondsThisWeek } from "./lib/reading-time.js";
import { initAccount } from "./lib/account-ui.js";

const library = document.querySelector("#library");
const trash = document.querySelector("#trash");
const trashSummary = document.querySelector("#trash-summary");
const trashList = document.querySelector("#trash-list");
const toast = document.querySelector("#toast");

const findCovers = document.querySelector("#find-covers");
const coverLoader = createCoverLoader(findCovers);
const COVER_KEY = "novel-tracker:find-covers";
try {
  findCovers.checked = localStorage.getItem(COVER_KEY) !== "off";
} catch {
  // Keep the default for this tab.
}
findCovers.addEventListener("change", () => {
  try {
    localStorage.setItem(COVER_KEY, findCovers.checked ? "on" : "off");
  } catch {
    // Still apply it in this tab.
  }
  render(true);
});

const searchInput = document.querySelector("#search");
const statusFilter = document.querySelector("#status-filter");
const tagFilter = document.querySelector("#tag-filter");
const sortSelect = document.querySelector("#sort");

const statStreak = document.querySelector("#stat-streak");
const statWeek = document.querySelector("#stat-week");
const statWeekLabel = document.querySelector("#stat-week-label");
let readingTime = {};
const statMonth = document.querySelector("#stat-month");
const statCompleted = document.querySelector("#stat-completed");
const statTotal = document.querySelector("#stat-total");

const activity = document.querySelector("#reading-activity");
const activitySummary = document.querySelector("#activity-summary");
const activityGrid = document.querySelector("#activity-grid");

const exportJsonButton = document.querySelector("#export-json");
const exportCsvButton = document.querySelector("#export-csv");
const importJsonButton = document.querySelector("#import-json");
const importFileInput = document.querySelector("#import-file");

let novels = [];
let newChapterChecks = true;
let animateEntrance = true;

/* =========================================================
   DATE FORMATTING
========================================================= */

const dateTimeFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

function formatDate(value) {
  try {
    return dateTimeFormat.format(new Date(value));
  } catch {
    return "Unknown time";
  }
}

function formatRelativeDate(value) {
  return relativeTime(value, 7, formatDate) || "Unknown time";
}

/* =========================================================
   FILTERING
========================================================= */

function currentFilter() {
  const query = searchInput.value.trim().toLowerCase();
  const status = statusFilter.value;
  const tag = tagFilter.value;
  return (novel) => {
    const tags = novel.tags || [];

    const searchMatch = !query ||
      novel.title.toLowerCase().includes(query) ||
      novel.sourceSite.toLowerCase().includes(query) ||
      tags.some((item) => item.toLowerCase().includes(query)) ||
      (novel.notes || "").toLowerCase().includes(query);

    const statusMatch = status === "all" || novel.status === status;
    const tagMatch = tag === "" || tags.includes(tag);

    return searchMatch && statusMatch && tagMatch;
  };
}


/* =========================================================
   TAG FILTER OPTIONS
========================================================= */

function populateTagFilter(items) {
  const tags = new Set();
  for (const novel of items) {
    for (const tag of novel.tags || []) tags.add(tag);
  }

  const sorted = [...tags].sort((a, b) => a.localeCompare(b));
  const previous = tagFilter.value;

  tagFilter.replaceChildren();
  const allOption = element("option", "", "All");
  allOption.value = "";
  tagFilter.append(allOption);

  for (const tag of sorted) {
    const option = element("option", "", tag);
    option.value = tag;
    tagFilter.append(option);
  }

  tagFilter.value = sorted.includes(previous) ? previous : "";
}

/* =========================================================
   READING STATS
========================================================= */

function renderStats(items) {
  const stats = computeReadingStats(items);
  statStreak.textContent = String(stats.streakDays);
  statWeek.textContent = String(stats.chaptersThisWeek);
  renderWeeklyMinutes();
  statMonth.textContent = String(stats.chaptersThisMonth);
  statCompleted.textContent = String(stats.completedCount);
  statTotal.textContent = String(stats.totalNovels);
}

function renderWeeklyMinutes() {
  const minutes = Math.round(readingSecondsThisWeek(readingTime) / 60);
  statWeekLabel.textContent = minutes ? `Read this week · ${formatMinutes(minutes).replaceAll(" ", "\u00a0")}` : "Read this week";
}

/* =========================================================
   READING ACTIVITY HEATMAP
========================================================= */

const ACTIVITY_WEEKS = 52;
const WEEKDAY_LABELS = ["", "Mon", "", "Wed", "", "Fri", ""];

function parseDayKey(key) {
  const [year, month, day] = key.split("-").map(Number);
  return new Date(year, month - 1, day);
}

function renderActivity(items) {
  const heatmap = computeReadingHeatmap(items, { weeks: ACTIVITY_WEEKS });
  activity.hidden = heatmap.total === 0;
  if (activity.hidden) return;

  const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;
  activitySummary.textContent =
    `${plural(heatmap.total, "chapter")} on ${plural(heatmap.activeDays, "day")} in the last year`;
  activityGrid.setAttribute("aria-label", `Reading activity: ${activitySummary.textContent}`);
  activityGrid.style.setProperty("--weeks", String(heatmap.weeks.length));

  const dayFormat = new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric" });
  const monthFormat = new Intl.DateTimeFormat(undefined, { month: "short" });
  const cells = [element("span")];

  // Row-major: a header row of month labels, then one row per weekday.
  let previousMonth = -1; // so the first column is labelled too
  for (const week of heatmap.weeks) {
    const firstDay = parseDayKey(week[0].date);
    const startsMonth = firstDay.getMonth() !== previousMonth;
    previousMonth = firstDay.getMonth();
    cells.push(element("span", "activity-label", startsMonth ? monthFormat.format(firstDay) : ""));
  }

  WEEKDAY_LABELS.forEach((label, weekday) => {
    cells.push(element("span", "activity-label", label));
    for (const week of heatmap.weeks) {
      const day = week[weekday];
      const cell = element("span", "activity-cell");
      cell.dataset.level = String(day.level);
      if (day.future) {
        cell.classList.add("is-future");
      } else {
        const date = dayFormat.format(parseDayKey(day.date));
        cell.title = day.count ? `${plural(day.count, "chapter")} · ${date}` : `No chapters · ${date}`;
      }
      cells.push(cell);
    }
  });

  activityGrid.replaceChildren(...cells);
  activitySummary.dataset.total = activitySummary.textContent;

  // Newest weeks are on the right; show them first where the grid scrolls.
  const scroller = activityGrid.parentElement;
  scroller.scrollLeft = scroller.scrollWidth;
}

// Hovering a day shows its count in the summary line; leaving restores the total.
activityGrid.addEventListener("mouseover", (event) => {
  const cell = event.target.closest(".activity-cell[title]");
  if (cell) activitySummary.textContent = cell.title;
});
activityGrid.addEventListener("mouseleave", () => {
  activitySummary.textContent = activitySummary.dataset.total || "";
});

/* =========================================================
   DOM HELPERS
========================================================= */

function iconButton(label, action, iconName, className = "") {
  const node = element("button", `icon-button ${className}`.trim());
  node.type = "button";
  node.dataset.action = action;
  node.title = label;
  node.setAttribute("aria-label", label);
  node.append(icon(iconName));
  return node;
}

/* =========================================================
   CARD
========================================================= */

function createCard(novel, { expanded = false, preview = false }) {
  const article = element("article", "card");
  article.dataset.id = novel.id;

  // Keep a book recognisable across sorts, devices and failed image loads.
  let hue = 0;
  for (const char of novel.title) hue = (hue * 31 + char.codePointAt(0)) % 360;
  article.style.setProperty("--book-hue", String(hue));

  const fallbackCover = novel.title
    .split(/\s+/)
    .filter((word) => /[\p{L}\p{N}]/u.test(word))
    .slice(0, 2)
    .map((part) => part[0] || "")
    .join("")
    .toUpperCase();

  const historyEntries = novel.chapterHistory || [];

  // Cover
  const cover = element("div", "cover");
  function showCover(url, saved = false) {
    const image = document.createElement("img");
    image.alt = `${novel.title} cover`;
    image.referrerPolicy = "no-referrer";
    image.addEventListener("error", () => {
      cover.textContent = fallbackCover;
      if (!preview && saved && cover.isConnected) coverLoader.observe(cover, novel, showCover);
    }, { once: true });
    image.src = url;
    cover.replaceChildren(image);
  }
  if (novel.coverImageUrl && !/favicon/i.test(novel.coverImageUrl)) {
    showCover(novel.coverImageUrl, true);
  } else {
    cover.textContent = fallbackCover;
    if (!preview) coverLoader.observe(cover, novel, showCover);
  }

  // Content: title, one line of meta, where you are, then actions.
  const content = element("div", "content");
  const titleRow = element("div", "title-row");
  const titleBlock = element("div", "title-block");
  const toggle = iconButton(`Details for ${novel.title}`, "details", "caret", "card-toggle");
  toggle.setAttribute("aria-expanded", String(expanded));
  titleBlock.append(element("h2", "", novel.title), toggle);

  const meta = element("div", "meta");
  const status = STATUS_LABELS[novel.status] ? novel.status : "active";
  const statusPill = element("span", "status-pill", STATUS_LABELS[status]);
  statusPill.dataset.status = status;
  const updated = element("span", "meta-updated", `Updated ${formatRelativeDate(novel.updatedAt)}`);
  updated.title = formatDate(novel.updatedAt);
  const resume = resumePoint(novel.continueFrom || novel);
  const tracking = element("span", "tracking-tag");
  fillTrackingTag(tracking, preview ? "auto" : trackingMode(resume.url), icon);
  meta.append(statusPill, tracking, element("span", "meta-source", novel.sourceSite), updated);

  if (novel.rating > 0) {
    const ratingDisplay = element("span", "rating-display");
    ratingDisplay.setAttribute("role", "img");
    ratingDisplay.setAttribute("aria-label", `Rated ${novel.rating} out of 5`);
    ratingDisplay.append(icon("star"), document.createTextNode(String(novel.rating)));
    meta.append(ratingDisplay);
  }

  titleRow.append(titleBlock, meta);
  content.append(titleRow);

  // Where you are: the chapter to continue from, which is also the card's
  // primary action. The URL lives in the button's tooltip and the edit form.
  const progress = element("div", "progress-row");
  const chapterPill = element("span", "chapter-pill");
  chapterPill.title = novel.continueFrom && novel.continueFrom.id !== novel.id
    ? `${resume.label || "Saved page"} on ${novel.continueFrom.sourceSite}` : resume.label;
  chapterPill.append(icon("bookmark"), element("span", "chapter-pill-text", resume.label || "Saved page"));
  const chaptersRead = countChaptersRead(novel);
  progress.append(chapterPill);
  if (novel.syncIssue) {
    progress.append(element("span", "sync-issue", `Saved locally · ${novel.syncIssue}. Edit to retry.`));
  }
  if (novel.newChapters) progress.append(createNewChaptersPill(novel.newChapters, novel.id));
  if (chaptersRead > 1) progress.append(element("span", "progress-count", `${chaptersRead} chapters read`));
  content.append(progress);

  // The same work read on other sites.
  if (novel.linked?.length) {
    const also = element("div", "also-on");
    also.append(element("span", "also-on-label", "Also on"));
    for (const linked of novel.linked) {
      const item = element("span", "also-on-item");
      const place = resumePoint(linked);
      const link = element("a", "", `${linked.sourceSite} · ${place.label || "Saved page"}`);
      link.href = place.url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      const unlink = element("button", "also-on-unlink", "Unlink");
      unlink.type = "button";
      unlink.dataset.action = "unlink";
      unlink.dataset.linkedId = linked.id;
      unlink.title = `Show ${linked.sourceSite} as its own card again`;
      item.append(link, unlink);
      also.append(item);
    }
    content.append(also);
  }

  // Tag chips
  if (novel.tags?.length) {
    const tagRow = element("div", "tag-chips");
    for (const tag of novel.tags) {
      const chip = element("span", "tag-chip");
      chip.append(icon("tag"), document.createTextNode(tag));
      tagRow.append(chip);
    }
    content.append(tagRow);
  }

  // Notes preview
  if (novel.notes) {
    const preview = novel.notes.length > 160 ? `${novel.notes.slice(0, 160)}…` : novel.notes;
    content.append(element("div", "notes-preview", preview));
  }

  // Actions: one clear primary, quiet icon buttons for the rest.
  const actions = element("div", "actions");
  const open = actionButton("", "open", "external", "primary-card-action");
  open.append(element("span", "continue-label", "Continue"), icon("continue", "continue-icon"));
  open.title = resume.url;
  open.setAttribute("aria-label", `Continue reading ${novel.title}`);
  actions.append(open, iconButton("Edit", "edit", "edit"), iconButton("Delete", "delete", "trash", "danger"));

  content.append(actions);

  // Chapter history
  if (historyEntries.length) {
    const details = element("details", "history");
    const summary = document.createElement("summary");
    summary.append(icon("history"), document.createTextNode(`History (${historyEntries.length})`));
    details.append(summary);

    details.addEventListener("toggle", () => {
      if (details.open && !details.querySelector(".history-list")) {
        details.append(createHistoryList(historyEntries));
      }
    });
    content.append(details);
  }

  article.append(cover, content);
  return article;
}

function createHistoryList(historyEntries) {
  const historyList = element("div", "history-list");
  // Storage already orders by read clock. Display newest first.
  for (let i = historyEntries.length - 1; i >= 0; i--) {
    const entry = historyEntries[i];
    const item = element("div", "history-item");
    const link = element("a", "", entry.label || entry.url);
    link.href = entry.url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.title = entry.url;
    item.append(link, element("span", "history-time", formatDate(entry.readAt)));
    historyList.append(item);
  }
  return historyList;
}

/* =========================================================
   EMPTY STATE
========================================================= */

function createEmptyState() {
  const empty = element("section", "empty");
  const inner = element("div", "empty-inner");
  const image = element("div", "empty-icon");
  image.append(icon("book"));

  inner.append(
    image,
    element("h2", "", "No novels here yet"),
    element("p", "", "Save a chapter with the Novel Tracker button.")
  );

  empty.append(inner);
  return empty;
}

/* =========================================================
   RECENTLY DELETED
========================================================= */

function renderTrash(items) {
  trash.hidden = !items.length;
  trashSummary.textContent = `Recently deleted (${items.length})`;
  trashList.replaceChildren();

  for (const novel of items) {
    const row = element("div", "trash-item");
    row.dataset.id = novel.id;

    const copy = element("div", "trash-copy");
    copy.append(
      element("strong", "", novel.title),
      element(
        "span",
        "",
        `${novel.sourceSite} · ${novel.lastReadChapterLabel || "Saved page"} · deleted ${formatRelativeDate(novel.deletedAt)}`
      )
    );

    const restore = actionButton("Restore", "restore", "history");
    restore.title = `Restorable until ${formatDate(novel.restoreUntil)}`;
    const actions = element("div", "actions");
    actions.append(restore);

    row.append(copy, actions);
    trashList.append(row);
  }
}

trashList.addEventListener("click", async (event) => {
  const button = event.target.closest('button[data-action="restore"]');
  const id = button?.closest(".trash-item")?.dataset.id;
  if (!id) return;

  button.disabled = true;
  try {
    await sendMessage("novel-tracker:library-restore", { id });
    await refresh();
  } catch (error) {
    button.disabled = false;
    window.alert(error.message || "Could not restore that novel.");
  }
});

/* =========================================================
   UNDO TOAST
========================================================= */

const UNDO_WINDOW_MS = 7000;
let toastTimer = null;

function hideToast() {
  window.clearTimeout(toastTimer);
  toast.hidden = true;
  toast.replaceChildren();
}

function startToastTimer() {
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(hideToast, UNDO_WINDOW_MS);
}

// Hold the toast while the pointer or keyboard focus is on it, so there is
// always time to reach Undo (WCAG 2.2.1).
toast.addEventListener("mouseenter", () => window.clearTimeout(toastTimer));
toast.addEventListener("focusin", () => window.clearTimeout(toastTimer));
toast.addEventListener("mouseleave", () => {
  if (!toast.hidden && !toast.contains(document.activeElement)) startToastTimer();
});
toast.addEventListener("focusout", (event) => {
  if (!toast.hidden && !toast.contains(event.relatedTarget)) startToastTimer();
});

function showUndoToast(novel) {
  hideToast();

  const undo = element("button", "toast-action", "Undo");
  undo.type = "button";
  undo.addEventListener("click", async () => {
    hideToast();
    try {
      await sendMessage("novel-tracker:library-restore", { id: novel.id });
      await refresh();
    } catch (error) {
      window.alert(error.message || "Could not undo that delete. It is still in Recently deleted.");
    }
  });

  toast.append(element("span", "", `Deleted "${novel.title}"`), undo);
  toast.hidden = false;
  startToastTimer();
}

/* =========================================================
   RENDER
========================================================= */

let groups = [];

// New storage data or cover settings invalidate every card. Sorting and
// filtering can keep the cards that are still on screen.
// Keep open forms (including unsaved values and their initial baseline)
// across filtering, settings changes and saves on other cards.
const drafts = new Map();

function render(rebuild = false) {
  const matches = currentFilter();
  const filtered = sortNovels(groups.filter((novel) => matches(novel) || novel.linked.some(matches)), sortSelect.value);
  const remaining = new Set(filtered.map((novel) => novel.id));
  const reusable = new Map();
  const openHistories = new Set();
  const expandedCards = new Set();
  if (rebuild) coverLoader.reset();
  for (const card of Array.from(library.children)) {
    const id = card.dataset.id;
    if (rebuild) {
      if (card.querySelector("details.history[open]")) openHistories.add(id);
      if (card.querySelector('.card-toggle[aria-expanded="true"]')) expandedCards.add(id);
    } else if (remaining.has(id)) {
      card.classList.remove("is-entering");
      reusable.set(id, card);
      continue;
    } else if (id) {
      coverLoader.unobserve(card.querySelector(".cover"));
    }
    card.remove();
  }

  if (!filtered.length) library.append(createEmptyState());
  let next = library.firstElementChild;
  filtered.forEach((novel, index) => {
    const draft = drafts.get(novel.id)?.form;
    const card = reusable.get(novel.id) || createCard(novel, { expanded: Boolean(draft) || expandedCards.has(novel.id) });
    if (draft && !card.contains(draft)) {
      card.querySelector(".content").append(draft);
      card.classList.add("editing");
    }
    if (openHistories.has(novel.id)) card.querySelector("details.history")?.setAttribute("open", "");
    if (animateEntrance && index < 9) {
      card.classList.add("is-entering");
      card.style.setProperty("--i", String(index));
    }
    if (card !== next) library.insertBefore(card, next);
    next = card.nextElementSibling;
  });
  animateEntrance = false;
  if (refreshHeldForEdit && !isEditing()) scheduleRefresh();
}

function createNewChaptersPill({ count, latest, next, ordinal, source }, novelId) {
  const pill = element("a", "new-chapters-pill");
  const start = next || latest;
  pill.href = start.url;
  pill.target = "_blank";
  pill.rel = "noopener noreferrer";
  const startLabel = start.label || start.url;
  pill.title = start === latest ? `Latest: ${latest.label || latest.url}`
    : `${start.resume ? "Continue from" : "Next"}: ${startLabel} · Latest: ${latest.label || latest.url}`;
  const minutes = estimateMinutes(readingTime, novelId, count);
  const site = source && (siteForUrl(source.lastReadChapterUrl)?.name || source.sourceSite);
  const text = site ? `${ordinal ? `Ch. ${ordinal.chapter}` : "New"} on ${site}`
    : count == null ? "New chapter" : `${count} new${minutes ? ` · about ${formatMinutes(minutes)}` : ""}`;
  if (count != null && !site) {
    pill.dataset.badge = count > 99 ? "99+ new" : `${count} new`;
    pill.setAttribute("aria-label", text);
  }
  pill.append(icon("spark"), element("span", "", text));
  return pill;
}

async function readNewChapters() {
  const stored = (await getStorageLocal()?.get([NEW_CHAPTER_SETTINGS_KEY, NEW_CHAPTERS_KEY, READING_TIME_KEY])) || {};
  readingTime = stored[READING_TIME_KEY] || {};
  newChapterSettings = stored[NEW_CHAPTER_SETTINGS_KEY] || {};
  newChapterChecks = newChapterSettings.enabled !== false;
  renderNewChapterToggle();
  return newChapterChecks ? stored[NEW_CHAPTERS_KEY]?.novels || {} : {};
}

let refreshVersion = 0;
async function refresh() {
  const version = ++refreshVersion;
  const [view, checked] = await Promise.all([getLibraryView(), readNewChapters()]);
  if (version !== refreshVersion) return;
  const deleted = view.deleted;
  novels = view.novels.map((novel) => ({ ...novel, newChapters: newChapters(novel, checked[novel.id]) }));
  groups = readingWorks(novels).map((work) => ({
    ...work, newChapters: groupNewChapters(work.group, (record) => record.newChapters)
  }));
  populateTagFilter(novels);
  renderStats(novels);
  renderActivity(novels);
  render(true);
  renderTrash(deleted);
}

/* =========================================================
   DOWNLOAD / IMPORT
========================================================= */

function downloadTextFile(filename, text, type = "application/json") {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

/* =========================================================
   LIBRARY EVENTS
========================================================= */

library.addEventListener("click", async (event) => {
  const button = event.target.closest("button[data-action]");
  if (!button) return;

  const card = button.closest(".card");
  const id = card?.dataset.id;
  const novel = novels.find((item) => item.id === id);
  if (!id || !novel) return;

  const action = button.dataset.action;

  if (action === "details") {
    button.setAttribute("aria-expanded", String(button.getAttribute("aria-expanded") !== "true"));
    return;
  }

  if (action === "open") {
    const continueFrom = groups.find((item) => item.id === id)?.continueFrom || novel;
    window.open(resumePoint(continueFrom).url, "_blank", "noopener,noreferrer");
    return;
  }

  if (action === "edit") {
    if (!drafts.has(id)) {
      const draft = createEditForm(novel, novels);
      drafts.set(id, draft);
      card.querySelector(".content").append(draft.form);
    }
    card.classList.add("editing");
    card.querySelector('input[name="title"]')?.focus();
    return;
  }

  if (action === "cancel") {
    drafts.delete(id);
    card.classList.remove("editing");
    card.querySelector(".edit-grid")?.remove();
    if (refreshHeldForEdit) scheduleRefresh();
    return;
  }

  if (action === "unlink") {
    await sendMessage("novel-tracker:library-link", { id: button.dataset.linkedId, aliasOf: "" });
    await refresh();
    return;
  }

  if (action === "delete") {
    // No confirm(): the delete is undoable from the toast, and from Recently
    // deleted for the next 30 days.
    await sendMessage("novel-tracker:library-delete", { id });
    drafts.delete(id);
    await refresh();
    showUndoToast(novel);
  }
});

library.addEventListener("submit", async (event) => {
  const form = event.target.closest('form[data-form="edit"]');
  if (!form) return;
  event.preventDefault();

  const card = form.closest(".card");
  const id = card?.dataset.id;
  if (!id) return;

  const submit = form.querySelector('button[type="submit"]');
  if (submit.disabled) return;
  submit.disabled = true;
  try {
    const draft = drafts.get(id);
    await sendMessage("novel-tracker:library-update", { id, ...editorChanges(draft) });
    if (drafts.get(id) === draft) drafts.delete(id);
    await refresh();
  } catch (error) {
    form.querySelector('[role="alert"]').textContent = error.message;
  } finally {
    submit.disabled = false;
  }
});

/* =========================================================
   FILTER EVENTS
========================================================= */

searchInput.addEventListener("input", () => render());
statusFilter.addEventListener("change", () => render());
tagFilter.addEventListener("change", () => render());
// Remember the chosen order for this browser; storage can be unavailable
// (private windows), in which case the page just starts at "Recent".
const SORT_KEY = "novel-tracker:sort";
try {
  const savedSort = globalThis.localStorage?.getItem(SORT_KEY);
  if (SORT_MODES.includes(savedSort)) sortSelect.value = savedSort;
} catch {
  // Keep the default order.
}

sortSelect.addEventListener("change", () => {
  try {
    globalThis.localStorage?.setItem(SORT_KEY, sortSelect.value);
  } catch {
    // Not remembered, still applied.
  }
  render();
});

/* =========================================================
   SETTINGS PAGE
========================================================= */

const libraryPage = document.querySelector("#library-page");
const settingsPage = document.querySelector("#settings-page");

function showPage() {
  const settings = location.hash === "#settings";
  if (settings === !settingsPage.hidden) return;
  settingsPage.hidden = !settings;
  libraryPage.hidden = settings;
  if (settings) window.scrollTo(0, 0);
  document.querySelector(settings ? "#settings-title" : "#settings-open").focus({ preventScroll: true });
}

window.addEventListener("hashchange", showPage);
showPage();

/* =========================================================
   EXPORT
========================================================= */

exportJsonButton.addEventListener("click", async () => {
  let text;
  try {
    text = await exportNovelsJson();
  } catch (error) {
    window.alert(error.message);
    return;
  }
  const stamp = new Date().toISOString().slice(0, 10);
  downloadTextFile(`novel-tracker-backup-${stamp}.json`, text);
});

exportCsvButton.addEventListener("click", async () => {
  // A byte-order mark so Excel opens the UTF-8 file with titles intact.
  const { novels: items } = await getLibraryView();
  items.sort((a, b) => a.title.localeCompare(b.title));
  const stamp = new Date().toISOString().slice(0, 10);
  downloadTextFile(`novel-tracker-library-${stamp}.csv`, `\uFEFF${novelsToCsv(items)}`, "text/csv;charset=utf-8");
});

/* =========================================================
   IMPORT
========================================================= */

importJsonButton.addEventListener("click", () => {
  importFileInput.click();
});

importFileInput.addEventListener("change", async (event) => {
  const file = event.target.files?.[0];
  if (!file) return;

  if (file.size > MAX_IMPORT_BYTES) {
    window.alert("That JSON file is too large to import.");
    importFileInput.value = "";
    return;
  }

  try {
    const text = await file.text();
    const recoverEdits = Boolean(JSON.parse(text)?.unsyncedChanges?.length) && window.confirm(
      "Also recover unsynced notes, ratings, tags, status and reads? These can replace values in the backup. Cancel imports the library and keeps the recovery copy for later."
    );
    await sendMessage("novel-tracker:library-import", { text, recoverEdits });
    await refresh();
    location.hash = "";
  } catch (error) {
    console.error(error);
    window.alert("Could not import that JSON backup.");
  } finally {
    importFileInput.value = "";
  }
});

/* =========================================================
   THEME
========================================================= */

// theme-init.js applies the saved choice before first paint; this only
// cycles it. Stored in localStorage (shared by the popup and this page, which
// are the same extension origin) so it is a per-browser preference and never syncs.
const THEME_KEY = "novel-tracker:theme";
const THEME_CHOICES = ["system", "light", "dark"];
const THEME_LABELS = { system: "match system", light: "light", dark: "dark" };
const themeToggle = document.querySelector("#theme-toggle");
document.querySelector("#request-site").href = siteRequestUrl("");
document.querySelector("#request-feature").href = FEATURE_REQUEST_URL;
document.querySelector("#new-chapter-sites").textContent = `On ${NEW_CHAPTER_SITE_NAMES.length} sites, every few hours`;
const READING_SETTINGS_KEY = "novel-tracker:reading-settings";
const countWhenMostlyReadInput = document.querySelector("#count-when-mostly-read");
const checkNewChaptersInput = document.querySelector("#check-new-chapters");
const notifyNewChaptersInput = document.querySelector("#notify-new-chapters");
let newChapterSettings = {};

// Safari has no notifications API, so the build leaves the permission out.
const canNotify = Boolean(getExtensionApi()?.runtime?.getManifest?.()?.optional_permissions?.includes("notifications"));
document.querySelector("#notify-new-chapters-row").hidden = !canNotify;

const chapterCatalogInput = document.querySelector("#chapter-catalog");
chapterCatalogInput.addEventListener("change", () => saveNewChapterSettings({ catalog: chapterCatalogInput.checked }));

function renderNewChapterToggle() {
  chapterCatalogInput.disabled = !newChapterChecks;
  chapterCatalogInput.checked = newChapterChecks && newChapterSettings.catalog === true;
  checkNewChaptersInput.checked = newChapterChecks;
  notifyNewChaptersInput.checked = newChapterChecks && Boolean(newChapterSettings.notify);
  notifyNewChaptersInput.disabled = !newChapterChecks;
}

async function saveNewChapterSettings(patch) {
  newChapterSettings = { ...newChapterSettings, ...patch };
  await getStorageLocal()?.set({ [NEW_CHAPTER_SETTINGS_KEY]: newChapterSettings });
}

checkNewChaptersInput.addEventListener("change", async () => {
  newChapterChecks = checkNewChaptersInput.checked;
  renderNewChapterToggle();
  await saveNewChapterSettings({ enabled: newChapterChecks });
  // Off means nothing fetched from the sites is kept either.
  if (newChapterChecks) sendMessage("novel-tracker:check-new-chapters").catch(() => {});
  else await getStorageLocal()?.remove(NEW_CHAPTERS_KEY);
});

notifyNewChaptersInput.addEventListener("change", async () => {
  let notify = notifyNewChaptersInput.checked;
  // Asked for here, in the click, because a permission request needs a user gesture.
  if (notify) notify = await getExtensionApi().permissions.request({ permissions: ["notifications"] }).catch(() => false);
  notifyNewChaptersInput.checked = notify;
  await saveNewChapterSettings({ notify });
});

countWhenMostlyReadInput.addEventListener("change", async () => {
  await getStorageLocal()?.set({ [READING_SETTINGS_KEY]: { countWhenMostlyRead: countWhenMostlyReadInput.checked } });
});

getStorageLocal()?.get(READING_SETTINGS_KEY).then((stored) => {
  countWhenMostlyReadInput.checked = Boolean(stored?.[READING_SETTINGS_KEY]?.countWhenMostlyRead);
}).catch(() => {});

let themeFadeTimer = null;

function readThemeChoice() {
  try {
    const saved = globalThis.localStorage?.getItem(THEME_KEY);
    return THEME_CHOICES.includes(saved) ? saved : "system";
  } catch {
    return "system";
  }
}

function applyThemeChoice(choice) {
  if (choice === "system") {
    delete document.documentElement.dataset.theme;
  } else {
    document.documentElement.dataset.theme = choice;
  }

  themeToggle.dataset.themeChoice = choice;
  const label = `Theme: ${THEME_LABELS[choice]}`;
  themeToggle.setAttribute("aria-label", label);
  themeToggle.title = label;
}

themeToggle.addEventListener("click", () => {
  // Cycle from what is shown, not from storage: if storage is unavailable a
  // re-read would always say "system" and the toggle could never reach dark.
  const current = themeToggle.dataset.themeChoice || "system";
  const next = THEME_CHOICES[(THEME_CHOICES.indexOf(current) + 1) % THEME_CHOICES.length];
  try {
    globalThis.localStorage?.setItem(THEME_KEY, next);
  } catch {
    // Still switch for this page view even if it cannot be remembered.
  }
  // Fade every surface together for the switch only (see .theme-changing),
  // rather than leaving colour transitions on everything all the time.
  const root = document.documentElement;
  root.classList.add("theme-changing");
  window.clearTimeout(themeFadeTimer);
  themeFadeTimer = window.setTimeout(() => root.classList.remove("theme-changing"), 420);
  applyThemeChoice(next);
});

applyThemeChoice(readThemeChoice());
initAppearance(createCard);

/* =========================================================
   LIVE UPDATES
========================================================= */

// The library tab is often left open while the reader keeps reading in
// another tab, where auto-progress and sync change storage underneath it.
// Re-read whenever the library or account state changes, and when the tab
// comes back into view (Safari may have suspended it in the meantime).
const refreshAccount = initAccount({ refresh, formatRelativeDate });
const ACCOUNT_KEYS = new Set([AUTH_STORAGE_KEY, SYNC_META_KEY]);
const REFRESH_DELAY_MS = 250;
let refreshTimer = null;
let refreshHeldForEdit = false;

function isEditing() {
  return Boolean(library.querySelector(".card.editing"));
}

function scheduleRefresh() {
  window.clearTimeout(refreshTimer);
  refreshTimer = window.setTimeout(() => {
    // Keep focus in a visible editor. Filtered-out forms stay in drafts.
    if (isEditing()) {
      refreshHeldForEdit = true;
      return;
    }
    refreshHeldForEdit = false;
    refresh().catch((error) => console.warn("Novel Tracker could not refresh the library", error));
  }, REFRESH_DELAY_MS);
}

getExtensionApi()?.storage?.onChanged?.addListener((changes, areaName) => {
  if (areaName !== "local") return;
  const keys = Object.keys(changes);
  if (keys.some((key) => isLibraryStorageKey(key) || key === NEW_CHAPTERS_KEY || key === NEW_CHAPTER_SETTINGS_KEY)) scheduleRefresh();
  if (changes[READING_TIME_KEY]) {
    readingTime = changes[READING_TIME_KEY].newValue || {};
    renderWeeklyMinutes();
  }
  if (keys.some((key) => ACCOUNT_KEYS.has(key))) refreshAccount();
});

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") return;
  scheduleRefresh();
  refreshAccount();
});

/* =========================================================
   INITIAL LOAD
========================================================= */

Promise.all([refresh(), refreshAccount()]);
sendMessage("novel-tracker:check-new-chapters").catch(() => {});
