const appearance = globalThis.novelAppearance;
const ACCENTS = [
  { id: "", label: "Copper", color: "#ad472e" },
  { id: "jade", label: "Jade", color: "#2f7a62" },
  { id: "indigo", label: "Indigo", color: "#4453a8" },
  { id: "plum", label: "Plum", color: "#8a3d78" }
];

const $ = (selector) => document.querySelector(selector);

export function initAppearance(createCard) {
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

  const settings = $("#settings-menu");
  editor.addEventListener("close", () => {
    sample.replaceChildren();
    settings.querySelector("summary").focus();
  });
  $("#appearance-open").addEventListener("click", () => {
    editAppearance(appearance.current());
    settings.open = false;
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
