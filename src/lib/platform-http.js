import { browserCapabilities, getExtensionApi } from "./extension-api.js";
import { sendNativeMessage } from "./safari-native-messaging.js";

// Normal sync can include a full snapshot. Keep its budget separate from
// the shorter optional handoff calls, even if the native reply is lost.
const NATIVE_HTTP_TIMEOUT_MS = 60_000;

function nativeResponse(result) {
  if (result?.error) throw new Error(result.error);
  if (!Number.isInteger(result?.status) || typeof result?.body !== "string") {
    throw new Error("Safari did not return an HTTP response");
  }
  return {
    ok: result.status >= 200 && result.status < 300,
    status: result.status,
    headers: new Headers(result.headers || {}),
    text: async () => result.body,
    json: async () => JSON.parse(result.body)
  };
}

export async function platformFetch(url, options = {}) {
  const api = getExtensionApi();
  if (browserCapabilities(api).native) {
    const timeoutMs = options.timeoutMs || NATIVE_HTTP_TIMEOUT_MS;
    const headers = Object.fromEntries(new Headers(options.headers || {}).entries());
    return nativeResponse(await sendNativeMessage(api.runtime, {
      type: "novel-tracker.http.request",
      url: String(url),
      timeoutMs,
      restricted: options.redirect === "error",
      method: String(options.method || "GET").toUpperCase(),
      headers,
      body: typeof options.body === "string" ? options.body : ""
    }, options.signal ?? AbortSignal.timeout(timeoutMs)));
  }
  return fetch(url, options);
}
