import {
  HISTORY_FLOOR_FIELD,
  materializeNovel,
  materializeNovels,
  nextHistoryFloor,
  pickKnownFields,
  tickClock
} from "./sync-core.js";
import { canLink } from "./linked-novels.js";
import { findExistingNovelForSave, getHostname, normalizeUrl } from "./novel-matching.js";
import {
  getNovels,
  getSyncState,
  normalizeChapterHistory,
  normalizeNotes,
  normalizeRating,
  normalizeTags,
  notifyPendingSync,
  readingPositionFrom,
  recordLocalMutation,
  saveSyncState,
  toEvent
} from "./storage.js";

const IMPORT_VERSION = 1;
const MAX_IMPORT_BYTES = 5 * 1024 * 1024;
const EPOCH_CLOCK = { wallMs: 0, logical: 0, actorId: "" };
const SAFE_ID = /^[A-Za-z0-9_-][A-Za-z0-9:_.-]{0,199}$/;

export async function exportNovelsJson() {
  const novels = await getNovels();
  return JSON.stringify({ exportedAt: new Date().toISOString(), version: IMPORT_VERSION, novels }, null, 2);
}

function parseBackup(text) {
  if (typeof text !== "string" || !text.trim()) throw new Error("Import file is empty");
  if (text.length > MAX_IMPORT_BYTES) throw new Error("Import file is too large");
  const parsed = JSON.parse(text);
  if (parsed?.version != null && parsed.version !== IMPORT_VERSION) throw new Error("Unsupported backup version");
  const novels = Array.isArray(parsed) ? parsed : parsed?.novels;
  if (!Array.isArray(novels)) throw new Error("Invalid import format");
  return novels.filter((item) => item && typeof item === "object");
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
  if (item.rating != null) fields.rating = normalizeRating(item.rating);
  return fields;
}

function backupReads(item) {
  const history = normalizeChapterHistory(item.chapterHistory);
  if (history.length) return history;
  const url = normalizeUrl(item.lastReadChapterUrl);
  return url ? [{ url, label: String(item.lastReadChapterLabel || "").trim(), readAt: String(item.updatedAt || "") }] : [];
}

/**
 * Adds a backup to the library without discarding anything already there:
 * unsynced changes and deleted novels stay, a novel the backup doesn't
 * mention is untouched, and a tracked novel only takes the values the backup
 * states and that differ from what it holds.
 */
export async function importNovelsJson(text) {
  const items = parseBackup(text);
  const state = await getSyncState();
  const library = new Map(materializeNovels(state).map((novel) => [novel.id, novel]));

  // Fields are a fresh local edit, so a restored value beats an older server
  // one. Each read keeps the clock of when it happened (an HLC never moves
  // backwards, so the local clock would date a year of reading to today).
  const localClock = () => tickClock(state.clock, state.deviceId);
  const readClock = (readAt) => {
    const wallMs = Date.parse(readAt || "");
    return Number.isFinite(wallMs) && wallMs > 0 ? { wallMs, logical: 0, actorId: state.deviceId } : localClock();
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

    if (existing) {
      const changed = Object.fromEntries(Object.entries(stated).filter(([name, value]) =>
        JSON.stringify(value) !== JSON.stringify(existing[name] ?? "")));
      if (Object.keys(changed).length) record(novelId, generation, "novel.patch", localClock(), changed);
    } else {
      const now = new Date().toISOString();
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
    for (const [index, read] of backupReads(item).entries()) {
      const event = toEvent(read, novelId, index, state.deviceId);
      if (!event.url || (!read.id && readUrls.has(event.url)) || Object.hasOwn(raw.chapterHistory, event.id)) continue;
      readUrls.add(event.url);
      record(novelId, generation, "checkpoint.record", readClock(read.readAt), { event });
    }

    // A floor at the epoch evicts nothing but carries the backup's earlier count.
    const current = raw.fields[HISTORY_FLOOR_FIELD]?.value;
    const currentCount = current?.count || 0;
    const extra = Math.max(0, Math.floor(Number(item.earlierChapterCount) || 0) - currentCount);
    const evicting = nextHistoryFloor(raw);
    const floor = evicting ? { ...evicting, count: evicting.count + extra }
      : extra ? { at: current?.at || EPOCH_CLOCK, count: currentCount + extra } : null;
    if (floor) record(novelId, generation, "novel.patch", localClock(), { [HISTORY_FLOOR_FIELD]: floor });

    // Ignore a stale position if the local bookmark has moved on.
    const positionUrl = normalizeUrl(item.readingPosition?.url);
    if (positionUrl && positionUrl === normalizeUrl(raw.chapterHistory[raw.headCheckpointId]?.url)) {
      const position = readingPositionFrom(item.readingPosition, positionUrl);
      if (JSON.stringify(position) !== JSON.stringify(raw.fields.readingPosition?.value)) {
        record(novelId, generation, "novel.patch", localClock(), { readingPosition: position });
      }
    }
    const materialized = materializeNovel(raw);
    if (materialized) library.set(novelId, materialized);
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
