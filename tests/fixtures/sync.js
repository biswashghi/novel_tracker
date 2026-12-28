import { SyncClient } from "../../src/lib/sync-client.js";

export function syncClient(fetchImpl, options = {}) {
  return new SyncClient({
    baseUrl: "https://api.test/",
    getAccessToken: async () => "token",
    fetchImpl,
    ...options
  });
}
