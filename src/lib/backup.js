import {
  compareClocks,
  HISTORY_FLOOR_FIELD,
  materializeNovel,
  materializeNovels,
  nextHistoryFloor,
  pickKnownFields,
  tickClock
} from "./sync-core.js";
import { recoveryCopies } from "./sync-reconcile.js";
import { canLink } from "./linked-novels.js";
import { isWorkNavigation } from "../sites/identity.js";
import { findExistingNovelForSave, getHostname, normalizeUrl } from "./novel-matching.js";
import {
  getSyncState,
  normalizeChapterHistory,
  normalizeNotes,
  normalizeRating,
  normalizeTags,
  notifyPendingSync,
  recordLocalMutation,
  saveSyncState,
  toEvent
} from "./storage.js";

const IMPORT_VERSION = 1;
// Leave room for the runtime message envelope, including JSON escaping.
export const MAX_IMPORT_BYTES = 24 * 1024 * 1024;

function checkBackupSize(text) {
  if (new TextEncoder().encode(text).length > MAX_IMPORT_BYTES) {
    throw new Error("This library exceeds the 24 MiB JSON backup limit.");
  }
  return text;
}
const EPOCH_CLOCK = { wallMs: 0, logical: 0, actorId: "" };
const SAFE_ID = /^[A-Za-z0-9_-][A-Za-z0-9:_.-]{0,199}$/;

export async function exportNovelsJson() {
  // Positions an older build synced are no longer used.
  const state = await getSyncState();
  const novels = materializeNovels(state).map(({ readingPosition: _position, ...novel }) => {
    // ISO timestamps lose sub-millisecond ordering. Keep only the rank
    // within a millisecond, without exporting device IDs or splitting ties.
    const history = state.novels[novel.id].chapterHistory;
    let previous;
    let rank = 0;
    for (const read of novel.chapterHistory) {
      const clock = history[read.id].readAt;
      if (previous?.wallMs !== clock.wallMs) rank = 0;
      else if (compareClocks(previous, clock)) rank++;
      if (rank) read.readOrder = rank;
      previous = clock;
    }
    return novel;
  });
  const backup = { exportedAt: new Date().toISOString(), version: IMPORT_VERSION, novels };
  const copies = recoveryCopies(state.recoveryChanges, state.rejectedChanges);
  if (copies.length) backup.unsyncedChanges = copies;
  return checkBackupSize(JSON.stringify(backup));
}

function parseBackup(text) {
  if (typeof text !== "string" || !text.trim()) throw new Error("Import file is empty");
  checkBackupSize(text);
  const parsed = JSON.parse(text);
  if (parsed?.version != null && parsed.version !== IMPORT_VERSION) throw new Error("Unsupported backup version");
  const novels = Array.isArray(parsed) ? parsed : parsed?.novels;
  if (!Array.isArray(novels)) throw new Error("Invalid import format");
  const items = novels.filter((item) => item && typeof item === "object");
  const copies = Array.isArray(parsed.unsyncedChanges) ? recoveryCopies([], parsed.unsyncedChanges) : [];
  return { items, copies };
}

function hasIdentity(item) {
  return Boolean(normalizeUrl(item.lastReadChapterUrl) || (String(item.title || "").trim() && String(item.sourceSite || "").trim()));
}

// Only what the backup actually states, normalized; a missing key never
// stands in for a default that would overwrite the library.
function statedFields(item) {
  const fields = {};
  const text = (name) => String(item[name] || "").trim();
  if (text("title")) fields.title = text("title");
  if (text("sourceSite")) fields.sourceSite = text("sourceSite");
  if (normalizeUrl(item.novelHomeUrl)) fields.novelHomeUrl = normalizeUrl(item.novelHomeUrl);
  if (normalizeUrl(item.coverImageUrl)) fields.coverImageUrl = normalizeUrl(item.coverImageUrl);
  if (text("status")) fields.status = text("status");
  if (item.tags != null) fields.tags = normalizeTags(item.tags);
  if (item.notes != null) fields.notes = normalizeNotes(item.notes);
  if (typeof item.chapterLabelOverride?.eventId === "string" && typeof item.chapterLabelOverride.label === "string") {
    fields.chapterLabelOverride = { eventId: item.chapterLabelOverride.eventId, label: item.chapterLabelOverride.label };
  }
  if (item.rating != null) fields.rating = normalizeRating(item.rating);
  return fields;
}

function backupReads(item) {
  const history = normalizeChapterHistory(item.chapterHistory);
  if (history.length) return history;
  const url = normalizeUrl(item.lastReadChapterUrl);
  if (isWorkNavigation(url, item.novelHomeUrl) || (Array.isArray(item.chapterHistory) && !item.chapterHistory.length)) return [];
  return url ? [{ url, label: String(item.lastReadChapterLabel || "").trim(), readAt: String(item.updatedAt || "") }] : [];
}

/**
 * Adds a backup to the library without discarding anything already there:
 * unsynced changes and deleted novels stay, a novel the backup doesn't
 * mention is untouched, and a tracked novel only takes the values the backup
 * states and that differ from what it holds.
 */
