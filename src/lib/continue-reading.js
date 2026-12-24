import { getStorageLocal } from "./extension-api.js";
import { groupLinkedNovels, lastReadRecord } from "./linked-novels.js";
import { groupNewChapters, NEW_CHAPTER_SETTINGS_KEY, NEW_CHAPTERS_KEY, newChapters } from "./new-chapters.js";
import { getNovels } from "./storage.js";
import { getSyncStatus } from "./sync-service.js";
import { resumePoint } from "../sites/identity.js";

const LIMIT = 4;
const MAX_TEXT = 300;
const MAX_URL = 2048;

/** The works being read, latest first, each at the chapter its Continue button opens. */
export function continueReading(novels, checked = {}) {
  return groupLinkedNovels(novels)
    .filter((novel) => novel.status === "active")
    .map((novel) => {
      const group = [novel, ...novel.linked];
      const current = lastReadRecord(group);
      const { url, label } = resumePoint(current);
      const found = groupNewChapters(group, (record) => newChapters(record, checked[record.id]));
      return {
        id: novel.id,
        title: novel.title.slice(0, MAX_TEXT),
        otherTitles: novel.linked.map((record) => record.title.slice(0, MAX_TEXT)),
        chapter: label.slice(0, MAX_TEXT),
        url,
        at: current.updatedAt,
        fresh: !found ? "" : found.count == null ? "New chapter" : `${found.count} new`
      };
    })
    .filter((item) => /^https?:\/\//.test(item.url) && item.url.length <= MAX_URL)
    .sort((left, right) => Date.parse(right.at) - Date.parse(left.at))
    .slice(0, LIMIT);
}

export async function continueReadingSnapshot() {
  const [novels, status, stored] = await Promise.all([
    getNovels(), getSyncStatus(), getStorageLocal().get([NEW_CHAPTER_SETTINGS_KEY, NEW_CHAPTERS_KEY])
  ]);
  const checked = stored[NEW_CHAPTER_SETTINGS_KEY]?.enabled === false ? {} : stored[NEW_CHAPTERS_KEY]?.novels;
  return { items: continueReading(novels, checked), syncedAt: status.lastSyncedAt || "" };
}
