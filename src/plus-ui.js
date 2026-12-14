import { PLUS_PLANS, PLUS_PRODUCT_LABELS, plusActive } from "./lib/plus.js";
import { PAYMENT_CHANNEL, SUPPORT_URL, TERMS_URL } from "./lib/payments-config.js";
import { computeYearRecap, recapText } from "./lib/reading-recap.js";
import { getLibraryView } from "./lib/storage.js";
import { READING_TIME_KEY } from "./lib/reading-time.js";
import { getStorageLocal } from "./lib/extension-api.js";

const ACCENT_KEY = "novel-tracker:accent";
const ACCENTS = [
  { id: "", label: "Copper" },
  { id: "jade", label: "Jade" },
  { id: "indigo", label: "Indigo" },
  { id: "plum", label: "Plum" }
];

const $ = (selector) => document.querySelector(selector);
const dateText = (iso) => new Date(iso).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" });

function element(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (name === "className") node.className = value;
    else if (name.startsWith("on")) node.addEventListener(name.slice(2), value);
    else node.setAttribute(name, value);
  }
  node.append(...children.filter((child) => child != null));
  return node;
}

function applyAccent(accent) {
  if (accent) document.documentElement.dataset.accent = accent;
  else delete document.documentElement.dataset.accent;
  try {
    if (accent) localStorage.setItem(ACCENT_KEY, accent);
    else localStorage.removeItem(ACCENT_KEY);
  } catch {
    // Without page storage the accent lasts for this visit only.
  }
}

function statusText(entitlements, account) {
  const plus = entitlements?.plus;
  if (!account?.signedIn) return "Plus belongs to your Novel Tracker account, so it works on every device you sign in to. Sign in to get it.";
  if (!plusActive(entitlements)) return entitlements?.purchase?.web || entitlements?.purchase?.appStore ? "You're on the free plan." : "Plus isn't on sale yet. Everything here stays free in the meantime.";
  const label = PLUS_PRODUCT_LABELS[plus.product] || "Plus";
  if (!plus.expiresAt) return `Plus is yours for good · ${label}. Thank you.`;
  return `Plus is active · ${label} · ${plus.willRenew ? "renews" : "ends"} ${dateText(plus.expiresAt)}`;
}

