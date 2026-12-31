export function getExtensionApi() {
  return globalThis.browser || globalThis.chrome || null;
}

// Transport and storage are capabilities. The public platform label is
// descriptive and cannot grant permission to use either identity adapter.
export function browserCapabilities(api = getExtensionApi()) {
  const app = containingAppPlatform(api);
  const interactive = Boolean(api?.identity?.getRedirectURL && api.identity.launchWebAuthFlow);
  const messaging = Boolean(api?.runtime?.sendNativeMessage);
  const native = messaging && Boolean(app || isSafariExtension(api) || !api?.identity);
  const platform = app || (native ? "safari" : api?.runtime?.getBrowserInfo ? "firefox" : "chrome");
  return { app, platform, native, interactive, messaging };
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
