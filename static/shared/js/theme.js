/**
 * Dark or light.
 *
 * Both follow the system until someone picks one here; the pick is kept per
 * browser and per app. Each index.html applies it before the first paint,
 * under the key it also names in `<html data-theme-key>`.
 */

import { iconButton } from "/assets/shared/js/components/ui.js";
import { icon } from "/assets/shared/js/dom.js";

const root = document.documentElement;

export function theme() {
  return root.dataset.theme === "light" ? "light" : "dark";
}

/* Redraws the button, once there is one. */
let show = () => {};

/** The button that switches it. */
export function themeButton() {
  const button = iconButton("sun", "", {
    onclick: () => {
      root.dataset.theme = theme() === "light" ? "dark" : "light";
      try {
        localStorage.setItem(root.dataset.themeKey, theme());
      } catch (_) {
        /* private mode: the choice lasts until the page is closed */
      }
      show();
    },
  });
  show = () => {
    const next = theme() === "light" ? "dark" : "light";
    const label = `Use the ${next} theme`;
    button.replaceChildren(icon(next === "light" ? "sun" : "moon"));
    button.setAttribute("aria-label", label);
    button.title = label;
  };
  show();
  return button;
}

/* Follow the system while nobody has chosen. */
matchMedia("(prefers-color-scheme: light)").addEventListener("change", (event) => {
  try {
    if (localStorage.getItem(root.dataset.themeKey)) return;
  } catch (_) {
    /* no storage, so nothing was chosen */
  }
  root.dataset.theme = event.matches ? "light" : "dark";
  show();
});