export function initPlus({ sendMessage }) {
  const dialog = $("#plus-dialog");
  let account = null;
  let entitlements = null;
  const say = (text) => {
    $("#plus-status").textContent = text;
  };

  function renderAccents() {
    const active = plusActive(entitlements);
    const current = document.documentElement.dataset.accent || "";
    $("#plus-accents").replaceChildren(...ACCENTS.map(({ id, label }) => element("button", {
      type: "button",
      role: "radio",
      className: "accent-swatch",
      "data-accent-choice": id || "copper",
      "aria-checked": String(current === id),
      "aria-disabled": String(!active && Boolean(id)),
      title: active || !id ? label : `${label} · Plus`,
      onclick: () => {
        if (id && !active) return say("Accent themes come with Plus.");
        applyAccent(id);
        renderAccents();
      }
    }, element("span", { "aria-hidden": "true" }), label)));
  }

  function renderPlans() {
    const plans = $("#plus-plans");
    const offers = entitlements?.offers || {};
    if (!account?.signedIn || plusActive(entitlements) || !entitlements?.purchase) return plans.replaceChildren();
    if (PAYMENT_CHANNEL !== "web") {
      return plans.replaceChildren(entitlements.purchase.appStore
        ? element("p", { className: "plus-app-note" }, "Get Plus in the Novel Tracker app on this device. It applies to the account you're signed in with here.")
        : "");
    }
    if (!entitlements.purchase.web) return plans.replaceChildren();
    plans.replaceChildren(...PLUS_PLANS
      .filter((plan) => plan.id !== "lifetime" || offers.lifetimeUntil)
      .map((plan, index) => element("button", {
        type: "button",
        className: index === 0 ? "plus-plan primary-card-action" : "plus-plan",
        onclick: async (event) => {
          const button = event.currentTarget;
          button.disabled = true;
          try {
            const { url } = await sendMessage("novel-tracker:plus-checkout", { plan: plan.id });
            window.open(url, "_blank", "noopener");
            say("Finish checking out in the new tab. Plus turns on here as soon as it's done.");
          } catch (error) {
            say(error.message);
          } finally {
            button.disabled = false;
          }
        }
      },
      element("strong", {}, plan.label),
      element("span", {}, `${plan.price} ${plan.period}`),
      plan.id === "lifetime" ? element("small", {}, `Until ${dateText(offers.lifetimeUntil)}`) : index === 0 ? element("small", {}, "Best value") : null)));
  }

  function render() {
    const active = plusActive(entitlements);
    $("#plus-menu-title").textContent = active ? "Plus is active" : "Plus";
    $("#plus-status").textContent = statusText(entitlements, account);
    $("#plus-account").textContent = account?.signedIn ? `Plus applies to ${account.email || account.name || "this account"}.` : "";
    const manage = $("#plus-manage");
    manage.hidden = !(active && PAYMENT_CHANNEL === "web" && entitlements.plus.manageable);
    if (active && entitlements.plus.source === "app_store") $("#plus-account").textContent += " Manage it in your Apple account's subscriptions.";
    renderAccents();
    renderPlans();
  }

  async function load(force = false) {
    try {
      account = (await sendMessage("novel-tracker:account-status"))?.account || null;
      entitlements = (await sendMessage("novel-tracker:plus-status", { force }))?.entitlements || null;
    } catch {
      // Keep the last answer; offline readers keep Plus through plusActive's grace.
    }
    // A lapsed Plus loses its accent; nothing else changes.
    if (!plusActive(entitlements) && document.documentElement.dataset.accent) applyAccent("");
    render();
  }

  const support = $("#support-link");
  if (PAYMENT_CHANNEL === "web" && SUPPORT_URL) {
    support.href = SUPPORT_URL;
    support.hidden = false;
  }
  $("#plus-terms").href = TERMS_URL;

  $("#plus-open").addEventListener("click", () => {
    $("#settings-menu").open = false;
    dialog.showModal();
    load(true);
  });
  $("#plus-manage").addEventListener("click", async () => {
    try {
      const { url } = await sendMessage("novel-tracker:plus-portal");
      window.open(url, "_blank", "noopener");
    } catch (error) {
      say(error.message);
    }
  });
  // Back from a checkout tab: pick up the purchase.
  window.addEventListener("focus", () => {
    if (dialog.open) load(true);
  });

  const recapDialog = $("#recap-dialog");
  let recap = null;
  $("#recap-open").addEventListener("click", async () => {
    if (!plusActive(entitlements)) {
      dialog.showModal();
      return load(true);
    }
    const [{ novels }, stored] = await Promise.all([getLibraryView(), getStorageLocal()?.get(READING_TIME_KEY) || {}]);
    recap = computeYearRecap(novels, stored?.[READING_TIME_KEY]);
    $("#recap-title").textContent = `Your ${recap.year} in reading`;
    $("#recap-copy").textContent = "Copy summary";
    const stat = (value, label) => element("div", { className: "recap-stat" }, element("strong", {}, String(value)), element("span", {}, label));
    $("#recap-body").replaceChildren(
      element("div", { className: "recap-stats" },
        stat(recap.chapters, "chapters"),
        stat(recap.novels, "novels"),
        stat(recap.readingDays, "reading days"),
        stat(recap.longestStreak, "day streak"),
        recap.minutes ? stat(Math.round(recap.minutes / 60), "hours on this device") : null),
      recap.busiestMonth ? element("p", {}, `Your busiest month was ${recap.busiestMonth.name}, with ${recap.busiestMonth.chapters} chapters.`) : element("p", {}, "No chapters recorded this year yet."),
      recap.topNovels.length ? element("ol", { className: "recap-top" }, ...recap.topNovels.map((novel) => element("li", {}, element("span", {}, novel.title), element("small", {}, `${novel.chapters} chapters`)))) : null
    );
    recapDialog.showModal();
  });
  $("#recap-copy").addEventListener("click", async (event) => {
    if (!recap) return;
    await navigator.clipboard.writeText(recapText(recap));
    event.currentTarget.textContent = "Copied";
  });

  load(false);
  return { refresh: () => load(true) };
}
