# Chrome / Edge release

Prepare and publish the Chrome/Edge release.

Common preparation (run locally before packaging):

```bash
npm ci
npm test
npm run build
npm run package:webstore
```

Steps:

1. Increment the version in `package.json`.
2. Run the packaging step to create the upload ZIP:

```bash
npm run package:webstore
```

3. Load `dist/` unpacked for a final manual verification (optional).
4. Confirm the production callback
   `https://meciopmpdehijfmbgbagndgknlmbmjoa.chromiumapp.org/oauth2` is on the
   Keycloak `novel-tracker-extension` client. Production deployment repairs
   this callback automatically, but the signed store build should still be
   tested after publishing.
5. Upload the ZIP from `release/` to the Chrome Web Store Developer Dashboard.

Verification checklist:

- Test local-only save/edit/delete/import/export flows.
- Verify Google sign-in and sync flows after publishing to confirm redirect URI and keys are correct.
- Ensure icons and manifest fields meet store requirements.

## One-time CI publishing setup

The GitHub Actions [secret table](../release.md#one-time-ci-setup) lists the
four inputs to `publish-chrome`. Keep the existing extension ID when changing
the publishing account.

1. Confirm the studio account manages the existing item in the Chrome Web
   Store dashboard. In the existing Google Cloud project, use a dedicated
   **Desktop app** OAuth client for publishing. Keep reader sign-in and the
   production consent screen unchanged.
2. Follow [Google's desktop OAuth flow](https://developers.google.com/identity/protocols/oauth2/native-app)
   with a loopback redirect, state validation and PKCE. Sign in as the studio,
   request only `https://www.googleapis.com/auth/chromewebstore`, and use
   offline access and explicit consent to obtain a refresh token.
3. Exchange the refresh token for a fresh access token. Use it for the same
   authenticated draft lookup as `scripts/chrome-webstore.mjs`. Check the
   returned item ID and version. Running the publisher itself can submit a
   release.
4. Store the client ID, client secret and refresh token together under the
   three `STUDIO_` names. Keep credentials out of command arguments, logs and
   source control. Confirm acceptance on the next approved release.
