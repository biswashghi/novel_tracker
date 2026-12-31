import { setById } from "./sync-core.js";

// Time spent reading, kept on this device only: per local day for the stats
// bar, per novel for a finish estimate. Not synced.

export const READING_TIME_KEY = "novel-tracker:reading-time";
const KEEP_DAYS = 400;
const PACE_CHAPTERS = 50;
const MIN_PACE_CHAPTERS = 3;
export const MAX_SECONDS_PER_REPORT = 600;

function dayKey(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

// Early test builds stored URLs without durations. Keep their totals but
// rebuild the pace from timed entries so old seconds never skew the estimate.
function timedChapters(novel) {
  return (novel?.chapters || []).filter((entry) => Number.isFinite(entry.seconds));
}

export function addReadingTime(record = {}, { novelId, url, seconds, now = new Date() }) {
  const added = Math.min(MAX_SECONDS_PER_REPORT, Math.max(0, Math.floor(Number(seconds) || 0)));
  if (!added || !novelId) return record;
  const cutoff = dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - KEEP_DAYS));
  const days = Object.fromEntries(Object.entries(record.days || {}).filter(([day]) => day >= cutoff));
  const today = dayKey(now);
  days[today] = (days[today] || 0) + added;
  const novel = record.novels && Object.hasOwn(record.novels, novelId) ? record.novels[novelId] : { seconds: 0, chapters: [] };
  const recent = timedChapters(novel);
  const previous = recent.find((chapter) => chapter.url === url);
  const entry = { url, seconds: (previous?.seconds || 0) + added };
  const chapters = [...recent.filter((chapter) => chapter.url !== url), entry].slice(-PACE_CHAPTERS);
  return { days, novels: { ...record.novels, [novelId]: { seconds: novel.seconds + added, chapters } } };
}

export function readingSecondsThisWeek(record = {}, now = new Date()) {
  let total = 0;
  for (let offset = 0; offset < 7; offset += 1) {
    total += record.days?.[dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset))] || 0;
  }
  return total;
}

/** Minutes the next `chapters` would take at this reader's pace on the novel, or null before there's a pace. */
export function estimateMinutes(record = {}, novelId, chapters) {
  const recent = timedChapters(record.novels?.[novelId]);
  if (!chapters || recent.length < MIN_PACE_CHAPTERS) return null;
  const seconds = recent.reduce((sum, entry) => sum + entry.seconds, 0);
  return Math.max(1, Math.round((seconds / recent.length) * chapters / 60));
}

export function formatMinutes(minutes) {
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} h ${rest} min` : `${hours} h`;
}

// Keep daily totals but forget chapter URLs once their book is no longer restorable.
export function pruneReadingTime(record, library) {
  if (!record?.novels) return record;
  const keep = new Set(library.map(({ id }) => id));
  const entries = Object.entries(record.novels);
  const retained = entries.filter(([id]) => keep.has(id));
  return entries.length === retained.length ? record : { ...record, novels: Object.fromEntries(retained) };
}

// Move device-only pace samples with the server's ID mapping. Daily totals
// already include both rows and must not be counted a second time.
export function remapReadingTime(record, mappings) {
  if (!record?.novels) return record;
  let novels;
  for (const { localNovelId: from, canonicalNovelId: to } of mappings) {
    if (from === to || !Object.hasOwn(novels || record.novels, from)) continue;
    novels ||= { ...record.novels };
    const local = novels[from];
    const previous = Object.hasOwn(novels, to) ? novels[to] : undefined;
    const times = new Map();
    for (const { url, seconds } of [...timedChapters(previous), ...timedChapters(local)]) {
      const total = (times.get(url) || 0) + seconds;
      // Map.set alone leaves a reread at its original eviction position.
      times.delete(url);
      times.set(url, total);
    }
    setById(novels, to, {
      seconds: (previous?.seconds || 0) + (local.seconds || 0),
      chapters: [...times].slice(-PACE_CHAPTERS).map(([url, seconds]) => ({ url, seconds }))
    });
    delete novels[from];
  }
  return novels ? { ...record, novels } : record;
}
