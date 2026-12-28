import { isWorkNavigation, resumePoint } from "../sites/identity.js";

// One work read on several sites: a novel whose `aliasOf` names another is
// shown on that novel's card. Links resolve through chains to the root; a
// link to a novel that isn't in the library, or one that loops back, counts
// as no link, so a deleted or unlinked novel just shows as its own card again.

export function linkRoot(novelId, byId) {
  const seen = new Set();
  let current = byId.get(novelId);
  while (current?.aliasOf && byId.has(current.aliasOf)) {
    if (seen.has(current.id)) return null;
    seen.add(current.id);
    current = byId.get(current.aliasOf);
  }
  return seen.has(current?.id) ? null : current?.id ?? null;
}

/** The novels to show as cards, each with the novels linked to it under `linked`. */
export function groupLinkedNovels(novels) {
  const byId = new Map(novels.map((novel) => [novel.id, novel]));
  const linked = new Map();
  const primaries = [];
  for (const novel of novels) {
    const root = novel.aliasOf ? linkRoot(novel.id, byId) : novel.id;
    if (!root || root === novel.id) {
      primaries.push(novel);
    } else {
      if (!linked.has(root)) linked.set(root, []);
      linked.get(root).push(novel);
    }
  }
  return primaries.map((novel) => ({ ...novel, linked: linked.get(novel.id) || [] }));
}

/** Whether `novelId` may be shown as part of `targetId` without a loop. */
export function canLink(novelId, targetId, novels) {
  if (!targetId || novelId === targetId) return false;
  const byId = new Map(novels.map((novel) => [novel.id, novel]));
  if (!byId.has(novelId) || !byId.has(targetId)) return false;
  byId.set(novelId, { ...byId.get(novelId), aliasOf: targetId });
  return linkRoot(novelId, byId) !== null;
}

/** The record on a card read most recently, root first on a tie: where Continue picks up. */
export function lastReadRecord(group) {
  if (group.length === 1) return group[0];
  // Linking a newly saved work page must not hide a chapter on another site.
  const chapters = group.filter((novel) => {
    const { url } = resumePoint(novel);
    return url && !isWorkNavigation(url, novel.novelHomeUrl);
  });
  const candidates = chapters.length ? chapters : group;
  const time = (novel) => Date.parse(novel.updatedAt) || 0;
  return candidates.reduce((latest, novel) => time(novel) > time(latest) ? novel : latest);
}

/** Shared work identity and resume point. Surfaces choose their own filters. */
export function readingWorks(novels) {
  return groupLinkedNovels(novels).map((root) => {
    const group = [root, ...root.linked];
    const continueFrom = lastReadRecord(group);
    return { ...root, group, continueFrom, updatedAt: continueFrom.updatedAt };
  });
}
