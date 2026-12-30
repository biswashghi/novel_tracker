import test from "node:test";
import assert from "node:assert/strict";
import { getApiClientIdentity } from "../src/lib/api-client-identity.js";

for (const [platform, version, key, capabilities] of [
  ["chrome", "1.0.2", "chrome", { identity: {} }],
  ["firefox", "1.0.3", "browser", { identity: {}, runtime: { getBrowserInfo() {} } }],
  ["safari", "1.0.4", "browser", { runtime: { sendNativeMessage() {} } }]
]) {
  test("API client identity — " + platform, t => {
    for (const name of ["chrome", "browser"]) {
      const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
      t.after(() => {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else delete globalThis[name];
      });
      delete globalThis[name];
    }
    globalThis[key] = { ...capabilities, runtime: { ...capabilities.runtime, getManifest: () => ({ version }) } };
    assert.deepEqual(getApiClientIdentity(), { version, platform });
  });
}
