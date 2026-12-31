import { snapshot, validSnapshot } from "./chapter-catalog.js";

const MAX_BYTES = 2 * 1024 * 1024;

export function retryDelay(failures, retryMs = 0) {
  const backoff = 15 * 60000 * 2 ** Math.min(7, failures);
  return Math.min(24 * 3600000, Math.max(backoff, retryMs));
}

export async function readBody(response) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    bytes += value.byteLength;
    if (bytes > MAX_BYTES) {
      await reader.cancel();
      throw new Error("Response too large");
    }
    text += decoder.decode(value, { stream: true });
  }
}

export async function fetchChapters(source, id, fetchImpl, previous = {}, shutdown) {
  const url = source.publicUrl(id);
  const headers = {};
  // A 304 can only refresh a snapshot that still matches this adapter.
  const revalidate = source.policy.conditional && (previous.etag || previous.modified) &&
    validSnapshot(previous.snapshot, source, id);
  if (revalidate && previous.etag) headers["if-none-match"] = previous.etag;
  if (revalidate && previous.modified) headers["if-modified-since"] = previous.modified;
  let response;
  try {
    const timeout = AbortSignal.timeout(source.policy.timeoutSeconds * 1000);
    const signal = shutdown ? AbortSignal.any([timeout, shutdown]) : timeout;
    response = await fetchImpl(url, { headers, credentials: "omit", redirect: "error", signal });
    if (response.status === 304 && revalidate) {
      return { outcome: "unchanged", data: previous.snapshot, etag: previous.etag, modified: previous.modified };
    }
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status >= 400 && response.status < 500 && ![403, 408, 429].includes(response.status)) return { outcome: "gone" };
      const retry = response.headers.get("retry-after");
      const retryMs = Number(retry) * 1000 || Date.parse(retry) - Date.now() || 0;
      return { outcome: [429, 403].includes(response.status) ? "blocked" : "http", retryMs };
    }
    const data = snapshot(source.parse(await readBody(response), url));
    if (!validSnapshot(data, source, id)) return { outcome: "layout" };
    return { outcome: "ok", data, etag: response.headers.get("etag"), modified: response.headers.get("last-modified") };
  } catch {
    return { outcome: response ? "layout" : "network" };
  }
}
