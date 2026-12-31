// Executed inside the scan renderer. Only a verdict leaves the container.
import { chapterUrl, prepareChapter } from "../server/kindle/chapter.js";
import { renderChapter } from "../server/kindle/client.js";

let input = "";
for await (const chunk of process.stdin.setEncoding("utf8")) input += chunk;
const { url, label } = JSON.parse(input);
const chapter = chapterUrl(url);
if (!chapter) {
  console.log("Ineligible URL");
} else {
  const data = await renderChapter(chapter).catch(() => null);
  console.log(prepareChapter(chapter, data, label) ? "Readable" : "Unverified");
}
