import { getStorageLocal } from "./extension-api.js";
import { isSnapshotUrl, MAX_BOOKMARK_TEXT } from "./library-fields.js";
import { selectRecentWorks, workChapters } from "./library-view.js";
import { NEW_CHAPTER_SETTINGS_KEY, NEW_CHAPTERS_KEY } from "./new-chapters.js";
import { getNovels } from "./storage.js";
import { getSyncStatus } from "./sync-service.js";
import { resumePoint } from "../sites/identity.js";

const LIMIT = 4;

/** The works being read, latest first, each at the chapter its Continue button opens. */
export function continueReading(novels, checked = {}) {
  return selectRecentWorks(novels, {
    limit: LIMIT,
    eligible: ({ status, continueFrom }) => {
      if (status !== "active") return false;
      const { url } = resumePoint(continueFrom);
      return isSnapshotUrl(url);
    }
  }).map((novel) => {
    const { group, continueFrom: current } = novel;
    const { url, label } = resumePoint(current);
    const found = workChapters(novel, (record) => checked[record.id]);
    return {
      id: novel.id,
      workIds: group.map(({ id }) => id),
      title: novel.title.slice(0, MAX_BOOKMARK_TEXT),
      otherTitles: novel.linked.map((record) => record.title.slice(0, MAX_BOOKMARK_TEXT)),
      chapter: label.slice(0, MAX_BOOKMARK_TEXT),
      url,
      at: current.updatedAt,
      fresh: !found ? "" : found.count == null ? "New chapter" : `${found.count} new`
    };
  });
}

export async function continueReadingSnapshot() {
  const [novels, status, stored] = await Promise.all([
    getNovels(), getSyncStatus(), getStorageLocal().get([NEW_CHAPTER_SETTINGS_KEY, NEW_CHAPTERS_KEY])
  ]);
  const checked = stored[NEW_CHAPTER_SETTINGS_KEY]?.enabled === false ? {} : stored[NEW_CHAPTERS_KEY]?.novels;
  return { items: continueReading(novels, checked), syncedAt: status.lastSyncedAt || "" };
}
