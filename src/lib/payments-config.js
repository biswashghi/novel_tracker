// Where this build sells Plus and takes tips. scripts/build.mjs rewrites this
// file for Safari, whose extension pages must not link to outside payment
// (App Store guideline 3.1.1): there the Novel Tracker app sells Plus.
export const PAYMENT_CHANNEL = "web";

// The tip page, such as Ko-fi or GitHub Sponsors. Empty hides the Support link.
export const SUPPORT_URL = "";

export const TERMS_URL = "https://github.com/biswashghi/novel_tracker/blob/main/docs/terms-of-sale.md";
