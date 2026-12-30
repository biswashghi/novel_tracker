import { expect } from "@playwright/test";

export const api = "http://localhost:" + (process.env.NOVEL_API_LOCAL_PORT || "8792");
export const realm = "http://localhost:" + (process.env.NOVEL_AUTH_LOCAL_PORT || "8793") + "/realms/novel-tracker";
export const credentials = { username: "e2e-tester", password: "novel-tracker-e2e-password" };

export async function pairKindle(kindle, phone) {
  await kindle.goto(api + "/kindle");
  await kindle.getByText("Sign in with phone").click();
  const code = await kindle.locator(".code").innerText();
  await phone.goto(realm + "/device?user_code=" + encodeURIComponent(code));
  await phone.locator("#username").fill(credentials.username);
  await phone.locator("#password").fill(credentials.password);
  await phone.locator("#kc-login").click();
  await phone.locator('[name="accept"]').click();
  await expect(phone.getByText("Device Login Successful")).toBeVisible();
  // The device grant has a minimum polling interval set by Keycloak.
  await expect(async () => {
    await kindle.getByText("Open my library").click();
    await expect(kindle.getByLabel("Search library")).toBeVisible({ timeout: 1000 });
  }).toPass({ intervals: [5000], timeout: 20000 });
}
