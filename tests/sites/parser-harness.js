import { siteParserFiles } from "../../src/sites/index.js";

for (const file of siteParserFiles()) {
  await import(`../../src/${file}`);
}

export const { extractPageMetadataFromRoot } = globalThis.NovelTrackerPageMetadata;

export function createRoot({ title = "", selectors = {}, all = {} }) {
  return {
    title,
    querySelectorAll(selector) {
      return all[selector] || [];
    },
    querySelector(selector) {
      if (!(selector in selectors)) {
        return null;
      }

      const value = selectors[selector];
      if (value == null) {
        return null;
      }

      if (typeof value === "string") {
        return {
          textContent: value,
          content: value,
          href: value,
          src: value
        };
      }

      return value;
    }
  };
}
