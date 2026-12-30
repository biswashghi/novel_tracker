import { defineSite } from "../defaults.js";
import { pathId, pathMatch } from "../helpers.js";

const chapterRoute = /^\/[a-z-]+\/novel\/(\d+)\/[\w-]+\/(chapter-\d[\w.-]*)\/?$/i;
const homeWork = pathId(/^\/[a-z-]+\/novel\/(\d+)\/[\w-]+\/?$/i);

// Executed only in the anonymous server-side page, after its prose has
// been copied. Desktop and mobile toolbars can coexist outside the tracker.
function clickNext() {
  const current = location.pathname.match(/\/chapter-(\d+)\/?$/)?.[1];
  if (!current || document.querySelector(".chapter-tracker.active")?.id !== "tracker-" + current) return null;
  for (const button of document.querySelectorAll('button[type="button"]')) {
    if (button.innerText.trim() !== "Next" || button.disabled ||
        button.closest('form, [hidden], [inert], [aria-disabled="true"], [aria-hidden="true"]') ||
        !button.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
    const counter = button.previousElementSibling;
    const prev = counter?.previousElementSibling;
    // The second span holds a percentage with no separating whitespace.
    const count = counter?.matches(".chapter-status") && counter.querySelector("span")?.innerText.trim().match(/^Ch\.\s*(\d+)\s*\/\s*([\d,]+)$/);
    if (prev?.tagName !== "BUTTON" || prev.innerText.trim() !== "Prev" ||
        !count || count[1] !== current || Number(current) >= Number(count[2].replaceAll(",", ""))) continue;
    button.click();
    return "chapter-" + (Number(current) + 1);
  }
  return null;
}

export default defineSite({
  id: "wtrlab",
  kindleCompatible: false,
  kindleReader: { paragraphs: ".chapter-body .wtr-line", post: "/api/reader/get", clickNext },
  name: "WTR-LAB",
  hosts: ["wtr-lab.com"],
  subdomains: false,
  parserHelper: "lib/serial-parser.js",
  identity: {
    work: (url) => pathMatch(url, chapterRoute)?.[1] || homeWork(url),
    chapter: (url) => pathMatch(url, chapterRoute)?.[2] || ""
  },
  homeCover: {
    path: /^\/[a-z-]+\/novel\/(\d+)\/[\w-]+\/?$/i,
    selector: () => ".novel-cover img"
  },
  policy: { reason: "The reader and chapter list load dynamically." }
});
