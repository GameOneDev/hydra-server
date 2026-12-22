/**
 * DOM building blocks.
 *
 * The panel builds nodes instead of assembling HTML strings: every value it
 * renders comes from user-controlled data (display names, hostnames, game
 * names, file paths), and `textContent` cannot be talked into executing any
 * of it. There is exactly one innerHTML in the codebase, in `icon()` below,
 * and its input is a literal from icons.js.
 */

import { ICONS } from "/assets/shared/js/icons.js";

/** Hyperscript: h("div", { class: "card" }, h("h2", {}, "Title")). */
export function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);

  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === null || value === undefined || value === false) continue;

    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key === "dataset") Object.assign(node.dataset, value);
    else if (key === "style" && typeof value === "object") Object.assign(node.style, value);
    else if (key.startsWith("on") && typeof value === "function") {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (value === true) node.setAttribute(key, "");
    else node.setAttribute(key, value);
  }

  append(node, children);
  return node;
}

/** SVG-namespaced sibling of h(), for hand-built charts. */
export function s(tag, props = {}, ...children) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);

  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key.startsWith("on") && typeof value === "function") {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (key === "text") node.textContent = value;
    else node.setAttribute(key, value);
  }

  append(node, children);
  return node;
}

function append(node, children) {
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    node.appendChild(child instanceof Node ? child : document.createTextNode(String(child)));
  }
}

/* What takes its size from the room it has can't have one before it is in the
   page. A ResizeObserver tells it a frame later, and by then the page has been
   scrolled to a place that depended on it. */
const unmeasured = new Set();

/** `measure` runs once the screen that is being built is in the page. */
export function whenPlaced(measure) {
  unmeasured.add(measure);
}

/** The screen is in the page. */
export function placed() {
  for (const measure of unmeasured) measure();
  unmeasured.clear();
}

export function frag(...children) {
  const fragment = document.createDocumentFragment();
  append(fragment, children);
  return fragment;
}

/** Replaces a node's content in one shot. */
export function fill(node, ...children) {
  node.replaceChildren();
  append(node, children);
  return node;
}

/**
 * Inline icon, by its Lucide name. The markup is a literal from icons.js,
 * never interpolated, so innerHTML here can only render what that file holds.
 */
export function icon(name, size = 16) {
  if (!ICONS[name]) throw new Error(`No icon called ${name}`);

  const svg = s("svg", {
    class: "icon",
    viewBox: "0 0 24 24",
    width: size,
    height: size,
    fill: "none",
    stroke: "currentColor",
    "stroke-width": "1.5",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "aria-hidden": "true",
  });
  svg.innerHTML = ICONS[name];
  return svg;
}

/**
 * The mark: an H of blocks, the shape the meters and the heatmap are made of.
 * The same drawing is in the favicons and on the homepage (src/home.rs).
 */
export function mark(size = 20) {
  return s(
    "svg",
    { class: "mark", viewBox: "0 0 20 20", width: size, height: size, "aria-hidden": "true" },
    ...[0, 1, 2].flatMap((row) =>
      [0, 1, 2].map((column) => {
        const on = column !== 1 || row === 1;
        return s("rect", {
          x: column * 7,
          y: row * 7,
          width: 6,
          height: 6,
          rx: 1,
          class: on ? null : "off",
          fill: on ? "currentColor" : null,
        });
      }),
    ),
  );
}

/** Two-letter fallback avatar for a user with no profile image. */
export function initials(name = "") {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("") || "?";
}
