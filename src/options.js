// Reads only. Every mutation goes through the background service worker so
// there is exactly one writer for the sync blob (see background.js).
import { initAppearance } from "./appearance.js";
import { createCoverLoader } from "./lib/home-cover.js";
import { getLibraryView, isLibraryStorageKey, normalizeTags } from "./lib/storage.js";
import { exportNovelsJson } from "./lib/backup.js";
import { AUTH_STORAGE_KEY } from "./lib/auth.js";
import { SYNC_META_KEY } from "./lib/sync-service.js";

import { computeReadingHeatmap, computeReadingStats } from "./lib/reading-stats.js";
import { novelsToCsv } from "./lib/csv.js";
import { chaptersRead as countChaptersRead, SORT_MODES, sortNovels } from "./lib/library-sort.js";
import { groupLinkedNovels, lastReadRecord } from "./lib/linked-novels.js";
import { FEATURE_REQUEST_URL, siteRequestUrl } from "./lib/requests.js";
import { siteForUrl } from "./sites/index.js";
import { resumePoint } from "./sites/identity.js";

import { containingAppPlatform, getExtensionApi, getStorageLocal } from "./lib/extension-api.js";
import { groupNewChapters, NEW_CHAPTER_SETTINGS_KEY, NEW_CHAPTER_SITE_NAMES, NEW_CHAPTERS_KEY, newChapters } from "./lib/new-chapters.js";
import { estimateMinutes, formatMinutes, READING_TIME_KEY, readingSecondsThisWeek } from "./lib/reading-time.js";
import { requireFirefoxSyncDataConsent } from "./lib/firefox-data-consent.js";

import { AUTH_PROVIDERS } from "./lib/config.js";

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

const accountTitle = document.querySelector("#account-title");
const syncDetail = document.querySelector("#sync-detail");
const syncIndicator = document.querySelector("#sync-indicator");

const signInActions = document.querySelector("#sign-in-actions");
const signOutButton = document.querySelector("#sign-out");
const syncNowButton = document.querySelector("#sync-now");
const deleteAccountButton = document.querySelector("#delete-account");
const accountDetails = document.querySelector("#account-details");

let novels = [];
let newChapterChecks = true;
let animateEntrance = true;

/* =========================================================
   SVG HELPERS
========================================================= */

function icon(name, className = "") {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  if (className) svg.setAttribute("class", className);
  svg.setAttribute("aria-hidden", "true");

  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", `#i-${name}`);
  svg.append(use);
  return svg;
}

/* =========================================================
   EXTENSION MESSAGING
========================================================= */

async function sendMessage(type, payload) {
  const result = await getExtensionApi().runtime.sendMessage({ type, payload });
  if (result?.error) throw new Error(result.error);
  return result;
}

/* =========================================================
   ACCOUNT
========================================================= */

function setVisible(element, visible) {
  if (!element) return;
  element.hidden = !visible;
  element.classList.toggle("is-hidden", !visible);
}

// On phones the account pill in the top bar is hidden for lack of room, and
// a short line under the heading carries its state instead. Mirror the pill
// rather than render both, so every path that updates it (sign-in, sync,
// errors) keeps the two in step.
const syncLineText = document.querySelector("#sync-line-text");
const syncLineDot = document.querySelector("#sync-line-dot");

function mirrorSyncLine() {
  syncLineText.textContent = `${accountTitle.textContent.trim()} · ${syncDetail.textContent.trim()}`;
  syncLineDot.className = syncIndicator.className;
  document.querySelector("#settings-account").textContent = accountTitle.textContent.trim();
  document.querySelector("#settings-sync").textContent = syncDetail.textContent.trim();
}

new MutationObserver(mirrorSyncLine).observe(document.querySelector(".account-summary"), {
  subtree: true,
  childList: true,
  characterData: true,
  attributes: true,
  attributeFilter: ["class"]
});

function providerName(providerId) {
  const provider = AUTH_PROVIDERS.find((candidate) => candidate.id === providerId);
  // Labels read "Sign in with Google"; the bare name is what reads well mid-sentence.
  return provider ? provider.label.replace(/^Sign in with\s+/i, "") : "";
}

