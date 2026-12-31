// Executed inside the scan renderer. Only a verdict leaves the container.
import { chapterUrl, loadChapter } from "../server/kindle/chapter.js";
import { renderChapter } from "../server/kindle/client.js";

let input = "";
for await (const chunk of process.stdin.setEncoding("utf8")) input += chunk;
const { url, label } = JSON.parse(input);
const chapter = chapterUrl(url);
const result = chapter && await loadChapter(chapter, renderChapter, label);
console.log(!chapter ? "Ineligible URL" : result ? "Readable" : "Unverified");
