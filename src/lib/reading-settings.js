import { getExtensionApi, getStorageLocal } from "./extension-api.js";
import { NEW_CHAPTER_SETTINGS_KEY, NEW_CHAPTER_SITE_NAMES, NEW_CHAPTERS_KEY } from "./new-chapters.js";
import { sendMessage } from "./ui.js";

// The controls and library share a single view of the saved preferences.
export function initReadingSettings() {
  document.querySelector("#new-chapter-sites").textContent = `On ${NEW_CHAPTER_SITE_NAMES.length} sites, every few hours`;
  const READING_SETTINGS_KEY = "novel-tracker:reading-settings";
  const countWhenMostlyReadInput = document.querySelector("#count-when-mostly-read");
  const checkNewChaptersInput = document.querySelector("#check-new-chapters");
  const notifyNewChaptersInput = document.querySelector("#notify-new-chapters");
  let settings = {};

  // Safari has no notifications API, so the build leaves the permission out.
  const canNotify = Boolean(getExtensionApi()?.runtime?.getManifest?.()?.optional_permissions?.includes("notifications"));
  document.querySelector("#notify-new-chapters-row").hidden = !canNotify;

  const chapterCatalogInput = document.querySelector("#chapter-catalog");
  chapterCatalogInput.addEventListener("change", () => saveNewChapterSettings({ catalog: chapterCatalogInput.checked }));

  function render(next) {
    settings = next;
    const enabled = settings.enabled !== false;
    chapterCatalogInput.disabled = !enabled;
    chapterCatalogInput.checked = enabled && settings.catalog === true;
    checkNewChaptersInput.checked = enabled;
    notifyNewChaptersInput.checked = enabled && Boolean(settings.notify);
    notifyNewChaptersInput.disabled = !enabled;
  }

  async function saveNewChapterSettings(patch) {
    render({ ...settings, ...patch });
    await getStorageLocal()?.set({ [NEW_CHAPTER_SETTINGS_KEY]: settings });
  }

  checkNewChaptersInput.addEventListener("change", async () => {
    const enabled = checkNewChaptersInput.checked;
    await saveNewChapterSettings({ enabled });
    // Off means nothing fetched from the sites is kept either.
    if (enabled) sendMessage("novel-tracker:check-new-chapters").catch(() => {});
    else await getStorageLocal()?.remove(NEW_CHAPTERS_KEY);
  });

  notifyNewChaptersInput.addEventListener("change", async () => {
    let notify = notifyNewChaptersInput.checked;
    // Asked for here, in the click, because a permission request needs a user gesture.
    if (notify) notify = await getExtensionApi().permissions.request({ permissions: ["notifications"] }).catch(() => false);
    await saveNewChapterSettings({ notify });
  });

  countWhenMostlyReadInput.addEventListener("change", async () => {
    await getStorageLocal()?.set({ [READING_SETTINGS_KEY]: { countWhenMostlyRead: countWhenMostlyReadInput.checked } });
  });

  getStorageLocal()?.get(READING_SETTINGS_KEY).then((stored) => {
    countWhenMostlyReadInput.checked = Boolean(stored?.[READING_SETTINGS_KEY]?.countWhenMostlyRead);
  }).catch(() => {});

  return { render };
}
