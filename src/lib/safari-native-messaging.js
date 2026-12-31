import { HANDOFF } from "./sync-protocol.js";
// Shared native-messaging transport used by both the Safari OAuth adapter
// (auth-platform.js) and the Safari HTTP adapter (platform-http.js). Safari
// Web Extensions talk to their containing app through `sendNativeMessage`
// instead of network APIs, so this is the one place that wraps its
// callback-or-promise contract into a normal Promise.
export const SAFARI_NATIVE_APP_ID = "app.noveltracker.extension";

export function sendNativeMessage(runtime, message, signal) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (value, error) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", cancel);
      if (error) reject(error);
      else resolve(value);
    };
    const cancel = () => finish(undefined, signal.reason);
    signal?.addEventListener("abort", cancel, { once: true });
    const callback = (value) => {
      const runtimeError = runtime.lastError;
      finish(value, runtimeError ? new Error(runtimeError.message || String(runtimeError)) : null);
    };
    try {
      let result;
      try {
        result = runtime.sendNativeMessage(SAFARI_NATIVE_APP_ID, message, callback);
      } catch {
        result = runtime.sendNativeMessage(message, callback);
      }
      if (result?.then) result.then((value) => finish(value), (error) => finish(undefined, error));
      else if (result !== undefined && result !== null) finish(result);
    } catch (error) {
      finish(undefined, error);
    }
  });
}

// Session operations are bounded even when a suspended extension never replies.
export async function nativeSessionRequest(runtime, message) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("Safari session lookup timed out")), HANDOFF.nativeMs);
  try {
    const response = await sendNativeMessage(runtime, message, controller.signal);
    if (response?.error) throw new Error(response.error);
    return response;
  } finally {
    clearTimeout(timer);
  }
}
