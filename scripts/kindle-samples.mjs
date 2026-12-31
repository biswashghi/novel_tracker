// Ship only public fixture inputs. No test scripts or browser state go to the VPS.
import { SITES } from "../src/sites/index.js";
import { chapterUrl } from "../server/kindle/chapter.js";

const samples = {};
for (const site of SITES.filter(site => site.kindleReader)) {
  const layouts = (await import(`../tests/sites/${site.id}/live.js`)).default;
  samples[site.id] = layouts.flatMap(layout => layout.novels).map(novel => ({
    url: chapterUrl(novel.url),
    label: typeof novel.lastReadChapterLabel === "string" ? novel.lastReadChapterLabel : ""
  }));
}
console.log(JSON.stringify(samples));
