import { checkLightpanda, renderChapter } from "./lightpanda.js";

// One process per chapter releases the CDP client's buffers immediately.
// Never put chapter URLs in process arguments or logs.
try {
  let chapter = "";
  for await (const chunk of process.stdin.setEncoding("utf8")) chapter += chunk;
  if (chapter) process.stdout.write(JSON.stringify(await renderChapter(chapter)));
  else await checkLightpanda();
} catch {
  process.exitCode = 1;
}
