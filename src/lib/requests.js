// Request forms are GitHub issue forms. A prefilled site carries only the
// hostname: the page's path is reading history.
const NEW_ISSUE = "https://github.com/biswashghi/novel_tracker/issues/new";

export const FEATURE_REQUEST_URL = `${NEW_ISSUE}?template=feature-request.yml`;

export function siteRequestUrl(pageUrl) {
  const url = new URL(`${NEW_ISSUE}?template=site-request.yml`);
  try {
    const { hostname, protocol } = new URL(pageUrl);
    if (protocol === "http:" || protocol === "https:") {
      url.searchParams.set("site", hostname.replace(/^www\./, ""));
      url.searchParams.set("title", `Site request: ${hostname.replace(/^www\./, "")}`);
    }
  } catch {
    // No page to describe: an empty form.
  }
  return url.href;
}
