import { getExtensionApi } from "./extension-api.js";
import { sendNativeMessage } from "./safari-native-messaging.js";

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

const SESSION_READ_TIMEOUT_MS = 5000;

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
    async sharedSession() {
      // A suspended native handler can leave every queued session read waiting.
      // Bound only the lookup, so a late reply cannot resume session adoption.
      let timer;
      try {
        const timeout = new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("Safari session lookup timed out")), SESSION_READ_TIMEOUT_MS);
        });
        const response = await Promise.race([request({ type: "novel-tracker.auth.get" }), timeout]);
        return response?.session || null;
      } finally {
        clearTimeout(timer);
      }
    },
    async storeSharedSession(session, expected = null) {
      await request({ type: "novel-tracker.auth.store", session, expected });
    },
    async clearSharedSession(expected) {
      await request({ type: "novel-tracker.auth.clear", expected });
    }
  };
}

export function getAuthPlatform(api = getExtensionApi()) {
  if (api?.identity?.getRedirectURL && api.identity?.launchWebAuthFlow) {
    return webExtensionIdentityPlatform(api.identity);
  }
  if (api?.runtime?.sendNativeMessage) return safariNativePlatform(api.runtime);
  throw new Error("This browser does not provide an interactive authentication adapter");
}
