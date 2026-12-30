import { MAX_RENDER_BYTES } from "./chapter.js";

const worker = "http://renderer:3090";

export async function renderChapter(url) {
  const res = await fetch(worker + "/render", {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(30000),
    headers: { "content-type": "application/json" }, body: JSON.stringify({ url })
  });
  const size = Number(res.headers.get("content-length"));
  if (!res.ok || !Number.isSafeInteger(size) || size <= 0 || size > MAX_RENDER_BYTES) {
    await res.body?.cancel();
    return null;
  }
  return res.json();
}
