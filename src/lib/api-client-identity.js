import { browserCapabilities, getExtensionApi } from "./extension-api.js";

export function getApiClientIdentity() {
  const api = getExtensionApi();
  return { version: api?.runtime?.getManifest?.()?.version || "unknown", platform: browserCapabilities(api).platform };
}
