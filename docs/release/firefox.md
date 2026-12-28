# Firefox release

Prepare and publish the Firefox desktop and Android release.

Common preparation (run locally before packaging):

```bash
npm ci
npm test
npm run build
npm run build:firefox
npm run package:firefox
```

Steps:

1. Run `npm run build:firefox` to produce `dist-firefox/`.
2. Optionally load `dist-firefox/` temporarily in Firefox for manual testing.
3. Run the packaging step to create the AMO upload package:

```bash
npm run package:firefox
```

4. Submit `release/novel-tracker-extension-firefox-<version>.zip` to AMO using
   the stable ID `novel-tracker@bghimire.com`.

Notes:

- Firefox declares no required off-device collection for local-only use. At the
  sign-in gesture it requests the optional authentication, identifying,
  browsing activity, website activity, and website content categories needed
  to synchronize the library. Denial leaves the reader signed out and all data
  local.
- Register the exact callback returned by `identity.getRedirectURL("oauth2")`
  in Keycloak and test the signed AMO build on Android.

## One-time CI publishing setup

The `publish-firefox` job uses the studio account for both signing and listing
updates. See the [secret table](../release.md#one-time-ci-setup).

1. Sign in to [Manage API Keys](https://addons.mozilla.org/developers/addon/api/key/)
   as the studio Owner of `novel-tracker@bghimire.com`. Confirm the account
   before generating keys. Regeneration can invalidate a working pair.
2. With a [short-lived JWT](https://mozilla.github.io/addons-server/topics/api/auth.html),
   read `/api/v5/accounts/profile/` and the add-on's
   [author detail](https://mozilla.github.io/addons-server/topics/api/authors.html)
   for that profile. Verify the studio identity and Owner role before signing.
3. Save the JWT issuer as `STUDIO_AMO_API_KEY` and its secret as
   `STUDIO_AMO_API_SECRET` in GitHub Actions. Check the next approved release
   for successful signing and listing updates.
4. When data practices change, compare the [public Firefox privacy policy](https://addons.mozilla.org/en-US/firefox/addon/novel-tracker-extension/privacy/)
   with [the repository policy](../privacy-policy.md). Update the policy under
   **Manage Authors & License** and verify the public text and author visibility.
