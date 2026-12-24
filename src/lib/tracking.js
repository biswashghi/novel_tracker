import { isAutoTrackedUrl } from "../sites/index.js";

/**
 * Readers otherwise assume they have to come back and save every chapter by
 * hand, so the popup and the library say whether a site's chapters are
 * followed for them.
 */
export const TRACKING = {
  auto: { iconName: "sync", tag: "Auto", saved: "Saved · Auto-tracked", hint: "Your place updates as you read" },
  manual: { iconName: "hand", tag: "Manual", saved: "Saved · Manual", hint: "Save each new chapter yourself" }
};

export function trackingMode(url) {
  return isAutoTrackedUrl(url) ? "auto" : "manual";
}

/** Fills in a `.tracking-tag`; `icon` is the page's own, for its own sprite. */
export function fillTrackingTag(node, mode, icon) {
  const { iconName, tag, hint } = TRACKING[mode];
  const text = document.createElement("span");
  text.textContent = tag;
  node.dataset.mode = mode;
  node.title = hint;
  node.replaceChildren(icon(iconName), text);
}