function renderAccount(snapshot) {
  const account = snapshot?.account || {};
  const sync = snapshot?.sync || {};
  const signedIn = Boolean(account.signedIn);

  // Signed out: only the sign-in buttons are shown. Signed in: Sync, and the account in Settings.
  setVisible(signInActions, !signedIn);
  setVisible(syncNowButton, signedIn);
  setVisible(accountDetails, signedIn);

  syncIndicator?.classList.remove("syncing", "error", "signed-out");

  if (signedIn) {
    accountTitle.textContent = account.name || account.email || "Novel Tracker account";
  } else {
    accountTitle.textContent = "On this device";
    syncIndicator?.classList.add("signed-out");
  }

  if (!signedIn) {
    syncDetail.textContent = "No account needed";
  } else if (sync.state === "syncing") {
    syncDetail.textContent = "Synchronizing…";
    syncIndicator?.classList.add("syncing");
  } else if (sync.state === "error") {
    syncDetail.textContent = sync.lastError ? `Sync paused · ${sync.lastError}` : "Sync paused";
    syncIndicator?.classList.add("error");
  } else if (sync.lastError) {
    // Synced, but the server refused some changes (e.g. schema drift).
    syncDetail.textContent = `Synced ${formatRelativeDate(sync.lastSyncedAt)} · ${sync.lastError}`;
    syncIndicator?.classList.add("error");
  } else if (sync.lastSyncedAt) {
    syncDetail.textContent = `Synced ${formatRelativeDate(sync.lastSyncedAt)}`;
  } else {
    syncDetail.textContent = "Ready to sync";
  }
}

async function refreshAccount() {
  try {
    renderAccount(await sendMessage("novel-tracker:account-status"));
  } catch (error) {
    syncDetail.textContent = error.message;
    syncIndicator.classList.add("error");
  }
}

