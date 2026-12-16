// The Chrome Web Store v1.1 publish API calls the release makes.
// https://developer.chrome.com/docs/webstore/api/v1
export const CHROME_WEB_STORE_API = "https://www.googleapis.com/chromewebstore/v1.1/items";
const UPLOAD_API = "https://www.googleapis.com/upload/chromewebstore/v1.1/items";

// The store refuses to publish an item that is already under review.
const alreadyInReview = (text) =>
  /ITEM_PENDING_REVIEW|pending review|(?:is|already)(?: currently| being)? (?:under|in) review/i.test(text);

/**
 * Uploads `zip` as `version` and submits it for review, or finishes a release
 * an earlier run left part way: the draft can already hold this version (the
 * upload went through but publishing failed) or be in review already.
 */
export async function releaseToChrome({ extensionId, accessToken, version, zip, fetchImpl = fetch }) {
  const headers = { Authorization: `Bearer ${accessToken}` };

  const itemResponse = await fetchImpl(`${CHROME_WEB_STORE_API}/${extensionId}?projection=DRAFT`, { headers });
  if (!itemResponse.ok) {
    throw new Error(`Chrome Web Store item lookup failed: ${itemResponse.status} ${await itemResponse.text()}`);
  }
  const { crxVersion } = await itemResponse.json();

  const uploaded = crxVersion !== version;
  if (uploaded) {
    const uploadResponse = await fetchImpl(`${UPLOAD_API}/${extensionId}?uploadType=media`, {
      method: "PUT",
      headers: { ...headers, "Content-Type": "application/zip" },
      body: zip
    });
    if (!uploadResponse.ok) {
      throw new Error(`Chrome Web Store upload failed: ${uploadResponse.status} ${await uploadResponse.text()}`);
    }
  }

  const publishResponse = await fetchImpl(`${CHROME_WEB_STORE_API}/${extensionId}/publish`, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" }
  });
  const publishText = await publishResponse.text();
  if (alreadyInReview(publishText)) return { uploaded, outcome: "in-review", detail: publishText };
  if (!publishResponse.ok) {
    throw new Error(`Chrome Web Store publish failed: ${publishResponse.status} ${publishText}`);
  }
  return { uploaded, outcome: "submitted", detail: publishText };
}