export async function importNovelsJson(text, recoverEdits = false) {
  const { items, copies } = parseBackup(text);
  const state = await getSyncState();
  // Recovery is opt-in. Fold values into the ordinary validated import;
  // never execute a backup's operations, resurrect a book or follow a link.
  if (recoverEdits && copies.length) {
    const byId = new Map();
    for (const item of items) {
      if (item.id) byId.set(item.id, byId.has(item.id) ? null : item);
    }
    const extended = new Set();
    for (const { novelId, payload } of copies) {
      const item = byId.get(novelId);
      if (!item) continue;
      for (const field of ["notes", "rating", "tags", "status"]) {
        if (Object.hasOwn(payload, field)) item[field] = payload[field];
      }
      if (payload.event) {
        if (!extended.has(item)) item.chapterHistory = backupReads(item);
        extended.add(item);
        item.chapterHistory.push(payload.event);
      }
    }
  }
  const library = new Map(materializeNovels(state).map((novel) => [novel.id, novel]));

  // Fields are a fresh local edit, so a restored value beats an older server
  // one. Each read keeps the clock of when it happened (an HLC never moves
  // backwards, so the local clock would date a year of reading to today).
  const localClock = () => tickClock(state.clock, state.deviceId);
  const readClock = ({ readAt, readOrder = 0 }) => {
    const wallMs = Date.parse(readAt || "");
    return Number.isFinite(wallMs) && wallMs > 0 ? { wallMs, logical: readOrder, actorId: state.deviceId } : localClock();
  };
  const record = (novelId, generation, type, clock, payload) => recordLocalMutation(state, {
    mutationId: globalThis.crypto.randomUUID(), deviceId: state.deviceId, novelId, generation, clock, type, payload
  });

  const importedIds = new Map();
  const links = new Map();
  for (const item of items) {
    if (!hasIdentity(item)) continue;
    const stated = statedFields(item);
    const existing = findExistingNovelForSave([...library.values()], {
      ...stated,
      sourceSite: stated.sourceSite || "",
      lastReadChapterUrl: normalizeUrl(item.lastReadChapterUrl),
      lastReadChapterLabel: String(item.lastReadChapterLabel || "")
    });
    const backupId = String(item.id || "");
    const novelId = existing?.id ||
      (SAFE_ID.test(backupId) && !Object.hasOwn(state.novels, backupId) ? backupId : globalThis.crypto.randomUUID());
    const generation = state.novels[novelId]?.generation || 1;

    // A backup ID may resolve to an existing local novel with another ID.
    // An ambiguous ID cannot safely serve as a link target.
    if (backupId) {
      const prior = importedIds.get(backupId);
      importedIds.set(backupId, prior === undefined || prior === novelId ? novelId : null);
    }
    if (typeof item.aliasOf === "string" && item.aliasOf) links.set(novelId, item.aliasOf);

    const reads = backupReads(item);
    if (existing) {
      const changed = Object.fromEntries(Object.entries(stated).filter(([name, value]) =>
        JSON.stringify(value) !== JSON.stringify(existing[name] ?? "")));
      if (Object.keys(changed).length) record(novelId, generation, "novel.patch", localClock(), changed);
    } else {
      const now = new Date().toISOString();
      if (!reads.length && normalizeUrl(item.lastReadChapterUrl)) {
        stated.lastReadChapterUrl = normalizeUrl(item.lastReadChapterUrl);
        stated.lastReadChapterLabel = String(item.lastReadChapterLabel || "").trim();
      }
      // No `event` in the create: its checkpoint would take the create's clock.
      record(novelId, generation, "novel.create", localClock(), pickKnownFields({
        title: "Untitled Novel",
        sourceSite: getHostname(item.lastReadChapterUrl) || "Unknown source",
        status: "active",
        tags: [],
        notes: "",
        rating: 0,
        createdAt: String(item.createdAt || now),
        updatedAt: String(item.updatedAt || now),
        ...stated
      }));
    }

    const raw = state.novels[novelId];
    const readUrls = new Set(Object.values(raw.chapterHistory).map((event) => event.url));
    for (const [index, read] of reads.entries()) {
      const event = toEvent(read, novelId, index, state.deviceId);
      if (!event.url || (!read.id && readUrls.has(event.url)) || Object.hasOwn(raw.chapterHistory, event.id)) continue;
      readUrls.add(event.url);
      record(novelId, generation, "checkpoint.record", readClock(read), { event });
    }

    // A floor at the epoch evicts nothing but carries the backup's earlier count.
    const current = raw.fields[HISTORY_FLOOR_FIELD]?.value;
    const currentCount = current?.count || 0;
    const extra = Math.max(0, Math.floor(Number(item.earlierChapterCount) || 0) - currentCount);
    const evicting = nextHistoryFloor(raw);
    const floor = evicting ? { ...evicting, count: evicting.count + extra }
      : extra ? { at: current?.at || EPOCH_CLOCK, count: currentCount + extra } : null;
    if (floor) record(novelId, generation, "novel.patch", localClock(), { [HISTORY_FLOOR_FIELD]: floor });

    const materialized = materializeNovel(raw);
    if (materialized) library.set(novelId, materialized);
  }

  if (copies.length) {
    state.recoveryChanges = recoveryCopies(state.recoveryChanges, copies.map((copy) =>
      ({ ...copy, novelId: importedIds.get(copy.novelId) || copy.novelId })));
  }

  // Resolve forward references only after matching the entire backup. Check
  // each edge against previously accepted links so a cycle cannot slip in.
  for (const [id, target] of links) {
    const aliasOf = importedIds.get(target);
    const novel = library.get(id);
    if (!aliasOf || !novel || novel.aliasOf === aliasOf || !canLink(id, aliasOf, [...library.values()])) continue;
    record(id, state.novels[id].generation, "novel.patch", localClock(), { aliasOf });
    novel.aliasOf = aliasOf;
  }

  await saveSyncState(state);
  notifyPendingSync();
  return library.size;
}