async function withBusy(button, operation) {
  button.disabled = true;
  button.classList.add("busy");

  try {
    return await operation();
  } catch (error) {
    window.alert(error.message || "The account request failed.");
    return null;
  } finally {
    button.disabled = false;
    button.classList.remove("busy");
  }
}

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
  try {
    const date = new Date(value);
    const diff = Date.now() - date.getTime();
    const minutes = Math.floor(diff / 60000);
    if (minutes < 1) return "just now";
    if (minutes < 60) return `${minutes}m ago`;

    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours}h ago`;

    const days = Math.floor(hours / 24);
    if (days < 7) return `${days}d ago`;

    return formatDate(value);
  } catch {
    return "recently";
  }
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
    const tagMatch = tag === "all" || tags.includes(tag);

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
  allOption.value = "all";
  tagFilter.append(allOption);

  for (const tag of sorted) {
    const option = element("option", "", tag);
    option.value = tag;
    tagFilter.append(option);
  }

  tagFilter.value = sorted.includes(previous) ? previous : "all";
}

/* =========================================================
   READING STATS
========================================================= */

function renderStats(items) {
  const stats = computeReadingStats(items);
  statStreak.textContent = String(stats.streakDays);
  statWeek.textContent = String(stats.chaptersThisWeek);
  const minutes = Math.round(readingSecondsThisWeek(readingTime) / 60);
  statWeekLabel.textContent = minutes ? `Read this week · ${formatMinutes(minutes).replaceAll(" ", "\u00a0")}` : "Read this week";
  statMonth.textContent = String(stats.chaptersThisMonth);
  statCompleted.textContent = String(stats.completedCount);
  statTotal.textContent = String(stats.totalNovels);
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

function element(tag, className = "", text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = String(text);
  return node;
}

function actionButton(text, action, iconName, className = "") {
  const node = element("button", className);
  node.type = "button";
  node.dataset.action = action;
  if (iconName) node.append(icon(iconName));
  node.append(document.createTextNode(text));
  return node;
}

function iconButton(label, action, iconName, className = "") {
  const node = element("button", `icon-button ${className}`.trim());
  node.type = "button";
  node.dataset.action = action;
  node.title = label;
  node.setAttribute("aria-label", label);
  node.append(icon(iconName));
  return node;
}

// The one set of status names: card pills, the edit form and the filter all
// use it (the popup's select says the same).
const STATUS_LABELS = { active: "Reading", paused: "Paused", completed: "Completed", dropped: "Dropped" };

function field(labelText, name, value) {
  const wrapper = element("div", "field");
  const label = element("label", "", labelText);
  const input = document.createElement("input");
  input.name = name;
  input.value = String(value || "");
  wrapper.append(label, input);
  return wrapper;
}

function tagsField(tags) {
  const wrapper = element("div", "field");
  const label = element("label", "", "Tags");
  const input = document.createElement("input");
  input.name = "tags";
  input.placeholder = "comma, separated, tags";
  input.value = (Array.isArray(tags) ? tags : []).join(", ");
  wrapper.append(label, input);
  return wrapper;
}

function notesField(value) {
  const wrapper = element("div", "field field-wide");
  const label = element("label", "", "Notes");
  const textarea = document.createElement("textarea");
  textarea.name = "notes";
  textarea.rows = 3;
  textarea.placeholder = "Personal notes about this novel…";
  textarea.value = String(value || "");
  wrapper.append(label, textarea);
  return wrapper;
}

function ratingField(value) {
  const wrapper = element("div", "field");
  const label = element("label", "", "Rating");
  const picker = element("div", "rating-input");

  const hidden = document.createElement("input");
  hidden.type = "hidden";
  hidden.name = "rating";
  hidden.value = String(value || 0);

  function paint() {
    const current = Number(hidden.value) || 0;
    for (const button of picker.querySelectorAll("button")) {
      button.classList.toggle("is-filled", Number(button.dataset.value) <= current);
    }
  }

  for (let starValue = 1; starValue <= 5; starValue += 1) {
    const button = element("button", "rating-star");
    button.type = "button";
    button.dataset.value = String(starValue);
    button.setAttribute("aria-label", `Rate ${starValue} star${starValue === 1 ? "" : "s"}`);
    button.append(icon("star"));
    button.addEventListener("click", () => {
      const current = Number(hidden.value) || 0;
      hidden.value = String(current === starValue ? 0 : starValue);
      paint();
    });
    picker.append(button);
  }

  paint();
  wrapper.append(label, picker, hidden);
  return wrapper;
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
  // Auto-tracking runs on https pages only.
  const autoTracked = (resume.url.startsWith("https:") && Boolean(siteForUrl(resume.url))) || preview;
  const tracking = element("span", "tracking-tag");
  tracking.dataset.mode = autoTracked ? "auto" : "manual";
  tracking.title = autoTracked ? "Your place updates as you read" : "Save each new chapter yourself";
  tracking.append(icon(autoTracked ? "sync" : "hand"), element("span", "", autoTracked ? "Auto" : "Manual"));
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

// Each link picker lists the whole library. Build only the one being edited.
function createEditForm(novel) {
  const form = element("form", "edit-grid");
  form.dataset.form = "edit";
  form.append(
    field("Novel title", "title", novel.title),
    field("Chapter", "lastReadChapterLabel", novel.lastReadChapterLabel),
    field("Current page", "lastReadChapterUrl", novel.lastReadChapterUrl),
    field("Novel home", "novelHomeUrl", novel.novelHomeUrl),
    field("Cover image", "coverImageUrl", novel.coverImageUrl),
    tagsField(novel.tags),
    ratingField(novel.rating),
    notesField(novel.notes)
  );

  const statusField = element("div", "field");
  const statusLabel = element("label", "", "Status");
  const statusSelect = document.createElement("select");
  statusSelect.name = "status";

  for (const [value, label] of Object.entries(STATUS_LABELS)) {
    const option = element("option", "", label);
    option.value = value;
    option.selected = novel.status === value;
    statusSelect.append(option);
  }
  statusField.append(statusLabel, statusSelect);

  const linkField = element("div", "field");
  const linkLabel = element("label", "", "Same novel as");
  const linkSelect = document.createElement("select");
  linkSelect.name = "aliasOf";
  const unlinked = element("option", "", "Not linked");
  unlinked.value = "";
  linkSelect.append(unlinked);
  for (const other of novels.filter((item) => item.id !== novel.id && !item.aliasOf)) {
    const option = element("option", "", `${other.title} (${other.sourceSite})`);
    option.value = other.id;
    option.selected = novel.aliasOf === other.id;
    linkSelect.append(option);
  }
  linkField.append(linkLabel, linkSelect);

  const formActions = element("div", "actions");
  const submit = element("button", "primary-card-action");
  submit.type = "submit";
  submit.append(icon("check"), document.createTextNode("Save changes"));
  formActions.append(submit, actionButton("Cancel", "cancel", null));

  // Status sits beside Rating, ahead of the full-width Notes.
  form.insertBefore(statusField, form.querySelector(".field-wide"));
  form.insertBefore(linkField, form.querySelector(".field-wide"));
  form.append(formActions);
  return form;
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
    restore.title = `Restorable until ${formatDate(novel.purgeAt)}`;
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
    const card = reusable.get(novel.id) || createCard(novel, { expanded: expandedCards.has(novel.id) });
    if (openHistories.has(novel.id)) card.querySelector("details.history")?.setAttribute("open", "");
    if (animateEntrance && index < 9) {
      card.classList.add("is-entering");
      card.style.setProperty("--i", String(index));
    }
    if (card !== next) library.insertBefore(card, next);
    next = card.nextElementSibling;
  });
  animateEntrance = false;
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

async function refresh() {
  const [view, checked] = await Promise.all([getLibraryView(), readNewChapters()]);
  const deleted = view.deleted;
  novels = view.novels.map((novel) => ({ ...novel, newChapters: newChapters(novel, checked[novel.id]) }));
  groups = groupLinkedNovels(novels).map((novel) => {
    // A work read on another site lately continues there and sorts as recent.
    const group = [novel, ...novel.linked];
    const continueFrom = lastReadRecord(group);
    return {
      ...novel,
      continueFrom,
      updatedAt: continueFrom.updatedAt,
      newChapters: groupNewChapters(group, (record) => record.newChapters)
    };
  });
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
    if (!card.querySelector(".edit-grid")) card.querySelector(".content").append(createEditForm(novel));
    card.classList.add("editing");
    card.querySelector('input[name="title"]')?.focus();
    return;
  }

  if (action === "cancel") {
    card.classList.remove("editing");
    card.querySelector(".edit-grid")?.remove();
    catchUpAfterEditing();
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

  const data = new FormData(form);

  const patch = {
    title: String(data.get("title") || "").trim(),
    lastReadChapterLabel: String(data.get("lastReadChapterLabel") || "").trim(),
    lastReadChapterUrl: String(data.get("lastReadChapterUrl") || "").trim(),
    novelHomeUrl: String(data.get("novelHomeUrl") || "").trim(),
    coverImageUrl: String(data.get("coverImageUrl") || "").trim(),
    status: String(data.get("status") || "active").trim(),
    tags: normalizeTags(String(data.get("tags") || "")),
    notes: String(data.get("notes") || "").trim(),
    rating: Number(data.get("rating") || 0)
  };

  await sendMessage("novel-tracker:library-update", { id, patch });
  const aliasOf = String(data.get("aliasOf") || "");
  if (aliasOf !== (novels.find((item) => item.id === id)?.aliasOf || "")) {
    await sendMessage("novel-tracker:library-link", { id, aliasOf });
  }

  await refresh();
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
  const text = await exportNovelsJson();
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

  if (file.size > 5 * 1024 * 1024) {
    window.alert("That JSON file is too large to import.");
    importFileInput.value = "";
    return;
  }

  try {
    const text = await file.text();
    await sendMessage("novel-tracker:library-import", { text });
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
   SIGN IN
========================================================= */

function confirmAccountSwitch({ pendingEmail, pendingProvider }) {
  const dialog = document.querySelector("#account-switch");
  const name = providerName(pendingProvider);
  const account = name ? `your ${name} account` : "the new account";
  document.querySelector("#account-switch-target").textContent =
    pendingEmail ? `${account} (${pendingEmail})` : account;

  // Escape preserves a dialog's last return value, even after a previous merge.
  dialog.returnValue = "cancel";
  return new Promise((resolve) => {
    dialog.addEventListener("close", () => resolve(dialog.returnValue === "merge"), { once: true });
    dialog.showModal();
  });
}

async function startSignIn(provider) {
  await requireFirefoxSyncDataConsent();
  let snapshot = await sendMessage("novel-tracker:account-sign-in", { provider });

  if (snapshot.account?.needsAccountConfirmation) {
    const confirmed = await confirmAccountSwitch(snapshot.account);
    snapshot = await sendMessage(confirmed ? "novel-tracker:account-confirm" : "novel-tracker:account-cancel");
  }

  renderAccount(snapshot);
  await refresh();
}

function renderProviderButtons() {
  for (const provider of AUTH_PROVIDERS) {
    const button = document.createElement("button");
    button.type = "button";
    button.id = `sign-in-${provider.id}`;
    button.className = "top-action primary-action sign-in-button";
    button.dataset.provider = provider.id;
    // The visible label is hidden on narrow screens; keep the button named.
    button.setAttribute("aria-label", provider.label);

    const label = document.createElement("span");
    label.textContent = provider.label;
    button.append(icon(provider.icon || "user"), label);

    button.addEventListener("click", () => withBusy(button, () => startSignIn(provider.id)));
    signInActions.append(button);
  }
}

// Safari on iOS can't run a sign-in from the extension (SafariWebExtension-
// Handler refuses it and points at the app), so offering Google and Apple
// buttons there only leads to an error. Send the reader to the app instead:
// it registers noveltracker://, and the extension picks up the session the
// app stores in the shared keychain.
function renderAppSignInLink() {
  const link = document.createElement("a");
  link.id = "sign-in-app";
  link.className = "top-action primary-action app-sign-in";
  link.href = "noveltracker://sign-in";
  link.title = "Sign in from the Novel Tracker app to sync this library";

  const label = document.createElement("span");
  label.textContent = "Sign in";
  const detail = document.createElement("span");
  detail.className = "app-sign-in-detail";
  detail.textContent = " with the app";
  label.append(detail);
  link.setAttribute("aria-label", "Sign in with the app");
  link.append(icon("user"), label);
  signInActions.append(link);
}

async function isIOSSafari() {
  try {
    return (await getExtensionApi()?.runtime?.getPlatformInfo?.())?.os === "ios";
  } catch {
    return false;
  }
}

isIOSSafari().then((iOS) => (iOS ? renderAppSignInLink() : renderProviderButtons()));

/* =========================================================
   SYNC
========================================================= */

syncNowButton.addEventListener("click", () =>
  withBusy(syncNowButton, async () => {
    syncDetail.textContent = "Synchronizing…";
    syncIndicator.classList.add("syncing");

    const snapshot = await sendMessage("novel-tracker:sync-now");
    renderAccount(snapshot);
    await refresh();
  })
);

/* =========================================================
   SIGN OUT
========================================================= */

signOutButton.addEventListener("click", () =>
  withBusy(signOutButton, async () => {
    renderAccount(await sendMessage("novel-tracker:account-sign-out"));
  })
);

/* =========================================================
   DELETE ACCOUNT
========================================================= */

deleteAccountButton.addEventListener("click", () =>
  withBusy(deleteAccountButton, async () => {
    const confirmed = window.confirm(
      "Permanently delete your Novel Tracker account? This removes the account and everything synced to it. " +
      (containingAppPlatform()
        ? "The library in this app is removed too. You can export it first. The library saved in Safari on this device stays."
        : "Your library will remain on this device, and you can export it first from the library page.")
    );
    if (!confirmed) return;

    renderAccount(await sendMessage("novel-tracker:account-delete"));
  })
);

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
    // Re-rendering would throw away what the reader is typing into an edit
    // form. Hold the refresh until they save or cancel.
    if (isEditing()) {
      refreshHeldForEdit = true;
      return;
    }
    refreshHeldForEdit = false;
    refresh().catch((error) => console.warn("Novel Tracker could not refresh the library", error));
  }, REFRESH_DELAY_MS);
}

function catchUpAfterEditing() {
  if (refreshHeldForEdit) scheduleRefresh();
}

getExtensionApi()?.storage?.onChanged?.addListener((changes, areaName) => {
  if (areaName !== "local") return;
  const keys = Object.keys(changes);
  if (keys.some((key) => isLibraryStorageKey(key) || key === NEW_CHAPTERS_KEY || key === NEW_CHAPTER_SETTINGS_KEY || key === READING_TIME_KEY)) scheduleRefresh();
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
