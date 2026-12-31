import { loginForm } from "./auth.js";
import { expect } from "@playwright/test";

export const api = "http://localhost:" + (process.env.NOVEL_API_LOCAL_PORT || "8792");
export const realm = "http://localhost:" + (process.env.NOVEL_AUTH_LOCAL_PORT || "8793") + "/realms/novel-tracker";

export async function pairKindle(kindle, phone) {
  await kindle.goto(api + "/kindle");
  await kindle.getByText("Sign in with phone").click();
  const code = await kindle.locator(".code").innerText();
  await phone.goto(realm + "/device?user_code=" + encodeURIComponent(code));
  await loginForm(phone);
  await phone.locator('[name="accept"]').click();
  await expect(phone.getByText("Device Login Successful")).toBeVisible();
  // The device grant has a minimum polling interval set by Keycloak.
  await expect(async () => {
    await kindle.getByText("Open my library").click();
    await expect(kindle.getByLabel("Search library")).toBeVisible({ timeout: 1000 });
  }).toPass({ intervals: [5000], timeout: 20000 });
}

export async function searchKindle(kindle, title, url) {
  await kindle.getByLabel("Search library").fill(title);
  await kindle.getByRole("button", { name: "Search" }).click();
  await expect(kindle.locator("li")).toHaveCount(1);
  await expect(kindle.getByText("Visit site ↗")).toHaveAttribute("href", url);
  await kindle.locator(".book").click();
}

export async function saveKindleBookmark(kindle, label, url) {
  await kindle.getByLabel("Chapter", { exact: true }).fill(label);
  await kindle.getByLabel("Chapter URL").fill(url);
  await kindle.getByText("Save bookmark").click();
  await expect(kindle.getByText("Saved to your library.")).toBeVisible();
}
