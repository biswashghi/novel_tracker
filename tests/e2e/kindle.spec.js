import { credentials } from "./fixtures/auth.js";
import { test, expect } from "@playwright/test";
import { api, realm, pairKindle, searchKindle, saveKindleBookmark } from "./fixtures/kindle.js";
import { readFileSync } from "node:fs";
import { apiClientHeaders, API_ROUTES } from "../../src/lib/api-version.js";

const { version } = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url)));

// Run against the disposable local realm only. The phone and e-reader use
// independent cookie jars. No request goes to a real novel site.
test("Kindle pairs without JavaScript and sends a manual bookmark back through sync", async ({ browser, page: phone, request }) => {
  const auth = await request.post(realm + "/protocol/openid-connect/token", {
    form: { ...credentials, grant_type: "password", client_id: "novel-tracker-extension", scope: "openid" }
  });
  expect(auth.ok()).toBeTruthy();
  const headers = { authorization: "Bearer " + (await auth.json()).access_token, ...apiClientHeaders({ version, platform: "integration" }) };
  const id = "kindle-" + crypto.randomUUID();
  const url = "https://example.test/" + id;
  const mutation = (type, payload) => ({
    mutationId: crypto.randomUUID(), deviceId: id, novelId: id, generation: 1, type, payload,
    clock: { wallMs: Date.now(), logical: 0, actorId: id }
  });
  const push = (change) => request.post(api + API_ROUTES.pushMutations, { headers, data: { mutations: [change] } });
  const seed = await push(mutation("novel.create", {
    title: id, sourceSite: "example.test", status: "active", event: { id, label: "Chapter 1", url: url + "/1" }
  }));
  expect(seed.ok()).toBeTruthy();
  const cursor = (await seed.json()).cursor;
  const kindle = await browser.newPage({ javaScriptEnabled: false, viewport: { width: 600, height: 800 } });
  try {
    await pairKindle(kindle, phone);
    expect((await kindle.request.get(api + API_ROUTES.pullSync)).status()).toBe(401);
    await searchKindle(kindle, id, url + "/1");
    await saveKindleBookmark(kindle, "Chapter 2", url + "/2");
    await expect(kindle.getByText("Visit site ↗")).toHaveAttribute("href", url + "/2");
    const pull = await request.get(api + API_ROUTES.pullSync, { headers, params: { cursor } });
    expect((await pull.json()).mutations).toContainEqual(expect.objectContaining({
      novelId: id, type: "checkpoint.record", payload: { event: expect.objectContaining({ url: url + "/2" }) }
    }));
    // Changing the destination must update both buttons, even though the
    // stored source name did not change. Exercise the built API image.
    const chikari = "https://chikari.moe/novels/" + id + "/3";
    await saveKindleBookmark(kindle, "Chapter 3", chikari);
    await expect(kindle.getByText("Unavailable on Kindle", { exact: true })).toBeVisible();
    await expect(kindle.getByText("Visit site ↗")).toHaveCount(0);
    await expect(kindle.getByLabel("Chapter URL")).toHaveValue(chikari);
    await kindle.getByRole("link", { name: "← Library", exact: true }).click();
    await expect(kindle.locator("li").filter({ hasText: id })).toContainText("Unavailable on Kindle");
    await expect(kindle.getByText("Visit site ↗")).toHaveCount(0);
    await kindle.getByText("Sign out", { exact: true }).click();
    await expect(kindle.getByText("Sign in with phone")).toBeVisible();
  } finally {
    await kindle.close();
    await push(mutation("novel.delete", {}));
  }
});
