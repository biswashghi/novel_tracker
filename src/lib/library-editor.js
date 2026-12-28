import { actionButton, element, icon } from "./ui.js";
import { MAX_NOTES_LENGTH, normalizeTags } from "./storage.js";

// The one set of status names: card pills, the edit form and the filter all
// use it (the popup's select says the same).
export const STATUS_LABELS = { active: "Reading", paused: "Paused", completed: "Completed", dropped: "Dropped" };

function field(labelText, name, value, placeholder = "") {
  const wrapper = element("div", "field");
  const label = element("label", "", labelText);
  const input = document.createElement("input");
  input.name = name;
  input.placeholder = placeholder;
  input.value = String(value || "");
  wrapper.append(label, input);
  return wrapper;
}

function notesField(value) {
  const wrapper = element("div", "field field-wide");
  const label = element("label", "", "Notes");
  const textarea = document.createElement("textarea");
  textarea.name = "notes";
  textarea.rows = 3;
  textarea.maxLength = MAX_NOTES_LENGTH;
  textarea.placeholder = "Personal notes about this novel…";
  textarea.value = String(value || "");
  wrapper.append(label, textarea);
  return wrapper;
}

function ratingField(value) {
  const wrapper = element("div", "field");
  const label = element("span", "rating-label", "Rating");
  const picker = element("div", "rating-input");
  picker.setAttribute("role", "group");
  picker.setAttribute("aria-label", "Rating");

  const hidden = document.createElement("input");
  hidden.type = "hidden";
  hidden.name = "rating";
  hidden.value = String(value || 0);

  function paint() {
    const current = Number(hidden.value) || 0;
    for (const button of picker.querySelectorAll("button")) {
      button.setAttribute("aria-pressed", String(Number(button.dataset.value) === current));
      button.classList.toggle("is-filled", Number(button.dataset.value) <= current);
    }
  }

  for (let starValue = 1; starValue <= 5; starValue += 1) {
    const button = element("button", "rating-star");
    button.type = "button";
    button.dataset.value = String(starValue);
    button.setAttribute("aria-label", `Rate ${starValue} star${starValue === 1 ? "" : "s"}`);
    button.append(icon("star"));
    button.addEventListener("click", () => {
      const current = Number(hidden.value) || 0;
      hidden.value = String(current === starValue ? 0 : starValue);
      paint();
    });
    picker.append(button);
  }

  paint();
  wrapper.append(label, picker, hidden);
  return wrapper;
}

// Each link picker lists the whole library. Build only the one being edited.
export function createEditForm(novel, novels) {
  const form = element("form", "edit-grid");
  form.dataset.form = "edit";
  form.append(
    field("Novel title", "title", novel.title),
    field("Chapter", "lastReadChapterLabel", novel.lastReadChapterLabel),
    field("Current page", "lastReadChapterUrl", novel.lastReadChapterUrl),
    field("Novel home", "novelHomeUrl", novel.novelHomeUrl),
    field("Cover image", "coverImageUrl", novel.coverImageUrl),
    field("Tags", "tags", Array.isArray(novel.tags) ? novel.tags.join(", ") : "", "comma, separated, tags"),
    ratingField(novel.rating),
    notesField(novel.notes)
  );

  const statusField = element("div", "field");
  const statusLabel = element("label", "", "Status");
  const statusSelect = document.createElement("select");
  statusSelect.name = "status";

  for (const [value, label] of Object.entries(STATUS_LABELS)) {
    const option = element("option", "", label);
    option.value = value;
    option.selected = novel.status === value;
    statusSelect.append(option);
  }
  statusField.append(statusLabel, statusSelect);

  const linkField = element("div", "field");
  const linkLabel = element("label", "", "Same novel as");
  const linkSelect = document.createElement("select");
  linkSelect.name = "aliasOf";
  const unlinked = element("option", "", "Not linked");
  unlinked.value = "";
  linkSelect.append(unlinked);
  for (const other of novels.filter((item) => item.id !== novel.id && !item.aliasOf)) {
    const option = element("option", "", `${other.title} (${other.sourceSite})`);
    option.value = other.id;
    option.selected = novel.aliasOf === other.id;
    linkSelect.append(option);
  }
  linkField.append(linkLabel, linkSelect);

  const formActions = element("div", "actions");
  const submit = element("button", "primary-card-action");
  submit.type = "submit";
  submit.append(icon("check"), document.createTextNode("Save changes"));
  formActions.append(submit, actionButton("Cancel", "cancel", null));

  // Status sits beside Rating, ahead of the full-width Notes.
  form.insertBefore(statusField, form.querySelector(".field-wide"));
  form.insertBefore(linkField, form.querySelector(".field-wide"));
  form.append(formActions);
  const alert = element("p", "field-wide sync-issue");
  alert.setAttribute("role", "alert");
  form.append(alert);
  for (const label of form.querySelectorAll("label")) {
    const control = label.nextElementSibling;
    control.id = `edit-${novel.id}-${control.name}`;
    label.htmlFor = control.id;
  }
  return { form, data: new FormData(form), expectedHead: novel.headId, expectedGeneration: novel.generation };
}

export function editorChanges({ form, data, expectedHead, expectedGeneration }) {
  const current = new FormData(form);
  const patch = {};
  for (const [key, value] of current) {
    if (value === data.get(key)) continue;
    patch[key] = key === "rating" ? Number(value) : key === "tags" ? normalizeTags(value) : value.trim();
  }
  if (Object.hasOwn(patch, "lastReadChapterUrl")) patch.lastReadChapterLabel = current.get("lastReadChapterLabel").trim();
  return { patch, expectedHead, expectedGeneration };
}
