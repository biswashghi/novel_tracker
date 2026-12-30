import { test, expect } from "@playwright/test";
import { api, realm, credentials, pairKindle } from "./fixtures/kindle.js";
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
    await kindle.getByLabel("Search library").fill(id);
    await kindle.getByText("Search", { exact: true }).click();
    await expect(kindle.locator("li")).toHaveCount(1);
    await expect(kindle.getByText("Open ↗")).toHaveAttribute("href", url + "/1");
    await kindle.locator(".book").click();
    await kindle.locator("[name=label]").fill("Chapter 2");
    await kindle.locator("[name=url]").fill(url + "/2");
    await kindle.getByText("Save bookmark").click();
    await expect(kindle.getByText("Saved to your library.")).toBeVisible();
    await expect(kindle.getByText("Open saved page")).toHaveAttribute("href", url + "/2");
    const pull = await request.get(api + API_ROUTES.pullSync, { headers, params: { cursor } });
    expect((await pull.json()).mutations).toContainEqual(expect.objectContaining({
      novelId: id, type: "checkpoint.record", payload: { event: expect.objectContaining({ url: url + "/2" }) }
    }));
    // Changing the destination must update both buttons, even though the
    // stored source name did not change. Exercise the built API image.
    const chikari = "https://chikari.moe/novels/" + id + "/3";
    await kindle.getByLabel("Chapter", { exact: true }).fill("Chapter 3");
    await kindle.getByLabel("Chapter URL").fill(chikari);
    await kindle.getByText("Save bookmark").click();
    await expect(kindle.getByText("Not compatible", { exact: true })).toBeVisible();
    await expect(kindle.getByText("Open saved page")).toHaveCount(0);
    await expect(kindle.getByLabel("Chapter URL")).toHaveValue(chikari);
    await kindle.getByRole("link", { name: "← Library", exact: true }).click();
    await expect(kindle.locator("li").filter({ hasText: id })).toContainText("Not compatible");
    await expect(kindle.getByText("Open ↗")).toHaveCount(0);
    await kindle.getByText("Sign out").click();
    await expect(kindle.getByText("Sign in with phone")).toBeVisible();
  } finally {
    await kindle.close();
    await push(mutation("novel.delete", {}));
  }
});
