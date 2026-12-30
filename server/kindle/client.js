const worker = "http://renderer:3090";

export async function renderChapter(url) {
  const res = await fetch(worker + "/render", {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(30000),
    headers: { "content-type": "application/json" }, body: JSON.stringify({ url })
  });
  if (!res.ok || !(Number(res.headers.get("content-length")) <= 1500000)) return null;
  return res.json();
}
