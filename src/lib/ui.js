import { getExtensionApi } from "./extension-api.js";

export function icon(name, className = "") {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  if (className) svg.setAttribute("class", className);
  svg.setAttribute("aria-hidden", "true");

  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", `#i-${name}`);
  svg.append(use);
  return svg;
}

export async function sendMessage(type, payload) {
  const result = await getExtensionApi().runtime.sendMessage({ type, payload });
  if (result?.error) throw new Error(result.error);
  return result;
}

export function element(tag, className = "", text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = String(text);
  return node;
}

export function actionButton(text, action, iconName, className = "") {
  const node = element("button", className);
  node.type = "button";
  node.dataset.action = action;
  if (iconName) node.append(icon(iconName));
  node.append(document.createTextNode(text));
  return node;
}

export function relativeTime(value, daysLimit = 30, fallback = (date) => date.toLocaleDateString()) {
  const date = new Date(value);
  const minutes = Math.floor((Date.now() - date.getTime()) / 60000);
  if (!Number.isFinite(minutes)) return "";
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return days < daysLimit ? `${days}d ago` : fallback(date);
}
