import { element, icon, sendMessage } from "./ui.js";
import { getExtensionApi, containingAppPlatform } from "./extension-api.js";
import { requireFirefoxSyncDataConsent } from "./firefox-data-consent.js";
import { AUTH_PROVIDERS } from "./config.js";

function setVisible(element, visible) {
  if (!element) return;
  element.hidden = !visible;
  element.classList.toggle("is-hidden", !visible);
}

function providerName(providerId) {
  const provider = AUTH_PROVIDERS.find((candidate) => candidate.id === providerId);
  // Labels read "Sign in with Google"; the bare name is what reads well mid-sentence.
  return provider ? provider.label.replace(/^Sign in with\s+/i, "") : "";
}

async function withBusy(button, operation) {
  button.disabled = true;
  button.classList.add("busy");

  try {
    return await operation();
  } catch (error) {
    window.alert(error.message || "The account request failed.");
    return null;
  } finally {
    button.disabled = false;
    button.classList.remove("busy");
  }
}

export function initAccount({ refresh, formatRelativeDate }) {
  const accountTitle = document.querySelector("#account-title");
  const syncDetail = document.querySelector("#sync-detail");
  const syncIndicator = document.querySelector("#sync-indicator");

  const signInActions = document.querySelector("#sign-in-actions");
  const signOutButton = document.querySelector("#sign-out");
  const syncNowButton = document.querySelector("#sync-now");
  const deleteAccountButton = document.querySelector("#delete-account");
  const accountDetails = document.querySelector("#account-details");

  // On phones the account pill in the top bar is hidden for lack of room, and
  // a short line under the heading carries its state instead. Mirror the pill
  // rather than render both, so every path that updates it (sign-in, sync,
  // errors) keeps the two in step.
  const syncLineText = document.querySelector("#sync-line-text");
  const syncLineDot = document.querySelector("#sync-line-dot");

  function mirrorSyncLine() {
    syncLineText.textContent = `${accountTitle.textContent.trim()} · ${syncDetail.textContent.trim()}`;
    syncLineDot.className = syncIndicator.className;
    document.querySelector("#settings-account").textContent = accountTitle.textContent.trim();
    document.querySelector("#settings-sync").textContent = syncDetail.textContent.trim();
  }

  new MutationObserver(mirrorSyncLine).observe(document.querySelector(".account-summary"), {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["class"]
  });

  function renderAccount(snapshot) {
    const account = snapshot?.account || {};
    const sync = snapshot?.sync || {};
    const signedIn = Boolean(account.signedIn);

    // Signed out: only the sign-in buttons are shown. Signed in: Sync, and the account in Settings.
    setVisible(signInActions, !signedIn && !account.sharedPending);
    setVisible(reviewSync, account.sharedPending);
    setVisible(syncNowButton, signedIn);
    setVisible(accountDetails, signedIn);

    syncIndicator?.classList.remove("syncing", "error", "signed-out");

    if (signedIn) {
      accountTitle.textContent = account.name || account.email || "Novel Tracker account";
    } else {
      accountTitle.textContent = "On this device";
      syncIndicator?.classList.add("signed-out");
    }

    if (account.sharedPending) {
      syncDetail.textContent = "Review account before syncing";
    } else if (!signedIn) {
      syncDetail.textContent = "No account needed";
    } else if (sync.state === "syncing") {
      syncDetail.textContent = "Synchronizing…";
      syncIndicator?.classList.add("syncing");
    } else if (sync.state === "error") {
      syncDetail.textContent = sync.lastError ? `Sync paused · ${sync.lastError}` : "Sync paused";
      syncIndicator?.classList.add("error");
    } else if (sync.lastError) {
      // Synced, but the server refused some changes (e.g. schema drift).
      syncDetail.textContent = `Synced ${formatRelativeDate(sync.lastSyncedAt)} · ${sync.lastError}`;
      syncIndicator?.classList.add("error");
    } else if (sync.lastSyncedAt) {
      syncDetail.textContent = `Synced ${formatRelativeDate(sync.lastSyncedAt)}`;
    } else {
      syncDetail.textContent = "Ready to sync";
    }
  }

  async function refreshAccount() {
    try {
      renderAccount(await sendMessage("novel-tracker:account-status"));
    } catch (error) {
      syncDetail.textContent = error.message;
      syncIndicator.classList.add("error");
    }
  }

  const reviewSync = element("button", "top-action primary-action", "Review sync");
  reviewSync.hidden = true;
  signInActions.after(reviewSync);
  reviewSync.addEventListener("click", () => withBusy(reviewSync, async () => {
    const { account } = await sendMessage("novel-tracker:account-status");
    if (!account.sharedPending) return refreshAccount();
    const confirmed = await confirmAccountSwitch(account);
    renderAccount(await sendMessage(confirmed ? "novel-tracker:account-confirm" : "novel-tracker:account-cancel", { pendingId: account.pendingId }));
    await refresh();
  }));

  function confirmAccountSwitch({ pendingEmail, pendingProvider }) {
    const dialog = document.querySelector("#account-switch");
    const name = providerName(pendingProvider);
    const account = name ? `your ${name} account` : "the new account";
    document.querySelector("#account-switch-target").textContent =
      pendingEmail ? `${account} (${pendingEmail})` : account;

    // Escape preserves a dialog's last return value, even after a previous merge.
    dialog.returnValue = "cancel";
    return new Promise((resolve) => {
      dialog.addEventListener("close", () => resolve(dialog.returnValue === "merge"), { once: true });
      dialog.showModal();
    });
  }

  async function startSignIn(provider) {
    await requireFirefoxSyncDataConsent();
    let snapshot = await sendMessage("novel-tracker:account-sign-in", { provider });

    if (snapshot.account?.needsAccountConfirmation) {
      const confirmed = await confirmAccountSwitch(snapshot.account);
      snapshot = await sendMessage(confirmed ? "novel-tracker:account-confirm" : "novel-tracker:account-cancel", { pendingId: snapshot.account.pendingId });
    }

    renderAccount(snapshot);
    await refresh();
  }

  function renderProviderButtons() {
    for (const provider of AUTH_PROVIDERS) {
      const button = document.createElement("button");
      button.type = "button";
      button.id = `sign-in-${provider.id}`;
      button.className = "top-action primary-action sign-in-button";
      button.dataset.provider = provider.id;
      // The visible label is hidden on narrow screens; keep the button named.
      button.setAttribute("aria-label", provider.label);

      const label = document.createElement("span");
      label.textContent = provider.label;
      button.append(icon(provider.icon || "user"), label);

      button.addEventListener("click", () => withBusy(button, () => startSignIn(provider.id)));
      signInActions.append(button);
    }
  }

  // Safari on iOS can't run a sign-in from the extension (SafariWebExtension-
  // Handler refuses it and points at the app), so offering Google and Apple
  // buttons there only leads to an error. Send the reader to the app instead:
  // it registers noveltracker://, and the extension picks up the session the
  // app stores in the shared keychain.
  function renderAppSignInLink() {
    const link = document.createElement("a");
    link.id = "sign-in-app";
    link.className = "top-action primary-action app-sign-in";
    link.href = "noveltracker://sign-in";
    link.title = "Sign in from the Novel Tracker app to sync this library";

    const label = document.createElement("span");
    label.textContent = "Sign in";
    const detail = document.createElement("span");
    detail.className = "app-sign-in-detail";
    detail.textContent = " with the app";
    label.append(detail);
    link.setAttribute("aria-label", "Sign in with the app");
    link.append(icon("user"), label);
    signInActions.append(link);
  }

  async function isIOSSafari() {
    try {
      return (await getExtensionApi()?.runtime?.getPlatformInfo?.())?.os === "ios";
    } catch {
      return false;
    }
  }

  isIOSSafari().then((iOS) => (iOS ? renderAppSignInLink() : renderProviderButtons()));

  /* =========================================================
     SYNC
  ========================================================= */

  syncNowButton.addEventListener("click", () =>
    withBusy(syncNowButton, async () => {
      syncDetail.textContent = "Synchronizing…";
      syncIndicator.classList.add("syncing");

      const snapshot = await sendMessage("novel-tracker:sync-now");
      renderAccount(snapshot);
      await refresh();
    })
  );

  /* =========================================================
     SIGN OUT
  ========================================================= */

  signOutButton.addEventListener("click", () =>
    withBusy(signOutButton, async () => {
      renderAccount(await sendMessage("novel-tracker:account-sign-out"));
    })
  );

  /* =========================================================
     DELETE ACCOUNT
  ========================================================= */

  deleteAccountButton.addEventListener("click", () =>
    withBusy(deleteAccountButton, async () => {
      const confirmed = window.confirm(
        "Permanently delete your Novel Tracker account? This removes the account and everything synced to it. " +
        (containingAppPlatform()
          ? "The library in this app is removed too. You can export it first. The library saved in Safari on this device stays."
          : "Your library will remain on this device, and you can export it first from the library page.")
      );
      if (!confirmed) return;

      renderAccount(await sendMessage("novel-tracker:account-delete"));
    })
  );

  return refreshAccount;
}
