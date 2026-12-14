// A year in reading, from data already on this device: each novel's chapter
// history and the local reading time. Nothing is sent anywhere.

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** The year a recap is about: the current one, or last year during January. */
export function recapYear(now = new Date()) {
  return now.getMonth() === 0 ? now.getFullYear() - 1 : now.getFullYear();
}

function dayKey(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function computeYearRecap(novels, readingTime = {}, year = recapYear()) {
  const months = Array(12).fill(0);
  const days = new Set();
  const perNovel = [];
  let chapters = 0;
  for (const novel of novels || []) {
    let count = 0;
    for (const entry of novel?.chapterHistory || []) {
      const date = new Date(entry?.readAt);
      if (Number.isNaN(date.getTime()) || date.getFullYear() !== year) continue;
      count += 1;
      months[date.getMonth()] += 1;
      days.add(dayKey(date));
    }
    if (count) perNovel.push({ title: novel.title || "Untitled Novel", chapters: count });
    chapters += count;
  }

  let longestStreak = 0;
  let run = 0;
  for (let date = new Date(year, 0, 1); date.getFullYear() === year; date.setDate(date.getDate() + 1)) {
    run = days.has(dayKey(date)) ? run + 1 : 0;
    longestStreak = Math.max(longestStreak, run);
  }

  const busiest = months.indexOf(Math.max(...months));
  const seconds = Object.entries(readingTime?.days || {})
    .filter(([day]) => day.startsWith(`${year}-`))
    .reduce((sum, [, value]) => sum + (Number(value) || 0), 0);

  return {
    year,
    chapters,
    novels: perNovel.length,
    readingDays: days.size,
    longestStreak,
    minutes: Math.round(seconds / 60),
    busiestMonth: chapters ? { name: MONTHS[busiest], chapters: months[busiest] } : null,
    topNovels: perNovel.sort((left, right) => right.chapters - left.chapters || left.title.localeCompare(right.title)).slice(0, 5)
  };
}

/** A plain-text version to paste anywhere. */
export function recapText(recap) {
  const lines = [`My ${recap.year} in reading, with Novel Tracker`, `${recap.chapters} chapters across ${recap.novels} novels on ${recap.readingDays} days`];
  if (recap.longestStreak > 1) lines.push(`Longest streak: ${recap.longestStreak} days in a row`);
  if (recap.busiestMonth) lines.push(`Busiest month: ${recap.busiestMonth.name} (${recap.busiestMonth.chapters} chapters)`);
  if (recap.topNovels.length) lines.push("Most read:", ...recap.topNovels.map((novel, index) => `${index + 1}. ${novel.title} (${novel.chapters})`));
  return lines.join("\n");
}
