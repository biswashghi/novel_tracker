import { browserCapabilities, getExtensionApi } from "./extension-api.js";
import { nativeSessionRequest, sendNativeMessage } from "./safari-native-messaging.js";

export const SAFARI_OAUTH_REDIRECT_URI = "noveltracker://oauth/callback";

function webExtensionIdentityPlatform(identity) {
  return {
    kind: "web-extension-identity",
    redirectUri(path) {
      return identity.getRedirectURL(path);
    },
    authorize(url) {
      return identity.launchWebAuthFlow({ url, interactive: true });
    }
  };
}

function safariNativePlatform(runtime) {
  async function request(message) {
    const response = await sendNativeMessage(runtime, message);
    if (response?.error) throw new Error(response.error);
    return response;
  }
  return {
    kind: "safari-native",
    redirectUri() {
      return SAFARI_OAUTH_REDIRECT_URI;
    },
    async authorize(url) {
      const response = await request({
        type: "novel-tracker.oauth.authorize",
        authorizationUrl: url,
        callbackScheme: "noveltracker"
      });
      if (!response?.callbackUrl) throw new Error("Safari did not return an authorization callback");
      return response.callbackUrl;
    },
    async loginHint() {
      const response = await nativeSessionRequest(runtime, { type: "novel-tracker.auth.get" });
      return response?.loginHint;
    },
    async sharedSession() {
      const response = await nativeSessionRequest(runtime, { type: "novel-tracker.auth.get" });
      return response?.session || null;
    },
    async reserveRefresh(expected) {
      const result = await nativeSessionRequest(runtime, {
        type: "novel-tracker.sync-session", operation: "reserveRefresh", expected
      });
      if (!result?.ok) throw Error("Shared refresh unavailable");
    },
    async storeSharedSession(session, expected = null) {
      await nativeSessionRequest(runtime, { type: "novel-tracker.auth.store", session, expected });
    },
    async clearSharedSession(expected) {
      await nativeSessionRequest(runtime, { type: "novel-tracker.auth.clear", expected });
    }
  };
}

export function getAuthPlatform(api = getExtensionApi()) {
  const { interactive, native, messaging } = browserCapabilities(api);
  if (interactive && !native) {
    return webExtensionIdentityPlatform(api.identity);
  }
  if (messaging) return safariNativePlatform(api.runtime);
  throw new Error("This browser does not provide an interactive authentication adapter");
}
