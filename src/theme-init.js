// Apply the local appearance before first paint in the library and popup.
(function () {
  const root = document.documentElement;
  const key = "novel-tracker:appearance";
  const legacyKey = "novel-tracker:accent";

  // Keep the chosen hue while moving very light or dark colors toward a
  // readable shade. Store the original color so the picker stays exact.
  function shade(hex, dark) {
    const rgb = hex.slice(1).match(/../g).map(pair => parseInt(pair, 16));
    const linear = n => n <= 10 ? n / 3294.6 : ((n / 255 + 0.055) / 1.055) ** 2.4;
    for (let step = 0; step <= 100; step++) {
      const color = rgb.map(n => Math.round(n + ((dark ? 255 : 0) - n) * step / 100));
      const [r, g, b] = color.map(linear);
      const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      if (dark ? luminance >= 0.36 : luminance <= 0.14) return `rgb(${color.join(",")})`;
    }
  }

  function apply(node, { accent, layout, type }) {
    const custom = typeof accent === "string" && /^#[0-9a-f]{6}$/i.test(accent);
    if (custom) {
      node.style.setProperty("--custom-light", shade(accent, false));
      node.style.setProperty("--custom-dark", shade(accent, true));
    } else {
      node.style.removeProperty("--custom-light");
      node.style.removeProperty("--custom-dark");
    }
    if (custom || ["jade", "indigo", "plum"].includes(accent)) node.dataset.accent = custom ? "custom" : accent;
    else delete node.dataset.accent;
    if (["shelf", "list"].includes(layout)) node.dataset.layout = layout;
    else delete node.dataset.layout;
    if (["modern", "book"].includes(type)) node.dataset.type = type;
    else delete node.dataset.type;
  }

  const themeKey = "novel-tracker:theme";
  let saved = {};
  globalThis.novelAppearance = {
    themeKey,
    apply,
    current: () => ({ ...saved }),
    save(value) {
      saved = value || {};
      apply(root, saved);
      try {
        if (value) localStorage.setItem(key, JSON.stringify(saved));
        else localStorage.removeItem(key);
        localStorage.removeItem(legacyKey);
        return true;
      } catch {
        return false;
      }
    }
  };
  try {
    const theme = localStorage.getItem(themeKey);
    if (theme === "light" || theme === "dark") root.dataset.theme = theme;
    saved = JSON.parse(localStorage.getItem(key)) || { accent: localStorage.getItem(legacyKey) };
    apply(root, saved);
  } catch {
    // Storage can be unavailable in private windows.
  }
})();
