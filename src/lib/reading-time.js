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
  const cutoff = dayKey(new Date(now.getTime() - KEEP_DAYS * 24 * 60 * 60 * 1000));
  const days = Object.fromEntries(Object.entries(record.days || {}).filter(([day]) => day >= cutoff));
  const today = dayKey(now);
  days[today] = (days[today] || 0) + added;
  const novel = record.novels?.[novelId] || { seconds: 0, chapters: [] };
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
