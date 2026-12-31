export function getExtensionApi() {
  return globalThis.browser || globalThis.chrome || null;
}

export function getStorageLocal() {
  return getExtensionApi()?.storage?.local || null;
}

export function requireStorageLocal() {
  const storage = getStorageLocal();
  if (!storage) throw new Error("Extension storage is unavailable");
  return storage;
}

// Safari serves extension pages from safari-web-extension://, which is the
// most direct way to tell it apart: it also answers to `chrome`, and
// user-agent sniffing breaks with every Safari release.
export function isSafariExtension(api = getExtensionApi()) {
  try {
    return /^safari-web-extension:/.test(api?.runtime?.getURL?.("") || "");
  } catch {
    return false;
  }
}

// The Apple app shows the library page itself (safari-native/app-bridge.js)
// and names the client platform it counts as. Null in every browser.
export function containingAppPlatform(api = getExtensionApi()) {
  return api?.runtime?.containingApp || null;
}
