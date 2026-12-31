const appearance = globalThis.novelAppearance;
const ACCENTS = [
  { id: "", label: "Copper", color: "#ad472e" },
  { id: "jade", label: "Jade", color: "#2f7a62" },
  { id: "indigo", label: "Indigo", color: "#4453a8" },
  { id: "plum", label: "Plum", color: "#8a3d78" }
];

const $ = (selector) => document.querySelector(selector);

export function initAppearance(createCard) {
  initThemeToggle();
  const editor = $("#appearance-dialog");
  const picker = $("#custom-color");
  const hex = $("#custom-hex");
  const layout = $("#library-layout");
  const type = $("#library-type");
  const library = $("#library");
  const sample = editor.querySelector(".appearance-preview");
  const phone = matchMedia("(max-width: 560px)");
  let draft;

  // Cards always collapse. Other layouts only collapse on a phone.
  function updateControls() {
    library.classList.toggle("collapsible", phone.matches || !document.documentElement.dataset.layout);
    sample.classList.toggle("collapsible", phone.matches || !editor.dataset.layout);
  }
  phone.addEventListener("change", updateControls);
  updateControls();

  function preview(accent, editingHex = false) {
    draft = { accent, layout: layout.value, type: type.value };
    appearance.apply(editor, draft);
    updateControls();
    const preset = ACCENTS.find(choice => choice.id === accent);
    picker.value = preset?.color || accent;
    if (!editingHex) hex.value = picker.value;
    for (const swatch of $("#accent-choices").children) {
      swatch.setAttribute("aria-pressed", String(swatch.dataset.accentChoice === (accent || "copper")));
    }
  }

  function editAppearance(value) {
    layout.value = value.layout || "cards";
    type.value = value.type || "classic";
    preview(value.accent || "");
  }

  for (const { id, label, color } of ACCENTS) {
    const swatch = document.createElement("button");
    swatch.type = "button";
    swatch.className = "accent-swatch";
    swatch.dataset.accentChoice = id || "copper";
    const dot = document.createElement("span");
    dot.style.background = color;
    dot.setAttribute("aria-hidden", "true");
    swatch.append(dot, label);
    swatch.addEventListener("click", () => preview(id));
    $("#accent-choices").append(swatch);
  }

  editor.addEventListener("close", () => {
    sample.replaceChildren();
    $("#appearance-open").focus();
  });
  $("#appearance-open").addEventListener("click", () => {
    editAppearance(appearance.current());
    // Use the same responsive markup as saved books, with inert sample data.
    const updatedAt = new Date().toISOString();
    sample.replaceChildren(createCard({
      id: "preview",
      title: "The Glass Sea",
      sourceSite: "example.org",
      updatedAt,
      chapterHistory: [{ url: "#", label: "Chapter 18 · The crossing", readAt: updatedAt }],
      lastReadChapterLabel: "Chapter 18 · The crossing",
      lastReadChapterUrl: "#",
      newChapters: { count: 3, latest: { url: "#", label: "Chapter 21" } }
    }, { preview: true }));
    editor.showModal();
  });
  picker.addEventListener("input", () => preview(picker.value));
  hex.addEventListener("input", () => {
    if (hex.validity.valid) preview("#" + hex.value.replace("#", ""), true);
  });
  for (const select of [layout, type]) {
    select.addEventListener("change", () => {
      draft.layout = layout.value;
      draft.type = type.value;
      appearance.apply(editor, draft);
      updateControls();
    });
  }
  $("#reset-appearance").addEventListener("click", () => editAppearance({}));
  $("#save-appearance").addEventListener("click", () => {
    if (!hex.reportValidity()) return;
    if (!appearance.save(draft)) {
      window.alert("Storage is unavailable. Your appearance will apply only to this visit.");
    }
    updateControls();
    editor.close();
  });
}

function initThemeToggle() {
  const THEME_FADE_MS = 420;
  const THEME_CHOICES = ["system", "light", "dark"];
  const THEME_LABELS = { system: "match system", light: "light", dark: "dark" };
  const themeToggle = document.querySelector("#theme-toggle");
  let themeFadeTimer = null;

  function readThemeChoice() {
    try {
      const saved = globalThis.localStorage?.getItem(appearance.themeKey);
      return THEME_CHOICES.includes(saved) ? saved : "system";
    } catch {
      return "system";
    }
  }

  function applyThemeChoice(choice) {
    if (choice === "system") {
      delete document.documentElement.dataset.theme;
    } else {
      document.documentElement.dataset.theme = choice;
    }

    themeToggle.dataset.themeChoice = choice;
    const label = `Theme: ${THEME_LABELS[choice]}`;
    themeToggle.setAttribute("aria-label", label);
    themeToggle.title = label;
  }

  themeToggle.addEventListener("click", () => {
    // Cycle from what is shown, not from storage: if storage is unavailable a
    // re-read would always say "system" and the toggle could never reach dark.
    const current = themeToggle.dataset.themeChoice || "system";
    const next = THEME_CHOICES[(THEME_CHOICES.indexOf(current) + 1) % THEME_CHOICES.length];
    try {
      globalThis.localStorage?.setItem(appearance.themeKey, next);
    } catch {
      // Still switch for this page view even if it cannot be remembered.
    }
    // Fade every surface together for the switch only (see .theme-changing),
    // rather than leaving colour transitions on everything all the time.
    const root = document.documentElement;
    root.classList.add("theme-changing");
    window.clearTimeout(themeFadeTimer);
    themeFadeTimer = window.setTimeout(() => root.classList.remove("theme-changing"), THEME_FADE_MS);
    applyThemeChoice(next);
  });

  applyThemeChoice(readThemeChoice());
}
